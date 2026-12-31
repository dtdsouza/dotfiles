const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { readGroups, resolveGroup, groupTasks } = require('./groups.cjs');

const GROUPS = {
  shop: { label: 'Shop relaunch', epic: 'TWISM-100', prefixes: ['shop'], repos: ['tools/shop'] },
  maps: { label: 'Maps', prefixes: ['maps', 'maps-beta'] },
  beta: { label: 'Maps beta', prefixes: ['maps-beta-x'] },
  tooling: { label: 'Tooling' },
};
const ctx = (extra = {}) => ({ groups: GROUPS, epics: {}, profile: 'twism', profileLabel: 'Twism', ...extra });
const pick = ({ group, source, confirmed }) => ({ group, source, confirmed });

const stateDir = (files = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'groups-'));
  for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 });
  return dir;
};
const addTask = (dir, meta) => {
  fs.mkdirSync(path.join(dir, 'tasks', meta.id), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tasks', meta.id, 'meta.json'), JSON.stringify(meta));
};

describe('resolveGroup', () => {
  test('an explicit group wins over everything else', () => {
    const meta = { id: 'shop-cart', group: 'tooling', epic: 'TWISM-100' };
    assert.deepEqual(pick(resolveGroup(meta, ctx())), { group: 'tooling', source: 'explicit', confirmed: true });
  });

  test('an explicit group that was removed from the registry falls through', () => {
    assert.equal(resolveGroup({ id: 'shop-cart', group: 'gone' }, ctx()).group, 'shop');
  });

  test('review tasks share one system group', () => {
    assert.deepEqual(pick(resolveGroup({ id: 'review-mr12' }, ctx())), { group: 'mr-reviews', source: 'system', confirmed: true });
  });

  test('the epic of the task finds its registered group', () => {
    assert.deepEqual(pick(resolveGroup({ id: 'x', epic: 'TWISM-100' }, ctx())), { group: 'shop', source: 'epic', confirmed: true });
  });

  test('a ticket reaches its epic through the epics cache', () => {
    const found = resolveGroup({ id: 'x', tickets: ['TWISM-7'] }, ctx({ epics: { 'TWISM-7': 'TWISM-100' } }));
    assert.deepEqual([found.group, found.source, found.epic], ['shop', 'epic', 'TWISM-100']);
  });

  test('an epic nobody registered still groups its tasks, under its key', () => {
    const found = resolveGroup({ id: 'x', epic: 'TWISM-555' }, ctx());
    assert.deepEqual([found.group, found.label, found.source], ['twism-555', 'TWISM-555', 'epic']);
  });

  test('a ticket without a known epic is its own group', () => {
    assert.deepEqual(pick(resolveGroup({ id: '42000-fix' }, ctx())), { group: 'twism-42000', source: 'ticket', confirmed: true });
  });

  test('a repo rule matches whole path segments of the repo or workdir', () => {
    assert.equal(resolveGroup({ id: 'x', repo: '/w/tools/shop' }, ctx()).source, 'repo');
    assert.equal(resolveGroup({ id: 'x', repo: '/w/mono', workdir: '/w/tools/shop/sub' }, ctx()).source, 'repo');
    assert.equal(resolveGroup({ id: 'x', repo: '/w/tools/shopping' }, ctx()).source, 'none');
  });

  test('an id prefix is only a suggestion, and the longest one wins', () => {
    assert.deepEqual(pick(resolveGroup({ id: 'maps-parking' }, ctx())), { group: 'maps', source: 'prefix', confirmed: false });
    assert.equal(resolveGroup({ id: 'maps-beta-x-1' }, ctx()).group, 'beta');
    assert.equal(resolveGroup({ id: 'mapsology' }, ctx()).source, 'none');
  });

  test('other profiles fall back to their own group, the primary to Unsorted', () => {
    const personal = resolveGroup({ id: 'trip' }, ctx({ profile: 'personal', profileLabel: 'Personal' }));
    assert.deepEqual([personal.group, personal.label, personal.source], ['personal', 'Personal', 'profile']);
    const unsorted = resolveGroup({ id: 'trip' }, ctx());
    assert.deepEqual([unsorted.group, unsorted.label, unsorted.source], ['unsorted', 'Unsorted', 'none']);
  });

  test('object keys such as constructor are never groups', () => {
    assert.equal(resolveGroup({ id: 'x', group: 'constructor' }, ctx()).group, 'unsorted');
  });
});

describe('subgroups', () => {
  const subOf = (meta, extra) => { const r = resolveGroup(meta, ctx(extra)); return [r.group, r.subgroup, r.subgroupLabel]; };
  const epics = { 'TWISM-7': 'TWISM-100', 'TWISM-8': 'TWISM-100' };

  test('the Jira task is a subgroup of its epic, shared by every agent on it', () => {
    for (const id of ['guard-api', 'guard-web']) assert.deepEqual(subOf({ id, tickets: ['TWISM-7'] }, { epics }), ['shop', 'TWISM-7', 'TWISM-7']);
    assert.deepEqual(subOf({ id: 'x', tickets: ['TWISM-7'] }, { epics, subgroups: { 'TWISM-7': 'Limit guesses' } }), ['shop', 'TWISM-7', 'TWISM-7 Limit guesses']);
  });

  test('a task on the epic itself, or in no epic, has no subgroup', () => {
    assert.deepEqual(subOf({ id: 'x', tickets: ['TWISM-100'] }), ['shop', '', '']);
    assert.deepEqual(subOf({ id: 'x', tickets: ['TWISM-7'] }), ['twism-7', '', '']);
    assert.deepEqual(subOf({ id: 'review-mr12', tickets: ['TWISM-7'] }), ['mr-reviews', '', '']);
  });

  test('of several tickets, the one in the chosen epic is used', () => {
    assert.equal(subOf({ id: 'x', tickets: ['TWISM-3', 'TWISM-8'] }, { epics })[1], 'TWISM-8');
  });

  test('an explicit subgroup wins, also without Jira', () => {
    assert.deepEqual(subOf({ id: 'x', group: 'tooling', subgroup: 'ci' }, { subgroups: { ci: 'Faster CI' } }), ['tooling', 'ci', 'Faster CI']);
    assert.equal(subOf({ id: 'x', tickets: ['TWISM-7'], subgroup: 'TWISM-9' }, { epics })[1], 'TWISM-9');
    assert.equal(subOf({ id: 'x', group: 'tooling', subgroup: '<b>' })[1], '');
  });

  test('a ticket that is its own group shows its name', () => {
    assert.equal(resolveGroup({ id: 'x', tickets: ['TWISM-9'] }, ctx({ subgroups: { 'TWISM-9': 'Fix login' } })).label, 'TWISM-9 Fix login');
  });
});

describe('readGroups', () => {
  test('a missing registry is empty without a warning', () => {
    assert.deepEqual(readGroups(stateDir()), { groups: {}, epics: {}, subgroups: {}, warnings: [] });
  });

  test('keeps valid entries, and drops and names bad ones', () => {
    const { groups, warnings } = readGroups(stateDir({ 'groups.json': { ok: { label: 'Ok', color: 205 }, 'Bad Slug': { label: 'x' }, hue: { label: 'Hue', color: 999 }, nolabel: {}, up: { label: 'Up', repos: ['../etc'] } } }));
    assert.deepEqual(Object.keys(groups), ['ok']);
    assert.equal(warnings.length, 4);
  });

  test('reserved slugs cannot be registered', () => {
    assert.deepEqual(readGroups(stateDir({ 'groups.json': { unsorted: { label: 'x' }, 'mr-reviews': { label: 'x' } } })).groups, {});
  });

  test('refuses a registry others can write, and broken JSON', () => {
    const open = stateDir({ 'groups.json': { ok: { label: 'Ok' } } });
    fs.chmodSync(path.join(open, 'groups.json'), 0o666);
    assert.deepEqual(readGroups(open).groups, {});
    assert.match(readGroups(open).warnings[0], /writable/);
    assert.match(readGroups(stateDir({ 'groups.json': '{' })).warnings[0], /groups\.json/);
  });

  test('keeps only Jira keys from the epics cache; null means the ticket has no epic', () => {
    assert.deepEqual(readGroups(stateDir({ 'epics.json': { 'TWISM-1': 'TWISM-2', 'TWISM-3': null, bad: 'TWISM-2', 'TWISM-4': '<img>' } })).epics, { 'TWISM-1': 'TWISM-2', 'TWISM-3': null });
  });
});

describe('groupTasks', () => {
  test('counts by status and puts what needs the user first', () => {
    const items = [
      { groupId: 'a', groupLabel: 'A', status: 'working' }, { groupId: 'a', groupLabel: 'A', status: 'done' },
      { groupId: 'b', groupLabel: 'B', status: 'review' }, { groupId: 'c', groupLabel: 'C', status: 'blocked' },
    ];
    assert.deepEqual(groupTasks(items).map((g) => [g.id, g.counts]), [
      ['b', { review: 1, blocked: 0, working: 0, done: 0 }],
      ['c', { review: 0, blocked: 1, working: 0, done: 0 }],
      ['a', { review: 0, blocked: 0, working: 1, done: 1 }],
    ]);
  });
});

describe('agentctl group', () => {
  const run = (dir, ...args) => spawnSync('bash', [path.join(__dirname, 'agentctl.sh'), ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir, COORDINATOR_STATE_DIR: dir, COORDINATOR_DEFAULT_REPO: dir, AGENTCTL_PRIMARY_STATE_DIR: dir, TMUX: `${dir}/none,0,0` },
  });
  const metaOf = (dir, id) => JSON.parse(fs.readFileSync(path.join(dir, 'tasks', id, 'meta.json'), 'utf8'));

  test('new, set, auto and list work on the ledger', () => {
    const dir = stateDir();
    addTask(dir, { id: 'trip', name: 'trip', model: 'opus', createdAt: '2026-12-01T10:00:00Z' });
    const made = run(dir, 'group', 'new', 'shop', '--label', 'Shop relaunch', '--epic', 'twism-100', '--prefix', 'shop', '--color', '205');
    assert.equal(made.status, 0, made.stderr);
    assert.equal(fs.statSync(path.join(dir, 'groups.json')).mode & 0o777, 0o600);
    assert.deepEqual(readGroups(dir).groups.shop, { label: 'Shop relaunch', epic: 'TWISM-100', color: 205, prefixes: ['shop'], repos: [] });

    assert.equal(run(dir, 'group', 'set', 'trip', 'shop').status, 0);
    assert.equal(metaOf(dir, 'trip').group, 'shop');
    assert.equal(metaOf(dir, 'trip').model, 'opus');
    assert.match(run(dir, 'group', 'ls').stdout, /shop\s+Shop relaunch\s+1/);

    assert.equal(run(dir, 'group', 'set', 'trip', 'auto').status, 0);
    assert.equal('group' in metaOf(dir, 'trip'), false);
  });

  test('refuses unknown groups, unknown tasks, path-like ids and bad values', () => {
    const dir = stateDir();
    addTask(dir, { id: 'trip', name: 'trip', model: 'opus', createdAt: '2026-12-01T10:00:00Z' });
    for (const args of [['set', 'trip', 'nope'], ['set', 'nope', 'auto'], ['set', '../tasks/trip', 'auto'], ['new', 'Bad Slug', '--label', 'x'], ['new', 'x', '--label', 'x', '--color', '999'], ['new', 'x']]) {
      const result = run(dir, 'group', ...args);
      assert.notEqual(result.status, 0, args.join(' '));
      assert.match(result.stderr, /agentctl: /);
    }
    assert.equal(fs.existsSync(path.join(dir, 'groups.json')), false);
  });

  test('never overwrites a registry it could not read', () => {
    const dir = stateDir({ 'groups.json': '{ broken' });
    assert.notEqual(run(dir, 'group', 'new', 'x', '--label', 'X').status, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'groups.json'), 'utf8'), '{ broken');
  });

  test('sub names a subgroup, and set --sub puts a task in it', () => {
    const dir = stateDir({ 'groups.json': { shop: { label: 'Shop' } } });
    addTask(dir, { id: 'one', name: 'one', model: 'opus', createdAt: '2026-12-01T10:00:00Z' });
    assert.notEqual(run(dir, 'group', 'set', 'one', 'shop', '--sub', 'cart').status, 0);
    assert.equal(run(dir, 'group', 'sub', 'cart', '--label', 'Cart page').status, 0);
    assert.equal(run(dir, 'group', 'sub', 'twism-7', '--label', 'Limit guesses').status, 0);
    assert.deepEqual(readGroups(dir).subgroups, { cart: 'Cart page', 'TWISM-7': 'Limit guesses' });
    assert.equal(run(dir, 'group', 'set', 'one', 'shop', '--sub', 'cart').status, 0);
    assert.deepEqual([metaOf(dir, 'one').group, metaOf(dir, 'one').subgroup], ['shop', 'cart']);
    assert.match(run(dir, 'group', 'ls').stdout, /shop\s+Shop\s+1\n\s+cart\s+Cart page\s+1/);
    assert.equal(run(dir, 'group', 'set', 'one', 'auto').status, 0);
    assert.equal('subgroup' in metaOf(dir, 'one'), false);
    for (const bad of [['sub', 'Bad Id', '--label', 'x'], ['sub', 'cart'], ['sub', 'cart', '--label', 'x'.repeat(61)]]) assert.notEqual(run(dir, 'group', ...bad).status, 0);
  });

  test('epic caches a ticket, and ls --group filters', () => {
    const dir = stateDir({ 'groups.json': { shop: { label: 'Shop', epic: 'TWISM-100' } } });
    addTask(dir, { id: 'one', name: 'one', model: 'opus', tickets: ['TWISM-7'], createdAt: '2026-12-01T10:00:00Z' });
    addTask(dir, { id: 'two', name: 'two', model: 'opus', createdAt: '2026-12-01T10:00:00Z' });
    assert.equal(run(dir, 'group', 'epic', 'TWISM-7', 'TWISM-100').status, 0);
    const listed = run(dir, 'ls', '--group', 'shop');
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /^one /m);
    assert.doesNotMatch(listed.stdout, /^two /m);
  });
});
