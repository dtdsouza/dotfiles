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
