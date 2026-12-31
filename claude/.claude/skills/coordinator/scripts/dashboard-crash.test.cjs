// The dashboard process must outlive any single bad request.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

process.env.COORDINATOR_TMUX_SOCKET = `agentctl-crash-test-${process.pid}`;
delete process.env.TMUX_PANE;

const { COOKIE, createDashboardServer } = require('./dashboard-server.cjs');

const KEY = 'k'.repeat(43);
let env;

// http.request() normalises some bad targets, so the request line is written by hand.
const rawGet = (target, token = '') =>
  new Promise((resolve, reject) => {
    const socket = net.connect(env.port, '127.0.0.1', () => socket.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${env.port}\r\nCookie: ${COOKIE}=${KEY}\r\nX-Dashboard-Token: ${token}\r\nConnection: close\r\n\r\n`));
    socket.setTimeout(3000, () => socket.destroy(new Error('no answer')));
    let data = '';
    socket.on('data', (c) => (data += c));
    socket.on('end', () => resolve({ status: Number(data.split(' ')[1]), body: data }));
    socket.on('error', reject);
  });

before(async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentctl-crash-'));
  fs.mkdirSync(path.join(stateDir, 'tasks'));
  const files = { policy: { roots: [] }, index: { list: () => [] }, signer: { verify: () => { throw new Error('made-up viewer failure'); } } };
  const server = createDashboardServer({ stateDir, key: KEY, auditFile: path.join(stateDir, 'audit.jsonl'), files, reviews: { file: path.join(stateDir, 'none.json'), command: ['false'] } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  env = { server, stateDir, port: server.address().port };
});
after(() => {
  env.server.closeAllConnections();
  env.server.close();
});

test('a target that is not a URL gets a 400, and the next request works', async () => {
  assert.equal((await rawGet('//')).status, 400);
  assert.equal((await rawGet('/')).status, 200);
});

test('a read that throws gets a 500 without details, and the next request works', async () => {
  const token = (await rawGet('/')).body.match(/const CSRF = "([^"]+)"/)[1];
  const tasks = path.join(env.stateDir, 'tasks');
  fs.rmSync(tasks, { recursive: true });
  fs.writeFileSync(tasks, 'not a folder');
  const broken = await rawGet('/api/task?id=a', token);
  fs.rmSync(tasks);
  assert.equal(broken.status, 500);
  assert.ok(!broken.body.includes(env.stateDir));
  assert.equal((await rawGet('/')).status, 200);
});

test('a failure inside the file viewer gets a 500 too', async () => {
  assert.equal((await rawGet('/v/1.1.x/a.html')).status, 500);
  assert.equal((await rawGet('/')).status, 200);
});
