// Test helper: runs a rendered page's own script against a small stand-in for the browser.
const vm = require('vm');

const classListOf = () => {
  const names = new Set();
  return {
    add: (...n) => n.forEach((x) => names.add(x)),
    remove: (...n) => n.forEach((x) => names.delete(x)),
    toggle: (n, on = !names.has(n)) => { if (on) names.add(n); else names.delete(n); return on; },
    contains: (n) => names.has(n),
  };
};

const fakeElement = (name) => {
  const found = new Map();
  const listeners = [];
  return {
    name, listeners, classList: classListOf(), dataset: {}, style: { setProperty() {} }, attributes: {}, innerHTML: '', textContent: '', value: '', hidden: false, scrollHeight: 0, scrollTop: 0, clientHeight: 0,
    addEventListener: (type, run) => listeners.push({ type, run }),
    emit: (type, event = {}) => listeners.filter((l) => l.type === type).forEach((l) => l.run({ type, target: null, preventDefault() {}, stopPropagation() {}, ...event })),
    dispatchEvent() {},
    removeEventListener() {}, setAttribute(k, v) { this.attributes[k] = String(v); }, removeAttribute(k) { delete this.attributes[k]; }, getAttribute(k) { return this.attributes[k] ?? null; },
    getBoundingClientRect: () => ({ width: 300 }), inert: name === '.drawer', scrollIntoView() {}, append() {}, remove() {}, closest: () => null, matches: () => false, contains: () => false,
    focus() { this.focused = true; }, blur() {}, insertAdjacentHTML() {}, replaceChildren() {},
    querySelectorAll: () => [],
    querySelector(selector) { if (/\.armed|\.approving/.test(selector)) return null; if (!found.has(selector)) found.set(selector, fakeElement(selector)); return found.get(selector); },
  };
};

// respond(path) => { status, body } or a promise of one; missing elements are selectors that find nothing.
const openPage = (html, { hash = '', respond = () => ({ status: 200, body: { ok: true } }), missing = ['dialog[open]', 'textarea.dfedit', '.tabbar .tdot'], reduced = false } = {}) => {
  const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].pop()[1];
  const documentElement = fakeElement('html');
  const body = fakeElement('body');
  body.classList.add(...((html.match(/<body class="([^"]*)"/) || [])[1] || '').split(' ').filter(Boolean));
  const root = fakeElement('document');
  const requests = [];
  const timers = [];
  const document = Object.assign(root, { body, documentElement, activeElement: null, hidden: false, createElement: fakeElement, createTextNode: (t) => t });
  const find = root.querySelector.bind(root);
  document.querySelector = (selector) => (missing.includes(selector) ? null : find(selector));
  const location = { hash, pathname: '/', reload() { this.reloaded = true; } };
  const stored = new Map();
  const sandbox = {
    document, location, console, requests, URL,
    history: { state: null, replaceState: (_, __, to) => { location.hash = to.includes('#') ? to.slice(to.indexOf('#')) : ''; } },
    CustomEvent: class { constructor(type, options) { Object.assign(this, { type, ...options }); } },
    localStorage: { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) },
    navigator: {}, matchMedia: () => ({ matches: reduced, addEventListener() {} }), scrollTo() {},
    setInterval: (run, ms) => timers.push({ run, ms }), clearInterval() {}, setTimeout: () => 0, clearTimeout() {},
    addEventListener: (type, run) => root.addEventListener(type, run),
    fetch: async (path, options = {}) => {
      requests.push({ path, options });
      const { status, body: answer } = await respond(path, options);
      return { status, ok: status >= 200 && status < 300, json: async () => { if (answer === undefined) throw new Error('not JSON'); return answer; } };
    },
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(script, context);
  return { document, location, requests, timers, run: (code) => vm.runInContext(code, context), settle: () => new Promise((resolve) => setImmediate(() => setImmediate(resolve))) };
};

module.exports = { openPage, fakeElement };
