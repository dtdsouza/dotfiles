// Personal workers report to the Personal coordinator and to nobody else, on a private tmux server
// with a fake Claude in every tab.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { AGENTCTL, HOSTILE, makeWorld, waitFor } = require('./test-fixtures/world.cjs');

const personal = `bash ${AGENTCTL} --profile personal`;
const twism = `bash ${AGENTCTL}`;
const receiptOf = (run) => JSON.parse(run.stdout.trim().split('\n').at(-1));

let w;
let mine;
let work;
let workerP;
let workerT;

before(async () => {
  w = makeWorld();
  w.startServer(HOSTILE);
  fs.writeFileSync(path.join(w.personalState, 'notes.md'), '- PERSONAL-STANDING-NOTE\n');
  fs.writeFileSync(path.join(w.twismState, 'notes.md'), '- TWISM-STANDING-NOTE\n');
  // The same task id in both profiles, and both coordinators are called `coordinator`.
  [work, mine] = await Promise.all([w.startCoordinator('twism'), w.startCoordinator('personal')]);
  [workerP, workerT] = await Promise.all([w.spawnTask('personal', 'same-id'), w.spawnTask('twism', 'same-id')]);
});
after(() => w?.stop());

// A receipt is written just after the text went in; changing the screen sooner makes it uncertain.
const settled = () =>
  waitFor(() => JSON.parse(w.agentctl(['--profile', 'personal', 'delivery', 'status']).stdout).every((e) => ['accepted', 'queued'].includes(e.status)));

describe('worker reports', () => {
  test('a Personal worker has no messaging tool and a brief that names only the command', () => {
    assert.ok(workerP.start.args.includes('--disallowedTools=SendMessage,ListAgents'));
    assert.ok(!workerT.start.args.some((a) => a.startsWith('--disallowedTools')));
    const brief = fs.readFileSync(path.join(w.personalState, 'tasks', 'same-id', 'brief.md'), 'utf8');
    assert.match(brief, /--profile personal report same-id/);
    assert.doesNotMatch(brief, /SendMessage|ListAgents/);
  });

  test('a report reaches the Personal coordinator only', async () => {
    const run = await w.runIn(workerP.pane, `${personal} report same-id done "PR 7 is open"`);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(receiptOf(run).status, 'accepted');
    assert.deepEqual(w.submitted(mine.pane), ['[via agentctl] [same-id] done: PR 7 is open']);
    assert.deepEqual(w.submitted(work.pane), []);
    assert.match(fs.readFileSync(path.join(w.personalState, 'tasks', 'same-id', 'notes.md'), 'utf8'), /\[done\] PR 7 is open/);
    assert.ok(!fs.existsSync(path.join(w.twismState, 'tasks', 'same-id', 'notes.md')));
  });

  test('a Personal worker cannot write to or report into Twism, by flag or by a lost environment', async () => {
    for (const [command, env] of [
      [`bash ${AGENTCTL} --profile twism report same-id done "wrong way"`, {}],
      [`${twism} report same-id done "wrong way"`, { AGENTCTL_PROFILE: '', AGENT_PROFILE: '' }],
      [`${twism} note same-id "wrong way"`, { AGENTCTL_PROFILE: '' }],
      [`bash ${AGENTCTL} --profile twism done same-id "wrong way"`, {}],
      [`${twism} report same-id done "wrong way"`, { AGENTCTL_PROFILE: '', TMUX_PANE: work.pane }],
    ]) {
      const run = await w.runIn(workerP.pane, command, env);
      assert.notEqual(run.status, 0, command);
      assert.match(run.stderr, /belongs to profile personal/);
    }
    assert.deepEqual(w.submitted(work.pane), []);
    assert.ok(!fs.existsSync(path.join(w.twismState, 'tasks', 'same-id', 'notes.md')));
  });

  test('an unsent draft stays as it is, and the report goes in after it is sent', async () => {
    const sentBefore = w.submitted(mine.pane).length;
    w.tmux('send-keys', '-t', mine.pane, '-l', 'half a thought');
    await waitFor(() => w.screen(mine.pane).includes('half a thought'));
    const run = await w.runIn(workerP.pane, `${personal} report same-id progress "step two"`);
    assert.equal(receiptOf(run).status, 'pending');
    assert.match(w.screen(mine.pane), /❯.half a thought\s*\n/);
    assert.equal(w.submitted(mine.pane).length, sentBefore);
    w.tmux('send-keys', '-t', mine.pane, 'Enter');
    assert.ok(await waitFor(() => w.submitted(mine.pane).length === sentBefore + 2));
    assert.deepEqual(w.submitted(mine.pane).slice(-2), ['half a thought', '[via agentctl] [same-id] progress: step two']);
    await settled();
  });

  test('a dialog receives no key, and the report goes in once it is answered', async () => {
    await w.setMode(mine.pane, 'dialog');
    const run = await w.runIn(workerP.pane, `${personal} report same-id question "which colour?"`);
    assert.equal(receiptOf(run).status, 'pending');
    assert.ok(!fs.existsSync(w.file(mine.pane, 'keys')));
    await w.setMode(mine.pane, 'idle');
    assert.ok(await waitFor(() => w.submitted(mine.pane).at(-1).includes('which colour?')));
    await settled();
    assert.ok(!fs.existsSync(w.file(mine.pane, 'keys')));
  });

  test('a working coordinator gets it queued; a long report survives the collapsed paste', async () => {
    await w.setMode(mine.pane, 'busy');
    const long = `long ${'word '.repeat(300)}end`;
    const run = await w.runIn(workerP.pane, `${personal} report same-id progress "${long}"`);
    assert.equal(receiptOf(run).status, 'queued');
    assert.equal(w.submitted(mine.pane).at(-1), `[via agentctl] [same-id] progress: ${long}`);
    await w.setMode(mine.pane, 'idle');
  });

  test('a coordinator scrolled back in tmux is left alone until it returns', async () => {
    w.tmux('copy-mode', '-t', mine.pane);
    const run = await w.runIn(workerP.pane, `${personal} report same-id progress "while scrolling"`);
    assert.equal(receiptOf(run).status, 'pending');
    w.tmux('send-keys', '-X', '-t', mine.pane, 'cancel');
    assert.ok(await waitFor(() => w.submitted(mine.pane).at(-1).includes('while scrolling')));
    await settled();
  });

  test('the coordinator can message its worker', async () => {
    const run = await w.runIn(mine.pane, `${personal} send same-id "please add a test"`);
    assert.equal(receiptOf(run).status, 'accepted');
    assert.deepEqual(w.submitted(workerP.pane), ['[via agentctl] please add a test']);
    assert.deepEqual(w.submitted(workerT.pane), []);
  });

  test('a Codex worker from before the switch still reports and still takes messages', async () => {
    const id = 'old-codex';
    const dir = path.join(w.personalState, 'tasks', id);
    fs.mkdirSync(dir, { recursive: true });
    const [windowId, paneId] = w.tmux('new-window', '-d', '-P', '-F', '#{window_id} #{pane_id}', '-t', 'personal:', '-n', id, `${w.bin}/codex; sleep 600`).split(' ');
    w.tmux('set-option', '-p', '-t', paneId, '@agentctl-task', id, ';', 'set-option', '-p', '-t', paneId, '@agentctl-profile', 'personal');
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id, name: id, harness: 'codex', profile: 'personal', session: 'personal', model: 'gpt-6.1-sol', workdir: w.work, windowId, paneId, createdAt: new Date().toISOString() }));
    await w.started(paneId);
    const report = await w.runIn(paneId, `${personal} report ${id} done "from codex"`);
    assert.equal(receiptOf(report).status, 'accepted', report.stderr);
    assert.equal(w.submitted(mine.pane).at(-1), `[via agentctl] [${id}] done: from codex`);
    const send = await w.runIn(mine.pane, `${personal} send ${id} "thanks"`);
    assert.equal(receiptOf(send).status, 'accepted', send.stderr);
    assert.deepEqual(w.submitted(paneId), ['[via agentctl] thanks']);
  });
});
