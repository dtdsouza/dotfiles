// The `claude` shell function in a real interactive zsh inside a private tmux server, with a stub
// `claude` that records its arguments and account.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { SCRIPTS, makeWorld, waitFor, sleep } = require('./test-fixtures/world.cjs');

const QUESTION = /Which Claude\?/;
let w;
let log;

before(() => {
  w = makeWorld();
  w.startServer();
  log = path.join(w.root, 'calls');
  fs.writeFileSync(path.join(w.bin, 'claude'), `#!/bin/bash\nprintf '%s\\n' "$(jq -cn --arg dir "\${CLAUDE_CONFIG_DIR:-}" '{dir: $dir, args: $ARGS.positional}' --args -- "$@")" >>"${log}"\n`, { mode: 0o755 });
  for (const dir of ['workspace/github/plot-twist', 'workspace/twism/labs', 'workspace/other']) fs.mkdirSync(path.join(w.home, dir), { recursive: true });
  fs.writeFileSync(path.join(w.home, '.zshrc'), `PROMPT='ready> '\nsource ${SCRIPTS}/claude-profiles.zsh\nalias cce='claude --plugin-dir ~/plugins/x'\n`);
});
after(() => w?.stop());

const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const account = (call) => (call.dir ? path.basename(call.dir) : 'twism');

// Types a command into a fresh terminal, answers the question if one is expected, returns the call.
const type = async (command, { cwd = 'workspace/other', answer = null, env = {} } = {}) => {
  const before = calls().length;
  const flags = Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]);
  const pane = w.tmux('new-window', '-d', '-P', '-F', '#{pane_id}', '-t', 'twism:', '-c', path.join(w.home, cwd), ...flags, 'zsh -i');
  await waitFor(() => w.screen(pane).includes('ready>'));
  w.tmux('send-keys', '-t', pane, '-l', command);
  w.tmux('send-keys', '-t', pane, 'Enter');
  if (answer) {
    assert.ok(await waitFor(() => QUESTION.test(w.screen(pane))), `no question for: ${command}`);
    assert.equal(calls().length, before, 'Claude started before the answer');
    for (const key of answer) w.tmux('send-keys', '-t', pane, key);
  }
  await waitFor(() => calls().length > before, answer?.includes('C-c') ? 500 : 8000);
  const screen = w.screen(pane);
  w.tmux('kill-pane', '-t', pane);
  return { call: calls()[before], asked: QUESTION.test(screen), screen };
};

describe('a person types claude', () => {
  test('Enter takes the default of the folder', async () => {
    for (const [cwd, expected, hint] of [
      ['workspace/github/plot-twist', '.claude-personal', 'Enter = Personal'],
      ['workspace/twism/labs', 'twism', 'Enter = Twism'],
      ['workspace/other', 'twism', 'Enter = Twism'],
    ]) {
      const { call, screen } = await type('claude', { cwd, answer: ['Enter'] });
      assert.equal(account(call), expected, cwd);
      assert.ok(screen.includes(hint));
    }
  });

  test('t and p choose, another key asks again, and every argument arrives as typed', async () => {
    const chosen = await type("claude --resume 'two words' ''", { answer: ['p'] });
    assert.equal(account(chosen.call), '.claude-personal');
    assert.deepEqual(chosen.call.args, ['--resume', 'two words', '']);
    const other = await type('claude mcp list', { cwd: 'workspace/github/plot-twist', answer: ['x', 't'] });
    assert.equal(account(other.call), 'twism');
    assert.deepEqual(other.call.args, ['mcp', 'list']);
  });

  test('Ctrl-C starts nothing', async () => {
    assert.equal((await type('claude', { answer: ['C-c'] })).call, undefined);
  });

  test('cce keeps its arguments', async () => {
    const { call } = await type('cce hello', { answer: ['Enter'] });
    assert.deepEqual(call.args, ['--plugin-dir', path.join(w.home, 'plugins/x'), 'hello']);
  });

  test('claude-twism and claude-personal never ask', async () => {
    const twism = await type('claude-twism --continue', { cwd: 'workspace/github/plot-twist' });
    assert.deepEqual([account(twism.call), twism.asked, twism.call.args], ['twism', false, ['--continue']]);
    const personal = await type('claude-personal auth login', { cwd: 'workspace/twism/labs' });
    assert.deepEqual([account(personal.call), personal.asked, personal.call.args], ['.claude-personal', false, ['auth', 'login']]);
  });

  test("a tab's own profile is used without asking", async () => {
    const personal = await type('claude', { env: { AGENTCTL_PROFILE: 'personal' } });
    assert.deepEqual([account(personal.call), personal.asked], ['.claude-personal', false]);
    const twism = await type('claude', { cwd: 'workspace/github/plot-twist', env: { AGENTCTL_PROFILE: 'twism' } });
    assert.deepEqual([account(twism.call), twism.asked], ['twism', false]);
  });
});

describe('nothing else is ever asked', () => {
  test('-p, --version, pipes and an account chosen by hand behave as before', async () => {
    for (const command of ['claude -p hi', 'claude -cp hi', 'claude --print hi', 'claude --version', 'claude hi | cat', 'echo hi | claude', 'x=$(claude hi)', 'claude hi 2>/dev/null']) {
      const { call, asked } = await type(command, { cwd: 'workspace/github/plot-twist' });
      assert.deepEqual([account(call), asked], ['twism', false], command);
    }
    const own = await type('CLAUDE_CONFIG_DIR=/tmp/own claude hi');
    assert.deepEqual([own.call.dir, own.asked], ['/tmp/own', false]);
  });

  test('scripts, agent shells and other programs find the plain program', async () => {
    const run = (shell, args, env = {}) => spawnSync(shell, args, { encoding: 'utf8', cwd: path.join(w.home, 'workspace/github'), env: { ...w.env, ...env }, input: '' });
    const source = `source ${SCRIPTS}/claude-profiles.zsh; `;
    const before = calls().length;
    assert.doesNotMatch(run('bash', ['-c', 'claude one']).stderr, QUESTION);
    assert.doesNotMatch(run('zsh', ['-c', `${source}claude two`]).stderr, QUESTION);
    assert.doesNotMatch(run('zsh', ['-c', `${source}claude three`], { AGENTCTL_PROFILE: 'personal' }).stderr, QUESTION);
    await sleep(50);
    assert.deepEqual(calls().slice(before).map((c) => [c.args[0], account(c)]), [['one', 'twism'], ['two', 'twism'], ['three', '.claude-personal']]);
  });
});
