// What must not leave the server: typed text in the log, terminal text in the page data, page files others can read.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'agentctl-privacy-'));
const CAPTURE = `${'─'.repeat(12)}\n❯ PANE-TEXT\n${'─'.repeat(12)}\n  ctx:40% used`;
const PANES = ['%1|@1|twism|0|claude|coordinator|twism||1|/dev/null|coordinator', '%2|@2|twism|0|claude||twism|map-pins|1|/dev/null|map-pins'];
// A stand-in tmux with one coordinator and one worker, where typing always fails.
fs.writeFileSync(path.join(scratch, 'tmux'), `#!/bin/bash
[[ "$1" == -L ]] && shift 2
case "$1" in
  list-panes) printf '%s\\n' ${PANES.map((p) => `'${p}'`).join(' ')};;
  capture-pane) cat ${path.join(scratch, 'capture.txt')};;
  *) echo "cannot do: $*" >&2; exit 3;;
esac
`, { mode: 0o755 });
fs.writeFileSync(path.join(scratch, 'capture.txt'), CAPTURE);
process.env.PATH = `${scratch}:${process.env.PATH}`;
process.env.XDG_CONFIG_HOME = path.join(scratch, 'config');
delete process.env.TMUX_PANE;

const { COOKIE, createDashboardServer } = require('./dashboard-server.cjs');
const { writePage } = require('./dashboard.cjs');

const KEY = 'k'.repeat(43);
let env;

const request = (method, urlPath, { headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: env.port, method, path: urlPath, headers: { Host: `127.0.0.1:${env.port}`, Cookie: `${COOKIE}=${KEY}`, ...(env.csrf ? { 'X-Dashboard-Token': env.csrf } : {}), ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    req.end(body);
  });

before(async () => {
  const stateDir = path.join(scratch, 'state');
  const dir = path.join(stateDir, 'tasks', 'map-pins');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id: 'map-pins', name: 'map-pins', session: 'twism', windowId: '@2', paneId: '%2', model: 'sonnet', createdAt: new Date().toISOString() }));
  const server = createDashboardServer({ stateDir, key: KEY, auditFile: path.join(scratch, 'audit.jsonl'), reviews: { file: path.join(scratch, 'none.json'), command: ['false'] } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  env = { server, stateDir, port: server.address().port };
  env.page = (await request('GET', '/')).body;
  env.csrf = env.page.match(/const CSRF = "([^"]+)"/)[1];
});
after(() => env.server.close());

test('a message that could not be typed is not written to the log', async () => {
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  const headers = { Origin: `http://127.0.0.1:${env.port}`, 'Content-Type': 'application/json' };
  const sent = await request('POST', '/api/message', { headers, body: JSON.stringify({ text: 'PRIVATE-WORDS' }) });
  console.error = original;
  assert.equal(sent.status, 500);
  assert.doesNotMatch(logged.join('\n') + sent.body, /PRIVATE-WORDS/);
  assert.match(logged.join('\n'), /\/api\/message failed.*3/);
});

describe('terminal text', () => {
  test('is not in the served page or board, which still show the memory used', async () => {
    const board = (await request('GET', '/api/board')).body;
    for (const body of [env.page, board]) assert.doesNotMatch(body, /PANE-TEXT/);
    assert.match(env.page, /60% used/);
  });

  test('stays in the file copy, which only its owner can read', () => {
    const out = path.join(scratch, 'status.html');
    writePage(env.stateDir, out);
    assert.match(fs.readFileSync(out, 'utf8'), /PANE-TEXT/);
    assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  });
});

for (const header of ['X-Forwarded-For', 'X-Forwarded-Proto', 'Tailscale-User-Login', 'Tailscale-Funnel-Request']) {
  test(`a local address that arrives with ${header} came through a proxy and is refused`, async () => {
    assert.equal((await request('GET', '/', { headers: { [header]: 'x' } })).status, 403);
  });
}
