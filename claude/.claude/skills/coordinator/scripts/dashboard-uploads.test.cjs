// Runs against a private tmux server (-L socket), never the user's own panes.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const SOCKET = `agentctl-uploads-${process.pid}`;
process.env.COORDINATOR_TMUX_SOCKET = SOCKET;
delete process.env.TMUX_PANE;

const actions = require('./dashboard-actions.cjs');
const { COOKIE, createDashboardServer } = require('./dashboard-server.cjs');
const { KEEP_DAYS, MAX_FILE_BYTES, attachmentNote, safeName, splitAttachments, sweepUploads } = require('./dashboard-uploads.cjs');

const KEY = 'k'.repeat(43);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('made-up pixels')]);
const CSV = 'order,total\n1,10\n';
const tmux = (...args) => execFileSync('tmux', ['-L', SOCKET, ...args], { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const until = async (check) => {
  for (let i = 0; i < 40 && !check(); i++) await sleep(50);
  return check();
};

describe('file names', () => {
  test('keep a readable name and drop everything that could leave the folder', () => {
    assert.equal(safeName('../../etc/orders of today.CSV'), 'orders-of-today.csv');
    assert.equal(safeName('C:\\fake\\Captura de tela não.png'), 'Captura-de-tela-nao.png');
    assert.equal(safeName('.-hidden.png'), 'hidden.png');
    assert.equal(safeName('\u202egnp.txt'), 'gnp.txt');
    assert.equal(safeName('日本.png'), 'file.png');
    assert.ok(safeName(`${'a'.repeat(400)}.png`).length <= 80);
  });

  test('refuse programs, pages, archives and names without a type', () => {
    for (const name of ['run.sh', 'page.html', 'pic.svg', 'all.zip', 'macro.xlsm', 'noext', 'orders.csv.exe', '', null]) {
      assert.throws(() => safeName(name), actions.ActionError, String(name));
    }
  });
});

describe('the note about files in a message', () => {
  const one = '/ledger/tasks/a/uploads/20261231-101112-a1b2c3-bug.png';
  const two = '/ledger dir/uploads/20261231-101112-d4e5f6-orders.csv';
  test('names every file for the agent, and gives the page only the names', () => {
    const typed = `look at this ${attachmentNote([one, two])}`;
    assert.ok(typed.includes(one) && typed.includes(two));
    assert.deepEqual(splitAttachments(typed), { text: 'look at this', files: ['bug.png', 'orders.csv'] });
    assert.deepEqual(splitAttachments(attachmentNote([one])), { text: '', files: ['bug.png'] });
  });
  test('leaves other text alone', () => {
    for (const text of ['plain', 'see [attached files: /etc/passwd]', 'a [b]']) assert.deepEqual(splitAttachments(text), { text, files: [] });
  });
});

let env;
const request = ({ urlPath, headers = {}, body = '' }) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: env.port, method: 'POST', path: urlPath, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, json: () => JSON.parse(data) }));
    });
    req.on('error', reject);
    req.end(body);
  });
const headers = (extra = {}) => ({
  Host: `127.0.0.1:${env.port}`,
  Origin: `http://127.0.0.1:${env.port}`,
  Cookie: `${COOKIE}=${KEY}`,
  'X-Dashboard-Token': env.csrf,
  'Content-Type': 'application/octet-stream',
  ...extra,
});
const upload = (name, body, { target = 'id=ready-task', ...extra } = {}) => request({ urlPath: `/api/upload?${target}&name=${encodeURIComponent(name)}`, headers: headers(extra), body });
const send = (urlPath, payload) => request({ urlPath, headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(payload) });
const folder = (id) => path.join(env.stateDir, 'tasks', id, 'uploads');
const filesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

before(async () => {
  const scratch = tmpDir('agentctl-uploads-');
  const stateDir = path.join(scratch, 'state');
  const fakeClaude = path.join(scratch, 'claude');
  fs.symlinkSync(execFileSync('bash', ['-c', 'command -v tee'], { encoding: 'utf8' }).trim(), fakeClaude);
  const rule = '─'.repeat(16);
  const promptBox = `printf '%s\\n' '${rule}' '❯ ' '${rule}'`;
  const typed = { ready: path.join(scratch, 'ready.txt'), coordinator: path.join(scratch, 'coordinator.txt') };
  tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'twism', '-x', '300', '-y', '40', '-n', 'scratch', 'sleep 600');
  const open = (name, command, tags) => {
    const [windowId, paneId] = tmux('new-window', '-d', '-P', '-F', '#{window_id} #{pane_id}', '-t', 'twism:', '-n', name, command).split(' ');
    for (const [option, value] of tags) tmux('set-option', '-p', '-t', paneId, option, value);
    return { windowId, paneId };
  };
  const addTask = (id, command) => {
    const window = open(id, command, [[actions.TASK_OPTION, id], [actions.PROFILE_OPTION, 'twism']]);
    fs.mkdirSync(path.join(stateDir, 'tasks', id), { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'tasks', id, 'meta.json'), JSON.stringify({ id, name: id, session: 'twism', createdAt: new Date().toISOString(), ...window }));
    return window;
  };
  open('coordinator', `${promptBox}; exec ${fakeClaude} -a ${typed.coordinator} >/dev/null`, [[actions.ROLE_OPTION, 'coordinator']]);
  addTask('ready-task', `${promptBox}; exec ${fakeClaude} -a ${typed.ready} >/dev/null`);
  addTask('dialog-task', `printf '%s\\n' 'Do you want to go on?' '❯ 1. Yes'; exec ${fakeClaude} -a /dev/null >/dev/null`);
  const changing = addTask('changing-task', `${promptBox}; exec ${fakeClaude} -a /dev/null`);
  const auditFile = path.join(scratch, 'audit.jsonl');
  const server = createDashboardServer({ stateDir, key: KEY, auditFile });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  env = { server, port: server.address().port, stateDir, typed, changing, auditFile, scratch };
  const page = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: env.port, headers: { Host: `127.0.0.1:${env.port}`, Cookie: `${COOKIE}=${KEY}` } }, (res) => {
    let data = '';
    res.on('data', (c) => (data += c));
    res.on('end', () => resolve(data));
  }));
  env.csrf = page.match(/const CSRF = "([^"]+)"/)[1];
  await sleep(300);
});
after(() => {
  env?.server.close();
  try {
    tmux('kill-server');
  } catch {}
  fs.rmSync(path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, SOCKET), { force: true });
  fs.rmSync(env.scratch, { recursive: true, force: true });
});

describe('who may upload', () => {
  test('refuses what any other action refuses, and form content types', async () => {
    assert.equal((await upload('a.png', PNG, { Cookie: '' })).status, 401);
    assert.equal((await upload('a.png', PNG, { 'X-Dashboard-Token': 'x' })).status, 403);
    assert.equal((await upload('a.png', PNG, { Origin: 'null' })).status, 403);
    assert.equal((await upload('a.png', PNG, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await upload('a.png', PNG, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await upload('a.png', PNG, { 'X-Forwarded-For': '1.2.3.4' })).status, 403);
    assert.deepEqual(filesIn(folder('ready-task')), []);
  });

  test('refuses an unknown task, an agent behind a dialog and a bad file, and saves nothing', async () => {
    assert.equal((await upload('a.png', PNG, { target: 'id=nobody' })).status, 409);
    assert.equal((await upload('a.png', PNG, { target: 'id=..' })).status, 409);
    assert.equal((await upload('a.png', PNG, { target: 'profile=nobody' })).status, 409);
    const dialog = await upload('a.png', PNG, { target: 'id=dialog-task' });
    assert.equal(dialog.status, 409);
    assert.match(dialog.json().error, /dialog/);
    assert.equal((await upload('run.sh', 'echo')).status, 409);
    assert.match((await upload('a.png', 'not an image')).json().error, /not a real/i);
    assert.match((await upload('empty.csv', '')).json().error, /empty/i);
    assert.deepEqual([...filesIn(folder('ready-task')), ...filesIn(folder('dialog-task'))], []);
  });

  test('refuses a file over the limit and removes what it had received', async () => {
    const res = await upload('big.csv', Buffer.alloc(MAX_FILE_BYTES + 1, 'a'));
    assert.equal(res.status, 409);
    assert.match(res.json().error, /20 MB/);
    assert.deepEqual(filesIn(folder('ready-task')), []);
  });

  test('removes a file whose upload stops halfway', async () => {
    const req = http.request({ host: '127.0.0.1', port: env.port, method: 'POST', path: '/api/upload?id=ready-task&name=half.csv', headers: headers({ 'Content-Length': 1000 }) });
    req.on('error', () => {});
    req.write('order,total\n');
    assert.ok(await until(() => filesIn(folder('ready-task')).length === 1));
    req.destroy();
    assert.ok(await until(() => filesIn(folder('ready-task')).length === 0));
  });

  test('refuses an uploads folder that is a link to somewhere else', async () => {
    const elsewhere = tmpDir('agentctl-elsewhere-');
    fs.rmSync(folder('ready-task'), { recursive: true, force: true });
    fs.symlinkSync(elsewhere, folder('ready-task'));
    assert.notEqual((await upload('a.png', PNG)).status, 200);
    assert.deepEqual(fs.readdirSync(elsewhere), []);
    fs.unlinkSync(folder('ready-task'));
    fs.rmdirSync(elsewhere);
  });
});

describe('sending files', () => {
  test('types the message with the place of each file, keeps the files private and audits them', async () => {
    const image = (await upload('Bug screen.PNG', PNG)).json();
    const table = (await upload('orders.csv', CSV)).json();
    const res = await send('/api/reply', { id: 'ready-task', text: 'please check', files: [image.upload, table.upload] });
    assert.equal(res.status, 200);
    const names = filesIn(folder('ready-task')).sort();
    assert.equal(names.length, 2);
    assert.ok(await until(() => fs.readFileSync(env.typed.ready, 'utf8').includes('orders.csv')));
    const typed = fs.readFileSync(env.typed.ready, 'utf8');
    assert.match(typed, /\[via dashboard\] please check /);
    for (const name of names) {
      const file = path.join(folder('ready-task'), name);
      assert.ok(typed.includes(file));
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    }
    assert.equal(fs.statSync(folder('ready-task')).mode & 0o777, 0o700);
    assert.equal(fs.readFileSync(path.join(folder('ready-task'), names.find((n) => n.endsWith('orders.csv'))), 'utf8'), CSV);
    assert.match(fs.readFileSync(env.auditFile, 'utf8'), /Bug-screen\.png/);
  });

  test('sends files without text to a coordinator', async () => {
    const { upload: id } = (await upload('orders.csv', CSV, { target: 'profile=' })).json();
    assert.equal((await send('/api/message', { text: '', files: [id] })).status, 200);
    const [name] = filesIn(path.join(env.stateDir, 'uploads'));
    assert.ok(await until(() => fs.readFileSync(env.typed.coordinator, 'utf8').includes(name)));
  });

  test('refuses files of another agent, used twice, unknown or too many', async () => {
    const { upload: id } = (await upload('orders.csv', CSV)).json();
    assert.equal((await send('/api/message', { text: 'x', files: [id] })).status, 409);
    assert.equal((await send('/api/reply', { id: 'ready-task', text: 'x', files: [id, id] })).status, 409);
    for (const files of [['nope'], 'nope', [{}], Array(6).fill(id)]) assert.equal((await send('/api/reply', { id: 'ready-task', text: 'x', files })).status, 409);
    assert.equal((await send('/api/reply', { id: 'ready-task', text: '', files: [] })).status, 409);
    assert.equal((await send('/api/reply', { id: 'ready-task', text: '', files: [id] })).status, 200);
    assert.equal((await send('/api/reply', { id: 'ready-task', text: 'x', files: [id] })).status, 409);
  });

  test('keeps no file when the agent cannot take the message any more', async () => {
    const { upload: id } = (await upload('orders.csv', CSV, { target: 'id=changing-task' })).json();
    tmux('send-keys', '-t', env.changing.paneId, '-l', 'Do you want to go on?');
    tmux('send-keys', '-t', env.changing.paneId, 'Enter');
    await sleep(200);
    assert.equal((await send('/api/reply', { id: 'changing-task', text: 'x', files: [id] })).status, 409);
    assert.deepEqual(filesIn(folder('changing-task')), []);
  });
});

describe('sweepUploads', () => {
  test('deletes old files and abandoned uploads only', () => {
    const stateDir = tmpDir('agentctl-sweep-');
    const now = Date.now();
    const add = (dir, name, ageDays) => {
      const full = path.join(stateDir, dir);
      fs.mkdirSync(full, { recursive: true });
      fs.writeFileSync(path.join(full, name), 'x');
      const at = new Date(now - ageDays * 86400e3);
      fs.utimesSync(path.join(full, name), at, at);
      return path.join(full, name);
    };
    const old = add('tasks/a/uploads', '20260101-101112-a1b2c3-old.csv', KEEP_DAYS + 1);
    const recent = add('tasks/a/uploads', '20261201-101112-a1b2c3-new.csv', KEEP_DAYS - 1);
    const left = add('uploads', `.pending-${'a'.repeat(32)}`, 1);
    const mine = add('tasks/a/uploads', 'kept-by-hand.csv', 400);
    const brief = add('tasks/a', 'brief.md', 400);
    sweepUploads([stateDir, '/nowhere'], now);
    assert.deepEqual([old, recent, left, mine, brief].map((f) => fs.existsSync(f)), [false, true, false, true, true]);
    fs.rmSync(stateDir, { recursive: true });
  });
});
