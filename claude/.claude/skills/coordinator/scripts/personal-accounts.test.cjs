// Two Claude accounts next to each other: every launch uses its own login, playbook and ledger.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync, execFile } = require('child_process');
const { AGENTCTL, HOSTILE, makeWorld } = require('./test-fixtures/world.cjs');

const personal = `bash ${AGENTCTL} --profile personal`;
const assertAccount = (env, configDir) => {
  assert.equal(env.CLAUDE_CONFIG_DIR, configDir);
  for (const name of Object.keys(HOSTILE)) assert.equal(env[name], undefined, `${name} reached Claude`);
};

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

describe('each profile uses its own account', () => {
  test('coordinators and workers, even when the tmux server carries keys and tokens', () => {
    const home = path.join(w.home, '.claude-personal');
    assertAccount(mine.start.env, home);
    assertAccount(workerP.start.env, home);
    assertAccount(work.start.env, undefined);
    assertAccount(workerT.start.env, undefined);
  });

  test('Claude models by default, never the old Codex ones', () => {
    const model = (args) => args[args.indexOf('--model') + 1];
    assert.equal(model(mine.start.args), 'opus');
    assert.equal(model(workerP.start.args), 'sonnet');
    assert.equal(w.taskMeta(w.personalState, 'same-id').harness, 'claude');
  });

  test('Twism still refuses a gateway or another config folder', () => {
    for (const extra of [{ ANTHROPIC_BASE_URL: 'https://example.test' }, { CLAUDE_CONFIG_DIR: '/elsewhere' }]) {
      const r = w.agentctl(['spawn', '--name', 'x', '--brief', w.brief, '--coordinator', 'c', '--cwd', w.twismRepo], extra);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /only runs/);
    }
  });

  test('the typed command goes through the same launch', async () => {
    const pane = w.tmux('new-window', '-d', '-P', '-F', '#{pane_id}', '-t', 'twism:', `${personal} claude --resume 'two words' mcp`);
    const start = await w.started(pane);
    assertAccount(start.env, path.join(w.home, '.claude-personal'));
    assert.deepEqual(start.args, ['--resume', 'two words', 'mcp']);
  });

  test('resume opens on the same account, in its own session, tagged as the task', async () => {
    const lost = await w.spawnTask('personal', 'lost-one');
    w.tmux('kill-pane', '-t', lost.pane);
    const shim = path.join(w.root, 'shim');
    const log = path.join(w.root, 'resume.args');
    fs.mkdirSync(shim, { recursive: true });
    const real = spawnSync('bash', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout.trim();
    fs.writeFileSync(path.join(shim, 'tmux'), `#!/bin/bash\nif [[ $1 == new-session ]]; then printf '%s\\n' "$@" >"${log}"; else exec ${real} "$@"; fi\n`, { mode: 0o755 });
    const r = w.agentctl(['--profile', 'personal', 'resume', 'lost-one'], { PATH: `${shim}:${w.env.PATH}` });
    assert.equal(r.status, 0, r.stderr);
    const args = fs.readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(args[args.indexOf('-s') + 1], 'resume-personal-lost-one');
    const pane = w.tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-s', 'resume-personal-lost-one', args.at(-1));
    const start = await w.started(pane);
    assertAccount(start.env, path.join(w.home, '.claude-personal'));
    assert.deepEqual(start.args, ['--disallowedTools=SendMessage,ListAgents', '--resume', 'lost-one']);
    assert.match(w.agentctl(['--profile', 'personal', 'ls']).stdout, /^lost-one\s+@\d+\s+running/m);
  });
});

describe('the Personal coordinator loads its own playbook and ledger', () => {
  const runHook = (command, source, inherited) =>
    new Promise((resolve) => {
      const env = { ...w.env, ...(inherited ? { AGENTCTL_PROFILE: inherited } : {}) };
      const child = execFile('bash', ['-c', command], { env }, (error, stdout) => resolve(stdout));
      child.stdin.end(JSON.stringify({ source }));
    });
  const settingsOf = (start) => JSON.parse(start.args[start.args.indexOf('--settings') + 1]);

  test('the playbook is in the system prompt', () => {
    const prompt = mine.start.args[mine.start.args.indexOf('--append-system-prompt') + 1];
    assert.match(prompt, /Coordinator playbook \(Personal, Claude\)/);
    assert.match(prompt, /--profile personal/);
    assert.doesNotMatch(prompt, /^name: coordinator$/m);
    assert.doesNotMatch(work.start.args.join('\n'), /Personal, Claude/);
  });

  test('every session start brings the right ledger, whatever the environment says', async () => {
    for (const [start, profile, note, other] of [
      [mine.start, 'personal', /PERSONAL-STANDING/, /TWISM-STANDING/],
      [work.start, 'twism', /TWISM-STANDING/, /PERSONAL-STANDING/],
    ]) {
      const [{ matcher, hooks }] = settingsOf(start).hooks.SessionStart;
      const opposite = profile === 'twism' ? 'personal' : 'twism';
      const cases = [['startup', undefined], ...['startup', 'resume', 'clear', 'compact'].map((source) => [source, opposite])];
      const runs = await Promise.all(cases.map(([source, inherited]) => runHook(hooks[0].command, source, inherited)));
      runs.forEach((stdout, i) => {
        assert.match(matcher, new RegExp(`\\b${cases[i][0]}\\b`));
        assert.match(stdout, new RegExp(`profile ${profile}, loaded on ${cases[i][0]}`));
        assert.match(stdout, note);
        assert.doesNotMatch(stdout, other);
      });
    }
  });
});

test('nothing starts before the Personal config folder exists', () => {
  const bare = makeWorld({ harness: 'codex' });
  fs.writeFileSync(bare.profileFile, fs.readFileSync(bare.profileFile, 'utf8').replace(/=codex/g, '=claude'));
  const r = bare.agentctl(['--profile', 'personal', 'spawn', '--name', 'x', '--brief', bare.brief, '--cwd', bare.work]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /personal-setup\.sh install/);
  assert.ok(!fs.existsSync(path.join(bare.personalState, 'tasks', 'x')));
});

test('up starts the Personal coordinator on Claude with its own account, and Twism on the default one', async () => {
  const fresh = makeWorld();
  const { createServer } = require('net');
  // Something already listening on the port keeps `up` from starting a dashboard.
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const r = await new Promise((resolve) =>
      execFile('bash', [AGENTCTL, 'up', '--no-attach'], { env: { ...fresh.env, ...HOSTILE, COORDINATOR_DASHBOARD_PORT: String(server.address().port) } }, (error, stdout, stderr) => resolve({ error, stdout, stderr })),
    );
    assert.equal(r.error, null, r.stderr);
    for (const [session, configDir] of [['twism', undefined], ['personal', path.join(fresh.home, '.claude-personal')]]) {
      const pane = fresh.tmux('display-message', '-p', '-t', `=${session}:coordinator`, '#{pane_id}');
      assertAccount((await fresh.started(pane)).env, configDir);
    }
  } finally {
    server.close();
    fresh.stop();
  }
});
