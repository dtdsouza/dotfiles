// personal-setup.sh in a temp HOME: install, switch to Claude, and back.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeWorld } = require('./test-fixtures/world.cjs');
const { loadProfiles } = require('./profiles.cjs');

const read = (file) => fs.readFileSync(file, 'utf8');

test('install writes the folder once and never overwrites', () => {
  const w = makeWorld({ harness: 'codex' });
  const home = path.join(w.home, '.claude-personal');
  assert.equal(w.setup('install').status, 0);
  assert.equal(fs.statSync(home).mode & 0o777, 0o700);
  assert.match(read(path.join(home, 'skills/coordinator/SKILL.md')), /Personal coordinator/);
  assert.doesNotMatch(read(path.join(home, 'CLAUDE.md')), /TWISM-|GitLab|Jira/);

  const settings = JSON.parse(read(path.join(home, 'settings.json')));
  assert.deepEqual(settings.claudeMdExcludes, [path.join(w.home, '.claude/CLAUDE.md'), path.join(w.home, '.claude/rules/**')]);
  assert.equal(settings.promptSuggestionEnabled, false);
  assert.doesNotMatch(JSON.stringify(settings), /__[A-Z]+__/);
  assert.ok(fs.existsSync(settings.hooks.Stop[0].hooks[0].command));
  // `agentctl claude` would let one approved command start a session with any flags.
  assert.ok(!settings.permissions.allow.some((rule) => / (claude|\*)( \*)?\)$/.test(rule) && !/ (ls|note|done|rename|report|send|tell|delivery|spawn) \*\)$/.test(rule)));

  fs.writeFileSync(path.join(home, 'settings.json'), '{"mine":true}');
  assert.equal(w.setup('install').status, 0);
  assert.equal(read(path.join(home, 'settings.json')), '{"mine":true}');
});

test('use claude needs the folder first, keeps other settings, and use codex restores the exact file', () => {
  const w = makeWorld({ harness: 'codex' });
  const original = read(w.profileFile);
  const early = w.setup('use', 'claude');
  assert.notEqual(early.status, 0);
  assert.match(early.stderr, /install/);
  assert.equal(read(w.profileFile), original);

  w.setup('install');
  assert.equal(w.setup('use', 'claude').status, 0);
  assert.equal(w.setup('use', 'claude').status, 0);
  const switched = read(w.profileFile);
  assert.match(switched, /^# a comment to keep$/m);
  assert.match(switched, /^AGENTCTL_DENY_ROOTS=/m);
  assert.doesNotMatch(switched, /gpt-|KEEP_ENV|=codex/);
  const [, profile] = loadProfiles({ primaryStateDir: w.twismState, env: w.env, home: w.home });
  assert.deepEqual([profile.name, profile.harness, profile.stateDir], ['personal', 'claude', w.personalState]);
  assert.equal(loadProfiles({ primaryStateDir: w.twismState, env: w.env, home: w.home }).length, 2);

  assert.equal(w.setup('use', 'codex').status, 0);
  assert.equal(read(w.profileFile), original);
  assert.ok(fs.existsSync(path.join(w.home, '.claude-personal')));
});

test('use codex without a backup changes nothing', () => {
  const w = makeWorld({ harness: 'codex' });
  const original = read(w.profileFile);
  assert.notEqual(w.setup('use', 'codex').status, 0);
  assert.equal(read(w.profileFile), original);
});
