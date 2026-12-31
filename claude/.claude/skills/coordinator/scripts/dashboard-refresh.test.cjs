// Keeping an open page fresh: only what changed is sent, and nothing the user is doing is disturbed.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { boardParts, partVersions, render } = require('./dashboard.cjs');
const { openPage } = require('./test-page.cjs');

const NOW = Math.floor(Date.now() / 1000);
const item = (id, extra = {}) => ({
  id, key: id, profile: 'twism', tab: id, status: 'working', win: '@1', pane: '%1', session: 'twism', harness: 'claude', model: 'sonnet', effort: '-', ctx: '', ctxMeter: '', where: '/w', since: '', phase: '',
  updated: NOW - 180, archived: false, summary: '', goal: 'g', notes: [], snapshot: [], flags: [], groupId: 'g', groupLabel: 'G', tickets: [], ...extra,
});
const closed = (id, extra = {}) => item(id, { win: '-', pane: '-', status: 'done', archived: true, ...extra });
const options = () => ({ served: { csrf: 'x', nonce: 'n', closable: new Set(), replyable: new Set(), remote: false, files: false, loops: [] }, profiles: [{ name: 'twism', label: 'Twism' }] });
const versions = (items) => partVersions(boardParts(items, options()));

describe('the versions of the sidebar, the board and the tasks', () => {
  test('do not change because time passed or a tab was active', () => {
    assert.deepEqual(versions([item('a')]), versions([item('a', { updated: NOW - 170 })]));
  });

  test('do not change when two busy agents take turns', () => {
    const a = Math.floor(NOW / 600) * 600;
    assert.deepEqual(versions([item('a', { updated: a + 1 }), item('b', { updated: a + 2 })]), versions([item('a', { updated: a + 3 }), item('b', { updated: a + 2 })]));
  });

  test('change one by one with their own content', () => {
    const before = versions([item('a')]);
    const memory = versions([item('a', { phase: 'exited' })]);
    assert.deepEqual([memory.sidebar === before.sidebar, memory.board === before.board, memory.items === before.items], [true, true, false]);
    assert.notEqual(versions([item('a', { status: 'review' })]).sidebar, before.sidebar);
  });

  test('the page starts with the versions of what it shows', () => {
    const items = [item('a'), closed('b')];
    assert.ok(render(items, options()).includes(`const VERSIONS = ${JSON.stringify(versions(items))}`));
  });
});

describe('refreshing an open page', () => {
  const answers = (list) => (path) => (path.startsWith('/api/board') ? { status: 200, body: { ok: true, times: {}, ...list.shift() } } : { status: 409, body: { ok: false, error: 'none' } });
  const boardOf = (p) => p.document.querySelector('.boardbody').innerHTML;

  test('sends the versions it has, and keeps each new one', async () => {
    const p = openPage(render([item('a')], options()), { respond: answers([{ versions: { sidebar: 's2', board: 'b1', items: 'i1' }, sidebar: 'NEW LIST' }, {}]) });
    await p.run('dashboardRefresh()');
    await p.run('dashboardRefresh()');
    const asked = p.requests.filter((r) => r.path.startsWith('/api/board')).map((r) => new URLSearchParams(r.path.split('?')[1]));
    assert.equal(asked[0].get('sidebar'), versions([item('a')]).sidebar);
    assert.deepEqual([asked[1].get('sidebar'), asked[1].get('board')], ['s2', 'b1']);
    assert.equal(p.document.querySelector('[data-live-list]').innerHTML, 'NEW LIST');
  });

  test('a new board waits while the user is busy, and is shown afterwards without being sent again', async () => {
    const p = openPage(render([item('a')], options()), { respond: answers([{ versions: { sidebar: 's', board: 'b2', items: 'i' }, board: 'NEW BOARD' }, { versions: { sidebar: 's', board: 'b2', items: 'i' } }]) });
    p.document.body.classList.add('open');
    await p.run('dashboardRefresh()');
    assert.notEqual(boardOf(p), 'NEW BOARD');
    p.document.body.classList.remove('open');
    await p.run('dashboardRefresh()');
    assert.equal(boardOf(p), 'NEW BOARD');
  });

  test('a task that left the ledger leaves the page, and new activity times arrive', async () => {
    const p = openPage(render([item('a'), closed('b')], options()), { respond: answers([{ versions: { sidebar: 's', board: 'b', items: 'i' }, items: { a: { ...item('a'), updated: undefined } }, keys: ['a'], times: { a: 42 } }]) });
    await p.run('dashboardRefresh()');
    assert.equal(p.run("Object.keys(ITEMS).join() + ITEMS.a.updated"), 'a42');
  });

  test('an open chat whose task left the ledger says so instead of failing', async () => {
    const p = openPage(render([item('a')], options()), { hash: '#chat/a', respond: answers([{ versions: { sidebar: 's', board: 'b', items: 'i' }, items: {}, keys: [] }]) });
    await p.run('dashboardRefresh()');
    assert.match(p.document.querySelector('.chatview').innerHTML, /not in the list any more/);
  });
});

describe('ages written in the browser', () => {
  const p = openPage(render([], options()));
  const text = (a, long) => p.run(`ageText(${JSON.stringify(a)}, ${long})`);
  const old = (seconds, extra) => item('a', { updated: Math.floor(Date.now() / 1000) - seconds, ...extra });
  test('say how long ago an agent was active or done', () => {
    assert.deepEqual([text(old(5), true), text(old(185), true), text(old(185), false)], ['active now', 'active 3m ago', '3m']);
    assert.deepEqual([text(old(5, { win: '-', archived: true }), true), text(old(7300, { win: '-', archived: true }), true)], ['done just now', 'done 2h ago']);
    assert.deepEqual([text(old(7300, { win: '-' }), true), text(old(7300, { win: '-' }), false)], ['tab closed', '']);
  });
});
