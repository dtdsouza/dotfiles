// What the dashboard could not read is said on the page, and every read is refused in the same words.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentctl-warnings-'));
process.env.AGENTCTL_TMUX_SOCKET = `agentctl-warnings-${process.pid}`;
const { createDashboardServer, COOKIE } = require('./dashboard-server.cjs');

const KEY = 'w'.repeat(43);
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o600 });
};
const addTask = (stateDir, id) => write(path.join(stateDir, 'tasks', id, 'meta.json'), JSON.stringify({ id, title: id, createdAt: new Date().toISOString() }));

const start = async (profiles) => {
  const server = createDashboardServer({ stateDir: profiles[0].stateDir, profiles, key: KEY, auditFile: path.join(root, 'audit.jsonl'), reviews: { file: path.join(root, 'none.json'), command: ['false'] }, shareMs: { panes: 0, board: 0 } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const get = (target, headers = {}) =>
    new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: target, headers: { Host: `127.0.0.1:${port}`, Cookie: `${COOKIE}=${KEY}`, ...headers } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      }).on('error', reject);
    });
  const page = (await get('/')).body;
  return { server, get, page, token: page.match(/const CSRF = "([^"]+)"/)[1] };
};
const profile = (name) => ({ name, label: name === 'twism' ? 'Twism' : 'Personal', stateDir: path.join(root, name), session: '', harness: 'claude' });
const warningOf = (html) => (html.match(/<p class="swarn"[^>]*>([^]*?)<\/p>/) || [])[1];

describe('what could not be read', () => {
  let env;
  before(async () => {
    addTask(path.join(root, 'twism'), 'map-pins');
    env = await start([profile('twism'), profile('personal')]);
  });
  after(() => env.server.close());
  const board = async () => JSON.parse((await env.get('/api/board', { 'X-Dashboard-Token': env.token })).body);

  test('a clean ledger says nothing', async () => {
    assert.equal(warningOf(env.page), undefined);
  });

  test('broken tasks and a broken groups file make one line, escaped, with the profile named', async () => {
    write(path.join(root, 'twism', 'tasks', 'torn', 'meta.json'), '{"id":');
    write(path.join(root, 'twism', 'tasks', 'empty', 'meta.json'), 'null');
    write(path.join(root, 'personal', 'groups.json'), JSON.stringify({ groups: { '<b>Bad': { label: 'x' } } }));
    const { sidebar } = await board();
    const line = warningOf(sidebar);
    assert.match(line, /Twism: 2 tasks could not be read/);
    assert.match(line, /Personal: groups\.json/);
    assert.doesNotMatch(line, /<b>/);
    assert.equal(sidebar.match(/class="swarn"/g).length, 1);
  });

  test('a task folder that has no record yet is not a problem: it is being created', async () => {
    for (const id of ['torn', 'empty']) fs.rmSync(path.join(root, 'twism', 'tasks', id), { recursive: true });
    fs.rmSync(path.join(root, 'personal', 'groups.json'));
    fs.mkdirSync(path.join(root, 'twism', 'tasks', 'newborn'));
    assert.equal(warningOf((await board()).sidebar), undefined);
  });
});

describe('every read', () => {
  let env;
  before(async () => { env = await start([profile('twism')]); });
  after(() => env.server.close());
  const READS = ['/api/board', '/api/chat?id=map-pins', '/api/task?id=map-pins', '/api/files', '/api/peek?id=map-pins', '/api/coordinator/peek', '/api/loops', '/api/loops/status?loop=x', '/api/loops/draft?loop=x&id=y', '/api/reviews/status?ref=x', '/api/reviews/detail?ref=x'];

  test('is refused in the same way, and asks for a reload only when the token is old', async () => {
    for (const target of READS) {
      const ask = async (headers) => { const res = await env.get(target, headers); return [res.status, JSON.parse(res.body).reload === true]; };
      assert.deepEqual(await ask({ 'X-Dashboard-Token': 'old' }), [403, true], target);
      assert.deepEqual(await ask({ 'X-Dashboard-Token': env.token, Cookie: '' }), [401, false], target);
      assert.deepEqual(await ask({ 'X-Dashboard-Token': env.token, 'Sec-Fetch-Site': 'cross-site' }), [403, false], target);
    }
  });

  test('shares one budget, except the review status that is polled after an approval', async () => {
    const auth = { 'X-Dashboard-Token': env.token };
    for (let i = 0; i < 245; i += 1) await env.get('/api/files', auth);
    for (const target of READS) assert.equal((await env.get(target, auth)).status, target.startsWith('/api/reviews/status') ? 400 : 429, target);
  });
});

test('an action skips a record that is not one', () => {
  const stateDir = path.join(root, 'odd');
  addTask(stateDir, 'fine');
  write(path.join(stateDir, 'tasks', 'odd', 'meta.json'), 'null');
  assert.deepEqual(require('./dashboard-actions.cjs').readLedger(stateDir).map((m) => m.id), ['fine']);
});
