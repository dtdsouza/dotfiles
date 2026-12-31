// The browser helpers shared by the served page's scripts, run here with made-up browser objects.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SOURCE = fs.readFileSync(path.join(__dirname, 'dashboard-page-lib.js'), 'utf8');
const load = (globals = {}) => {
  const context = vm.createContext({ CSRF: 'token', ...globals });
  vm.runInContext(SOURCE, context);
  return (expression) => vm.runInContext(expression, context);
};

describe('pollWhileVisible', () => {
  test('rests while the page is hidden, and reads once as soon as it shows again', () => {
    const listeners = new Set();
    const ticks = [];
    const cleared = [];
    const document = { hidden: false, addEventListener: (_, f) => listeners.add(f), removeEventListener: (_, f) => listeners.delete(f) };
    const run = load({ document, setInterval: (f) => ticks.push(f), clearInterval: (id) => cleared.push(id) });
    let reads = 0;
    const stop = run('pollWhileVisible')(() => { reads += 1; }, 1000);
    ticks[0]();
    assert.equal(reads, 1);
    document.hidden = true;
    ticks[0]();
    listeners.forEach((f) => f());
    assert.equal(reads, 1);
    document.hidden = false;
    listeners.forEach((f) => f());
    assert.equal(reads, 2);
    stop();
    assert.deepEqual([cleared.length, listeners.size], [1, 0]);
  });
});

describe('getJson', () => {
  const answer = (status, body) => load({ fetch: async (path, options) => ({ path, options, status, ok: status < 300, json: async () => { if (body === undefined) throw new Error('not JSON'); return body; } }) })('getJson');
  test('returns the data of a good answer', async () => {
    assert.equal((await answer(200, { ok: true, n: 1 })('/api/x')).n, 1);
  });

  for (const [name, status, body] of [['a missing key', 401, { ok: false, error: 'x' }], ['a token from before a restart', 403, { ok: false, error: 'x', reload: true }]]) {
    test(`${name} means the page must be reloaded`, async () => {
      await assert.rejects(answer(status, body)('/api/x'), (err) => err.reload === true && /reload the page/.test(err.message));
    });
  }

  test('other failures keep the server words, or name the status', async () => {
    await assert.rejects(answer(403, { ok: false, error: 'Cross-site request refused.' })('/api/x'), (err) => !err.reload && err.message === 'Cross-site request refused.');
    await assert.rejects(answer(500)('/api/x'), /HTTP 500/);
  });

  test('no answer at all is marked as offline', async () => {
    const getJson = load({ fetch: async () => { throw new TypeError('Failed to fetch'); } })('getJson');
    await assert.rejects(getJson('/api/x'), (err) => err.offline === true && !err.reload);
  });
});

describe('pendingLanded', () => {
  const landed = load()('pendingLanded');
  const me = (text, at) => ({ kind: 'me', text, at });
  const pending = { text: 'two  spaces', sentAt: 1000, newestAt: 900 };
  test('a sent message has arrived when the same words show up, however they are spaced', () => {
    assert.equal(landed([me('two spaces', 950)], { ...pending, sentAt: 940, newestAt: 950 }), true);
  });
  test('or when any newer message of the user is there, as the server may hide part of the words', () => {
    assert.equal(landed([me('two [hidden]', 1100)], pending), true);
  });
  test('older messages, and answers, do not count', () => {
    assert.equal(landed([me('two spaces', 100_000), me('something', 900_000), { kind: 'agent', text: 'two spaces', at: 1_100_000 }], { ...pending, sentAt: 1_000_000, newestAt: 900_000 }), false);
    assert.equal(landed([], pending), false);
  });
});

test('foldIsOpen: a search opens every fold, else the choice of the user, else how it came', () => {
  const open = load()('foldIsOpen');
  assert.deepEqual([open('pins', false, false), open('', false, true), open('', true, false), open('', undefined, true), open('', undefined, false)], [true, false, true, true, false]);
});
