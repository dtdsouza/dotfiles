// How often a page read goes to tmux and ps, and what it shows when they do not answer.
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'agentctl-reads-'));
const file = (name) => path.join(scratch, name);
// Stand-ins that count their calls. tmux answers a list and any sequence of captures; `mode` breaks it.
fs.writeFileSync(file('tmux'), `#!/bin/bash
echo "tmux $1" >> ${file('calls')}
[[ "$1" == -L ]] && shift 2
case "$(cat ${file('mode')})" in
  broken) echo 'lost the server' >&2; exit 1;;
  none) echo 'no server running on /tmp/x' >&2; exit 1;;
  slow) exec sleep 8;;
esac
[[ "$1" == list-panes ]] && exec cat ${file('panes')}
while [[ $# -gt 0 ]]; do
  one=(); while [[ $# -gt 0 && "$1" != ';' ]]; do one+=("$1"); shift; done; shift
  if [[ "\${one[0]}" == capture-pane ]]; then id="\${one[-1]}"; [[ "$id" == "$(cat ${file('gone')})" ]] && { echo "can't find pane" >&2; exit 1; }; printf 'text of %s\\n  ctx:%s0%% used\\n' "$id" "\${id#%}"
  else echo "\${one[-1]}"; fi
done
`, { mode: 0o755 });
fs.writeFileSync(file('ps'), `#!/bin/bash\necho ps >> ${file('calls')}\nexec /bin/ps "$@"\n`, { mode: 0o755 });
process.env.PATH = `${scratch}:${process.env.PATH}`;
process.env.XDG_CONFIG_HOME = file('config');
delete process.env.TMUX_PANE;
delete process.env.COORDINATOR_TMUX_SOCKET;

const { captureAll } = require('./pane-captures.cjs');
const { listPanes, readPanes } = require('./task-tabs.cjs');
const { createSharedRead } = require('./shared-read.cjs');
const { COOKIE, createDashboardServer } = require('./dashboard-server.cjs');

const KEY = 'k'.repeat(43);
const row = (n, id) => `%${n}|@${n}|twism|0|claude||twism|${id}|1|/dev/null|${id}`;
const calls = (name) => fs.readFileSync(file('calls'), 'utf8').split('\n').filter((l) => l.startsWith(name)).length;
const setMode = (mode) => fs.writeFileSync(file('mode'), mode);
const setPanes = (...rows) => fs.writeFileSync(file('panes'), rows.map((r) => `${r}\n`).join(''));

beforeEach(() => {
  setMode('ok');
  setPanes(row(1, 'task-a'), row(2, 'task-b'), row(3, 'task-c'));
  fs.writeFileSync(file('gone'), '');
  fs.writeFileSync(file('calls'), '');
});

describe('captureAll', () => {
  test('reads every pane with one tmux call', () => {
    assert.deepEqual([...captureAll(['%1', '%2', '%3'])].map(([id, text]) => [id, text.split('\n')[0]]), [['%1', 'text of %1'], ['%2', 'text of %2'], ['%3', 'text of %3']]);
    assert.equal(calls('tmux'), 1);
    assert.equal(captureAll([]).size, 0);
  });

  test('one pane that just closed does not hide the others', () => {
    fs.writeFileSync(file('gone'), '%2');
    const texts = captureAll(['%1', '%2', '%3']);
    assert.deepEqual([texts.get('%2'), texts.get('%3').split('\n')[0]], ['', 'text of %3']);
  });
});

describe('reading the panes', () => {
  test('asks ps once', () => {
    assert.equal(readPanes().length, 3);
    assert.equal(calls('ps'), 1);
  });

  test('no tmux server means no panes; any other failure is reported, except to actions', () => {
    setMode('none');
    assert.deepEqual(readPanes(), []);
    setMode('broken');
    assert.throws(() => readPanes());
    assert.deepEqual(listPanes(), []);
  });

  test('a tmux that hangs is given up on', () => {
    setMode('slow');
    const started = Date.now();
    assert.throws(() => readPanes());
    assert.ok(Date.now() - started < 5000);
  });
});

test('createSharedRead repeats a fresh answer, keeps the last good one on failure, and forgets on request', () => {
  let now = 0;
  let next = () => 1;
  const shared = createSharedRead(() => next(), { ttlMs: 100, retryMs: 1000, now: () => now });
  assert.equal(shared.get(), 1);
  next = () => 2;
  assert.equal(shared.get(), 1);
  shared.clear();
  assert.equal(shared.get(), 2);
  now = 200;
  next = () => { throw new Error('made-up'); };
  assert.equal(shared.get(), 2);
  next = () => 3;
  now = 400;
  assert.equal(shared.get(), 2, 'waits before trying again');
  now = 1300;
  assert.equal(shared.get(), 3);
  assert.throws(() => createSharedRead(() => { throw new Error('first'); }, { ttlMs: 1 }).get(), /first/);
});

describe('the server', () => {
  let env;
  const request = (method, urlPath, body) =>
    new Promise((resolve, reject) => {
      const headers = { Host: `127.0.0.1:${env.port}`, Cookie: `${COOKIE}=${KEY}`, Origin: `http://127.0.0.1:${env.port}`, 'Content-Type': 'application/json', 'X-Dashboard-Token': env.csrf || '' };
      const req = http.request({ host: '127.0.0.1', port: env.port, method, path: urlPath, headers }, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      });
      req.on('error', reject);
      req.end(body && JSON.stringify(body));
    });
  const board = async () => JSON.parse((await request('GET', '/api/board')).body);
  const start = async (options = {}) => {
    const stateDir = fs.mkdtempSync(file('state-'));
    for (const [n, id] of [[1, 'task-a'], [2, 'task-b'], [3, 'task-c']]) {
      fs.mkdirSync(path.join(stateDir, 'tasks', id), { recursive: true });
      fs.writeFileSync(path.join(stateDir, 'tasks', id, 'meta.json'), JSON.stringify({ id, name: id, session: 'twism', windowId: `@${n}`, paneId: `%${n}`, model: 'sonnet', createdAt: new Date().toISOString(), ...(n === 3 ? { archivedAt: new Date().toISOString() } : {}) }));
    }
    const server = createDashboardServer({ stateDir, key: KEY, auditFile: file('audit.jsonl'), reviews: { file: file('none.json'), command: ['false'] }, ...options });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    env = { server, port: server.address().port };
    env.csrf = (await request('GET', '/')).body.match(/const CSRF = "([^"]+)"/)[1];
    fs.writeFileSync(file('calls'), '');
  };
  after(() => env.server.close());

  test('several readers at once share one look at tmux', async () => {
    await start();
    await Promise.all([request('GET', '/api/board'), request('GET', '/api/board'), request('GET', '/')]);
    assert.ok(calls('tmux') <= 2 && calls('ps') <= 1, fs.readFileSync(file('calls'), 'utf8'));
    env.server.close();
  });

  test('an action looks at tmux itself, whatever the readers share, and the next board is new', async () => {
    await start();
    await board();
    setPanes(row(1, 'task-a'), row(3, 'other-task'));
    const refused = await request('POST', '/api/tabs/close', { id: 'task-c' });
    assert.equal(refused.status, 409);
    assert.match(refused.body, /no longer owns that tab|has no open tab/);
    assert.deepEqual(Object.keys((await board()).times), ['task-a']);
    env.server.close();
  });

  test('when tmux stops answering, the last good board stays instead of every tab reading as closed', async () => {
    await start({ shareMs: { panes: 0, board: 0 } });
    const good = await board();
    setMode('broken');
    const kept = await board();
    assert.deepEqual([Object.keys(kept.times), kept.versions], [['task-a', 'task-b', 'task-c'], good.versions]);
    assert.deepEqual([good.stale, kept.stale], [undefined, true], 'and says it is old');
  });
});
