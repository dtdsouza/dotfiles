// The files waiting in a chat's message box, run here with made-up browser objects.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { ACCEPT, MAX_FILES, MAX_FILE_BYTES } = require('./dashboard-uploads.cjs');

const SOURCE = ['dashboard-page-lib.js', 'dashboard-attach-client.js'].map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8')).join('\n');
const LIMITS = { accept: ACCEPT, maxFiles: MAX_FILES, maxBytes: MAX_FILE_BYTES };
const load = (globals = {}) => {
  const context = vm.createContext({ CSRF: 'token', ATTACH: LIMITS, document: { addEventListener: () => {} }, ...globals });
  vm.runInContext(SOURCE, context);
  return (expression) => vm.runInContext(expression, context);
};
const file = (name, size = 10) => ({ name, size });

describe('pickFiles', () => {
  const pick = load()('pickFiles');
  test('adds files that fit and says why the others do not', () => {
    const names = (r) => Array.from(r.files, (f) => f.name);
    const good = pick([file('a.csv')], [file('Bug.PNG')], LIMITS);
    assert.deepEqual([names(good), good.problem], [['a.csv', 'Bug.PNG'], '']);
    const wrong = pick([], [file('run.sh'), file('b.csv')], LIMITS);
    assert.deepEqual(names(wrong), ['b.csv']);
    assert.match(wrong.problem, /type/);
    assert.match(pick([], [file('big.csv', MAX_FILE_BYTES + 1)], LIMITS).problem, /20\.0 MB/);
    const many = pick([], Array.from({ length: MAX_FILES + 1 }, (_, i) => file(`${i}.csv`)), LIMITS);
    assert.equal(many.files.length, MAX_FILES);
    assert.match(many.problem, /Up to 5/);
  });
});

describe('uploadAll', () => {
  const formWith = (button) => ({ querySelector: () => button });
  const answer = (status, body) => Promise.resolve({ ok: status === 200, status, json: async () => body });
  test('sends the files one by one with the page token, and gives their ids', async () => {
    const calls = [];
    const button = { textContent: 'Send' };
    const run = load({ fetch: (url, options) => { calls.push([url, options.headers['X-Dashboard-Token'], button.textContent]); return answer(200, { ok: true, upload: `id${calls.length}` }); } });
    const ids = await run('uploadAll')(formWith(button), [file('a b.csv'), file('c.png')], 'id=task');
    assert.deepEqual([...ids], ['id1', 'id2']);
    assert.deepEqual(calls, [['/api/upload?id=task&name=a%20b.csv', 'token', 'Sending 1/2'], ['/api/upload?id=task&name=c.png', 'token', 'Sending 2/2']]);
    assert.equal(button.textContent, 'Send');
  });
  test('stops at the first refusal with the reason', async () => {
    const button = { textContent: 'Send' };
    const run = load({ fetch: () => answer(409, { ok: false, error: 'It shows a dialog.' }) });
    await assert.rejects(run('uploadAll')(formWith(button), [file('a.csv'), file('b.csv')], 'id=task'), /dialog/);
    assert.equal(button.textContent, 'Send');
  });
});
