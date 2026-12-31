// The dashboard with a Personal profile on Claude: replies reach workers started by `spawn`, whose
// tab tmux reports as `bash`, and closed tasks resume on the right account.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { AGENTCTL, SCRIPTS, makeWorld, waitFor } = require('./test-fixtures/world.cjs');

let w;
let actions;
let dashboard;
const saved = process.env.TMUX;

before(async () => {
  w = makeWorld();
  w.startServer();
  process.env.TMUX = w.env.TMUX;
  delete process.env.TMUX_PANE;
  actions = require('./dashboard-actions.cjs');
  dashboard = require('./dashboard.cjs');
});
after(() => {
  w?.stop();
  if (saved === undefined) delete process.env.TMUX;
  else process.env.TMUX = saved;
});

const scope = () => ({ stateDir: w.personalState, profile: 'personal', sessionProfiles: new Map([['personal', 'personal']]) });

test('reply, peek and message work on Claude tabs, and stay in the profile', async () => {
  const [worker, mine, work] = await Promise.all([w.spawnTask('personal', 'same-id'), w.startCoordinator('personal'), w.startCoordinator('twism')]);
  const twin = await w.spawnTask('twism', 'same-id');
  assert.equal(w.tmux('display-message', '-p', '-t', worker.pane, '#{pane_current_command}'), 'bash');
  assert.equal(actions.listPanes().find((p) => p.id === worker.pane).command, 'claude');

  await actions.replyToTask(scope(), 'same-id', 'hello worker');
  assert.ok(await waitFor(() => w.submitted(worker.pane).length));
  assert.deepEqual(w.submitted(worker.pane), ['[via dashboard] hello worker']);
  assert.deepEqual(w.submitted(twin.pane), []);

  await actions.sendToCoordinator('hello boss', { name: 'personal', session: 'personal' });
  assert.ok(await waitFor(() => w.submitted(mine.pane).length));
  assert.deepEqual(w.submitted(work.pane), []);
  assert.equal((await actions.peekTask(scope(), 'same-id')).command, 'claude');
});

test('a dialog still refuses a reply', async () => {
  const worker = await w.spawnTask('personal', 'asks');
  await w.setMode(worker.pane, 'dialog');
  await assert.rejects(actions.replyToTask(scope(), 'asks', 'yes'), /dialog/);
});

test('closed tasks offer the resume command of their own account', () => {
  const profiles = [
    { name: 'twism', label: 'Twism', stateDir: w.twismState, session: 'twism', harness: 'claude' },
    { name: 'personal', label: 'Personal', stateDir: w.personalState, session: 'personal', harness: 'claude' },
  ];
  const closed = (stateDir, profile, id, harness) => {
    fs.mkdirSync(path.join(stateDir, 'tasks', id), { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'tasks', id, 'meta.json'), JSON.stringify({ id, name: id, profile, harness, model: 'sonnet', workdir: w.work, session: profile, createdAt: new Date().toISOString() }));
  };
  closed(w.personalState, 'personal', 'p-closed', 'claude');
  closed(w.personalState, 'personal', 'p-codex', 'codex');
  closed(w.twismState, 'twism', 't-closed', 'claude');
  const html = dashboard.render(dashboard.collectProfileItems(profiles), { served: null, profiles });
  const items = JSON.parse(html.match(/const ITEMS = (\{.*\});/)[1]);
  assert.deepEqual(items['personal/p-closed'].resume, { command: `bash ${AGENTCTL} --profile personal resume p-closed`, href: 'tmuxjump://resume/personal/p-closed' });
  assert.match(items['personal/p-codex'].resume.command, /codex resume$/);
  assert.equal(items['personal/p-codex'].resume.href, '');
  assert.match(items['t-closed'].resume.command, /claude --resume t-closed$/);
  assert.equal(items['t-closed'].resume.href, 'tmuxjump://resume/t-closed');
});

test('the resume link carries its profile to agentctl', async () => {
  const log = path.join(w.root, 'terminal.args');
  const terminal = path.join(w.root, 'terminal');
  fs.writeFileSync(terminal, `#!/bin/bash\nprintf '%s ' "$@" >"${log}.tmp"; mv "${log}.tmp" "${log}"\n`, { mode: 0o755 });
  for (const [link, expected] of [
    ['tmuxjump://resume/personal/p-closed', /agentctl\.sh --profile personal resume p-closed $/],
    ['tmuxjump://resume/t-closed', /agentctl\.sh resume t-closed $/],
  ]) {
    fs.rmSync(log, { force: true });
    spawnSync('bash', [path.join(SCRIPTS, 'tmux-jump.sh'), link], { env: { ...w.env, TMUX_JUMP_TERMINAL: terminal } });
    assert.ok(await waitFor(() => fs.existsSync(log)));
    assert.match(fs.readFileSync(log, 'utf8'), expected);
  }
  assert.notEqual(spawnSync('bash', [path.join(SCRIPTS, 'tmux-jump.sh'), 'tmuxjump://resume/personal/x;id'], { env: w.env }).status, 0);
});
