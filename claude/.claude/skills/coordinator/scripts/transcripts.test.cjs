const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { claudeDirOf, findTranscript, readConversation, toEntries } = require('./transcripts.cjs');

const SID = '11111111-2222-4333-8444-555555555555';
const at = (s) => new Date(Date.UTC(2026, 11, 1, 10, 0, s)).toISOString();
const user = (content, s = 0, extra = {}) => ({ type: 'user', timestamp: at(s), message: { role: 'user', content }, ...extra });
const say = (text, s = 0) => ({ type: 'assistant', timestamp: at(s), message: { role: 'assistant', content: [{ type: 'text', text }] } });
const use = (name, input, s = 0, id = `t${s}`) => ({ type: 'assistant', timestamp: at(s), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, text, s = 0) => user([{ type: 'tool_result', tool_use_id: id, content: text }], s);
const claudeDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-home-'));
  fs.mkdirSync(path.join(dir, 'sessions'));
  fs.mkdirSync(path.join(dir, 'projects', '-w-task'), { recursive: true });
  return dir;
};
const write = (dir, sid, records, folder = '-w-task') => {
  const file = path.join(dir, 'projects', folder, `${sid}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
};

describe('toEntries', () => {
  test('shows the names of files sent from the dashboard, never their folder', () => {
    const file = '/w/private/tasks/map/uploads/20261231-101112-a1b2c3-bug.png';
    const [sent] = toEntries([user(`[via dashboard] look here [attached files: ${file}]`)]);
    assert.deepEqual([sent.kind, sent.text, sent.files], ['me', 'look here', ['bug.png']]);
    assert.deepEqual(toEntries([user(`[via dashboard] [attached files: ${file}]`)])[0].files, ['bug.png']);
  });

  test('keeps the words of the user and the agent, and folds tools into named steps', () => {
    const entries = toEntries([user('Fix the map'), use('Read', { file_path: '/w/src/map.ts' }, 1), result('t1', 'SECRET FILE BODY', 2), use('Edit', { file_path: '/w/src/map.ts', new_string: 'SECRET EDIT' }, 5), result('t5', 'ok', 6), say('**Done.**', 9)]);
    assert.deepEqual(entries.map((e) => e.kind), ['me', 'work', 'agent']);
    assert.deepEqual(entries[1].steps, ['Read map.ts', 'Edited map.ts']);
    assert.equal(entries[1].seconds, 8);
    assert.equal(entries[2].text, '**Done.**');
  });

  test('never carries tool output, commands, file contents or thinking', () => {
    const thinking = { type: 'assistant', timestamp: at(1), message: { content: [{ type: 'thinking', thinking: 'LEAK-think' }] } };
    const json = JSON.stringify(toEntries([
      user('go'), thinking,
      use('Bash', { command: 'curl -H LEAK-command', description: 'Check the service' }, 2), result('t2', 'LEAK-output', 3),
      use('Write', { file_path: '/w/LEAK-folder/a.ts', content: 'LEAK-content' }, 4),
      use('Bash', { command: 'LEAK-bare' }, 5),
      use('mcp__plugin_slack_slack__slack_read_channel', { channel_id: 'LEAK-arg' }, 6),
      { ...user('x', 7), toolUseResult: { stdout: 'LEAK-result' } },
    ]));
    assert.doesNotMatch(json, /LEAK/);
    assert.match(json, /Check the service/);
    assert.match(json, /Ran a command/);
    assert.match(json, /slack read channel/);
  });

  test('masks values that look like secrets', () => {
    const [entry] = toEntries([say(`use glpat-${'a'.repeat(20)} and sk-ant-${'b'.repeat(30)} and eyJ${'c'.repeat(20)}.${'d'.repeat(20)}.${'e'.repeat(20)}`)]);
    assert.doesNotMatch(entry.text, /aaaa|bbbb|cccc/);
    assert.match(entry.text, /\[hidden\]/);
  });

  test('masks more well-known token shapes', () => {
    const x = (n) => 'x'.repeat(n);
    const samples = [
      `http://127.0.0.1:47317/?key=${x(43)}`, `xapp-1-${x(20)}`, `AIza${x(35)}`, `ya29.${x(30)}`, `ATATT${x(40)}`, `npm_${x(36)}`, `tskey-auth-${x(20)}`, `sk_live_${x(24)}`,
      `Authorization: Bearer ${x(20)}`, `"authorization": "Bearer ${x(20)}"`, `aws_secret_access_key=${x(40)}`, `mysql://app:${x(12)}@db.example.com/shop`, `token-eyJ${x(20)}.${x(6000)}.${x(20)}`,
    ];
    for (const sample of samples) {
      const [entry] = toEntries([say(`before ${sample} after`)]);
      assert.doesNotMatch(entry.text, /xxxx/, sample.slice(0, 40));
      assert.match(entry.text, /^before .*\[hidden\].* after$/, sample.slice(0, 40));
    }
    assert.equal(toEntries([say('see https://example.com/a:b and the key=value list')])[0].text, 'see https://example.com/a:b and the key=value list');
  });

  test('stays fast on long text made of token beginnings or open tags', () => {
    const started = process.hrtime.bigint();
    for (const piece of ['-eyJaaaaaaaaaaaa', '<system-reminder>', '<pasted_content ', 'a://b:']) toEntries([say(piece.repeat(200000 / piece.length)), user(piece.repeat(200000 / piece.length))]);
    assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 1000);
  });

  test('drops injected text blocks, and everything after a reminder that is not closed', () => {
    const block = (text) => ({ type: 'text', text });
    const words = (content) => toEntries([user(content)]).map((e) => e.text);
    assert.deepEqual(words([block('Hello'), block('<task-notification>INNER</task-notification>')]), ['Hello']);
    assert.deepEqual(words([block('<system-reminder>a</system-reminder><command-name>/x</command-name>')]), []);
    assert.deepEqual(words('Hi <system-reminder>one<system-reminder>two</system-reminder> INNER</system-reminder> INNER'), ['Hi']);
    assert.deepEqual(words('Hi <system-reminder>INNER'), ['Hi']);
    assert.deepEqual(words('Hi <system-reminder>INNER</system-reminder>there'), ['Hi there']);
    assert.equal(toEntries([say('The `<system-reminder>` tag is added by the tool.')])[0].text, 'The `<system-reminder>` tag is added by the tool.');
  });

  test('skips malformed records and blocks, and keeps the good ones around them', () => {
    const ask = (input) => ({ type: 'assistant', timestamp: at(1), message: { content: [{ type: 'tool_use', id: 'q', name: 'AskUserQuestion', input }] } });
    const broken = [
      null, 7, { type: 'user', message: 'text' }, { type: 'user', message: {} },
      ask({ questions: [null, { question: 'Which color?', options: [null, { label: 'Blue' }] }] }),
      { type: 'assistant', timestamp: at(2), message: { content: [null, 'x', { type: 'text' }, { type: 'text', text: 5 }, { type: 'text', text: 'Still here' }] } },
      user([null, { type: 'text' }, { type: 'text', text: 'And me' }], 3),
      { type: 'user', message: { content: 'x' }, origin: { kind: 'peer', body: { toString: 1 } } },
    ];
    const entries = toEntries([user('first'), ...broken, say('last', 9)]);
    assert.deepEqual(entries.filter((e) => e.text).map((e) => e.text), ['first', 'Still here', 'And me', 'last']);
    assert.deepEqual(entries.find((e) => e.kind === 'ask').questions, [{ question: 'Which color?', options: ['Blue'] }]);
  });

  test('hides what the harness injects', () => {
    const entries = toEntries([
      user('<task-notification>x</task-notification>'), user('<command-name>/clear</command-name>'), user('meta', 0, { isMeta: true }),
      user('summary', 0, { isCompactSummary: true }), user('side', 0, { isSidechain: true }), user('Hi<system-reminder>rules</system-reminder>'),
    ]);
    assert.deepEqual(entries.map((e) => e.text), ['Hi']);
  });

  test('drops the dashboard prefix and names the start of a task', () => {
    const entries = toEntries([user('Read your task brief at /x/brief.md and carry it out.'), user('[via dashboard] hello')]);
    assert.deepEqual(entries.map((e) => [e.kind, e.text]), [['task', undefined], ['me', 'hello']]);
  });

  test('a report from an agent is its own kind, also when typed in by agentctl', () => {
    const peer = user('Another Claude session sent a message: ...', 0, { isMeta: true, origin: { kind: 'peer', name: 'map-pins', body: '[map-pins] done\nPins are grouped.' } });
    const typed = user('[via agentctl] [map-tiles] blocked: need a key');
    assert.deepEqual(toEntries([peer, typed]).map(({ kind, from, status, text }) => ({ kind, from, status, text })), [
      { kind: 'report', from: 'map-pins', status: 'done', text: 'Pins are grouped.' },
      { kind: 'report', from: 'map-tiles', status: 'blocked', text: 'need a key' },
    ]);
  });

  test('a question shows its options and whether it was answered', () => {
    const input = { questions: [{ question: 'Which one?', options: [{ label: 'A', description: 'x' }, { label: 'B' }] }] };
    assert.deepEqual(toEntries([use('AskUserQuestion', input, 1)])[0].questions, [{ question: 'Which one?', options: ['A', 'B'] }]);
    assert.equal(toEntries([use('AskUserQuestion', input, 1)])[0].answered, false);
    assert.equal(toEntries([use('AskUserQuestion', input, 1), result('t1', 'A', 2)])[0].answered, true);
  });
});

describe('findTranscript', () => {
  test('a live agent is found through its process, whatever folder it moved to', () => {
    const dir = claudeDir();
    const file = write(dir, SID, [say('x')], '-elsewhere');
    fs.writeFileSync(path.join(dir, 'sessions', '42.json'), JSON.stringify({ pid: 42, sessionId: SID, status: 'busy' }));
    assert.deepEqual(findTranscript({ claudeDir: dir, agentPid: '42', title: 'other', workdir: '/w/task' }), { file, busy: true });
  });

  test('a session id that is a path is refused', () => {
    const dir = claudeDir();
    fs.writeFileSync(path.join(dir, 'sessions', '42.json'), JSON.stringify({ sessionId: '../../secret' }));
    assert.equal(findTranscript({ claudeDir: dir, agentPid: '42', title: 'nope', workdir: '/w/task' }), null);
  });

  test('a closed task is found by its title in its own folder, newest first', () => {
    const dir = claudeDir();
    const title = (t) => ({ type: 'custom-title', customTitle: t });
    const old = write(dir, SID, [title('map-pins')]);
    fs.utimesSync(old, 1, 1);
    const newer = write(dir, SID.replace(/^1/, '2'), [title('map-pins')]);
    write(dir, SID.replace(/^1/, '3'), [title('someone-else')]);
    assert.equal(findTranscript({ claudeDir: dir, title: 'map-pins', workdir: '/w/task' }).file, newer);
    assert.equal(findTranscript({ claudeDir: dir, title: 'missing', workdir: '/w/task' }), null);
  });

  test('a symlink out of the conversations folder is refused', () => {
    const dir = claudeDir();
    const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'outside-')), 'x.jsonl');
    fs.writeFileSync(outside, `${JSON.stringify({ type: 'custom-title', customTitle: 'map-pins' })}\n`);
    fs.symlinkSync(outside, path.join(dir, 'projects', '-w-task', `${SID}.jsonl`));
    assert.equal(findTranscript({ claudeDir: dir, title: 'map-pins', workdir: '/w/task' }), null);
  });
});

describe('readConversation', () => {
  test('its version changes with what the chat shows, not with hidden tool output', () => {
    const file = write(claudeDir(), SID, [say('first'), use('Bash', { description: 'Run it' }, 1)]);
    const { version } = readConversation(file);
    fs.appendFileSync(file, `${JSON.stringify(result('t1', 'long hidden output', 2))}\n`);
    assert.equal(readConversation(file).version, version);
    fs.appendFileSync(file, `${JSON.stringify(say('second', 3))}\n`);
    assert.notEqual(readConversation(file).version, version);
  });

  test('starts at the size that was enough the last time', () => {
    const file = write(claudeDir(), SID, [user('first'), ...Array.from({ length: 40 }, (_, i) => say(`message ${i} ${'x'.repeat(500)}`, i))]);
    const windows = [2000, 5_000_000];
    readConversation(file, { windows });
    const read = fs.readSync;
    const sizes = [];
    fs.readSync = (...args) => { sizes.push(args[3]); return read(...args); };
    fs.appendFileSync(file, `${JSON.stringify(say('more', 50))}\n`);
    try {
      assert.equal(readConversation(file, { windows }).entries.at(-1).text, 'more');
    } finally {
      fs.readSync = read;
    }
    assert.equal(sizes.length, 1);
  });

  test('reads only the end of a huge file and says so', () => {
    const dir = claudeDir();
    const file = write(dir, SID, [say('first'), ...Array.from({ length: 200 }, (_, i) => say(`message ${i} ${'x'.repeat(2000)}`, i))]);
    const conversation = readConversation(file, { windows: [50_000] });
    assert.equal(conversation.truncated, true);
    assert.ok(conversation.entries.length < 30);
    assert.match(conversation.entries.at(-1).text, /^message 199/);
  });

  test('looks further back until it finds something the user said', () => {
    const dir = claudeDir();
    const file = write(dir, SID, [user('My question'), ...Array.from({ length: 60 }, (_, i) => say(`message ${i} ${'x'.repeat(1000)}`, i))]);
    assert.equal(readConversation(file, { windows: [50_000, 200_000] }).entries[0].text, 'My question');
  });

  test('a half-written line is skipped and changes nothing', () => {
    const dir = claudeDir();
    const file = write(dir, SID, [say('one')]);
    const first = readConversation(file);
    fs.appendFileSync(file, '{"type":"assis');
    const second = readConversation(file);
    assert.equal(first.version, second.version);
    assert.deepEqual(second.entries.map((e) => e.text), ['one']);
  });
});

test('each profile reads only its own Claude folder', () => {
  assert.equal(claudeDirOf({ name: 'twism' }, '/h'), '/h/.claude');
  assert.equal(claudeDirOf({ name: 'personal' }, '/h'), '/h/.claude-personal');
  assert.equal(claudeDirOf({ name: 'personal', claudeDir: '/other' }, '/h'), '/other');
});
