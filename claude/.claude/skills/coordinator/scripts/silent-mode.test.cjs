// Runs against a private tmux server (-L socket), never the user's own.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const SOCKET = `agentctl-silent-${process.pid}`;
process.env.COORDINATOR_TMUX_SOCKET = SOCKET;
delete process.env.TMUX_PANE;
const { createSilentMode } = require('./silent-mode.cjs');

const tmux = (...args) => execFileSync('tmux', ['-L', SOCKET, ...args], { encoding: 'utf8' }).trim();
const bell = () => tmux('show-options', '-gv', 'bell-action');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentctl-silent-'));
const file = path.join(home, 'agentctl', 'silent');
const silent = createSilentMode(file);

before(() => tmux('-f', '/dev/null', 'new-session', '-d', '-s', 's', 'sleep 600'));
after(() => {
  try { tmux('kill-server'); } catch {}
  fs.rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  fs.rmSync(file, { force: true });
  tmux('set-option', '-g', 'bell-action', 'other');
});

test('on stops the tmux bell, off brings back the one the user had', () => {
  assert.equal(silent.isOn(), false);
  silent.set(true);
  assert.deepEqual([silent.isOn(), bell()], [true, 'none']);
  silent.set(false);
  assert.deepEqual([silent.isOn(), bell()], [false, 'other']);
});

test('turning it on twice still remembers the first bell', () => {
  silent.set(true);
  silent.set(true);
  silent.set(false);
  assert.equal(bell(), 'other');
});

test('a tmux server started later is silenced again', () => {
  silent.set(true);
  tmux('set-option', '-g', 'bell-action', 'any');
  silent.reapply();
  assert.equal(bell(), 'none');
});

test('reapply leaves the bell alone while silent mode is off', () => {
  silent.reapply();
  assert.equal(bell(), 'other');
});

test('a damaged file still means silent, and off still works', () => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '-t evil');
  assert.equal(silent.isOn(), true);
  silent.set(false);
  assert.deepEqual([silent.isOn(), bell()], [false, 'any']);
});

test('bell.sh plays the sound only while silent mode is off', () => {
  const bin = path.join(home, 'bin');
  const played = path.join(home, 'played');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'aplay'), `#!/bin/sh\necho x >> '${played}'\n`, { mode: 0o755 });
  const ring = () => spawnSync('bash', [path.join(__dirname, 'bell.sh')], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: home } });
  const plays = () => (fs.existsSync(played) ? fs.readFileSync(played, 'utf8').trim().split('\n').length : 0);
  silent.set(true);
  ring();
  assert.equal(plays(), 0);
  silent.set(false);
  ring();
  assert.equal(plays(), 1);
});
