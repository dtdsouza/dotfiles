// The Details drawer in the served page, which loads one task's notes and files when it opens.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { render } = require('./dashboard.cjs');
const { openPage } = require('./test-page.cjs');

const item = (id, extra = {}) => ({
  id, key: id, profile: 'twism', tab: id, status: 'working', win: '-', pane: '-', session: 'twism', harness: 'claude', model: 'sonnet', effort: '-', ctx: '', ctxMeter: '', where: '/w', since: '', phase: '',
  updated: 1, archived: true, summary: `${id} summary`, goal: `${id} goal`, notes: [['12-01 10:00', `${id} NOTE`]], snapshot: ['TERMINAL'], flags: [], groupId: 'g', groupLabel: 'G', tickets: [], ...extra,
});
const served = () => ({ csrf: 'x', nonce: 'n', closable: new Set(), replyable: new Set(), remote: false, files: false, loops: [] });
const page = (options) => openPage(render([item('map-pins'), item('map-tiles')], { served: served(), profiles: [{ name: 'twism', label: 'Twism' }] }), options);
const details = (id) => ({ status: 200, body: { ok: true, notes: [['12-01 10:00', `${id} <b>NOTE</b>`]], notesHtml: true, files: [], summary: 's', summaryHtml: 's' } });
const idOf = (path) => decodeURIComponent(path.split('id=')[1] || '');

describe('Details', () => {
  test('the page itself carries no notes', () => {
    const html = render([item('map-pins')], { served: served() });
    assert.doesNotMatch(html.match(/const ITEMS = .*/)[0], /NOTE|map-pins summary/);
    assert.match(render([item('map-pins')]).match(/const ITEMS = .*/)[0], /NOTE/);
  });

  test('says it is loading, then shows the notes of that task', async () => {
    const p = page({ respond: (path) => (path.startsWith('/api/task?') ? details(idOf(path)) : { status: 500, body: {} }) });
    p.run("openDrawer('map-pins')");
    const drawer = p.document.querySelector('.drawer');
    assert.match(drawer.innerHTML, /map-pins goal/);
    assert.match(drawer.innerHTML, /Loading/);
    await p.settle();
    assert.match(drawer.innerHTML, /map-pins <b>NOTE<\/b>/);
    assert.doesNotMatch(drawer.innerHTML, /Loading/);
  });

  test('a late answer never replaces what was opened after it, or a closed drawer', async () => {
    const waiting = [];
    const p = page({ respond: (path) => (path.startsWith('/api/task?') ? new Promise((resolve) => waiting.push(() => resolve(details(idOf(path))))) : { status: 500, body: {} }) });
    const drawer = p.document.querySelector('.drawer');
    p.run("openDrawer('map-pins')");
    p.run("openDrawer('map-tiles')");
    waiting[1]();
    await p.settle();
    waiting[0]();
    await p.settle();
    assert.match(drawer.innerHTML, /map-tiles <b>NOTE/);
    p.run("openDrawer('map-pins')");
    p.run('closeDrawer()');
    const before = drawer.innerHTML;
    waiting[2]();
    await p.settle();
    assert.equal(drawer.innerHTML, before);
  });

  test('an error is shown in the drawer, which keeps what the page already knew', async () => {
    const p = page({ respond: () => ({ status: 409, body: { ok: false, error: 'Task <x> is not in the ledger.' } }) });
    p.run("openDrawer('map-pins')");
    await p.settle();
    assert.match(p.document.querySelector('.drawer').innerHTML, /map-pins goal[^]*Task &lt;x&gt; is not in the ledger/);
  });
});

describe('opening and closing the drawer', () => {
  const press = (p) => p.document.emit('keydown', { key: 'Escape' });
  const quiet = { respond: () => ({ status: 409, body: { ok: false, error: 'none' } }) };

  test('Escape with nothing open leaves the screen alone', () => {
    for (const hash of ['#loops', '#board', '#chat/map-pins']) {
      const p = page({ ...quiet, hash });
      press(p);
      assert.equal(p.location.hash, hash);
    }
  });

  test('closing returns to the screen it was opened from', () => {
    for (const hash of ['#board', '#chat/map-tiles', '#files/twism', '#loop/x']) {
      const p = page({ ...quiet, hash });
      p.run("openDrawer('map-pins')");
      assert.equal(p.location.hash, '#map-pins');
      p.run("openDrawer('map-tiles')");
      press(p);
      assert.equal(p.location.hash, hash);
      assert.equal(p.document.body.classList.contains('open'), false);
    }
  });

  test('a page opened on a waiting review returns to the board', () => {
    const p = page({ ...quiet, hash: '#review%2Fdemo%2Fshop!1%40abc' });
    p.run("showDrawer({ kind: 'review', id: 'review/demo/shop!1@abc', html: 'x' })");
    press(p);
    assert.equal(p.location.hash, '#board');
  });

  test('it is out of reach while closed, takes the focus when opened and gives it back', () => {
    const p = page(quiet);
    const drawer = p.document.querySelector('.drawer');
    const opener = require('./test-page.cjs').fakeElement('opener');
    p.document.activeElement = opener;
    assert.equal(drawer.inert, true);
    p.run("openDrawer('map-pins')");
    assert.deepEqual([drawer.inert, drawer.querySelector('.x').focused], [false, true]);
    press(p);
    assert.deepEqual([drawer.inert, opener.focused], [true, true]);
  });

  test('each kind of drawer tells the one before it that it is gone, once', () => {
    const p = page(quiet);
    p.run("globalThis.log = []; showDrawer({ kind: 'review', id: 'review/a', html: 'x', onClose: () => log.push('review') })");
    assert.equal(p.document.querySelector('.drawer').className, 'drawer review');
    p.run("showDrawer({ kind: 'draft', id: 'draft/a', html: 'x', onClose: () => log.push('draft') })");
    p.run('closeDrawer(); closeDrawer()');
    assert.equal(p.run('log.join()'), 'review,draft');
  });

  test('it is a named dialog, and its close button has a name', () => {
    const html = render([item('map-pins')], { served: served() });
    assert.match(html, /<aside class="drawer" role="dialog" aria-label="Details" inert>/);
    assert.doesNotMatch(html, /class="x" title/);
    assert.match(html, /class="x" aria-label="Close"/);
  });
});
