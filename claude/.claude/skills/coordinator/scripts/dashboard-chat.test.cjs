// The chat sidebar page and its two reads, against a private tmux server and a throwaway Claude home.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const SOCKET = `agentctl-chat-test-${process.pid}`;
process.env.COORDINATOR_TMUX_SOCKET = SOCKET;
delete process.env.TMUX_PANE;

const actions = require('./dashboard-actions.cjs');
const { COOKIE, createDashboardServer } = require('./dashboard-server.cjs');

const KEY = 'k'.repeat(43);
const SID = '11111111-2222-4333-8444-555555555555';
const tmux = (...args) => execFileSync('tmux', ['-L', SOCKET, ...args], { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
let env;

const get = (urlPath, headers = {}) =>
  new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: env.port, path: urlPath, headers: { Host: `127.0.0.1:${env.port}`, Cookie: `${COOKIE}=${KEY}`, 'X-Dashboard-Token': env.csrf || '', ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data, json: () => JSON.parse(data) }));
    }).on('error', reject);
  });
const newWindow = (name, command) => {
  const [windowId, paneId] = tmux('new-window', '-d', '-P', '-F', '#{window_id} #{pane_id}', '-t', 'twism:', '-n', name, command).split(' ');
  tmux('set-window-option', '-t', windowId, 'automatic-rename', 'off');
  return { windowId, paneId };
};
const writeTask = (stateDir, meta) => {
  const dir = path.join(stateDir, 'tasks', meta.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ name: meta.id, session: 'twism', model: 'sonnet', workdir: '/w/map', createdAt: new Date().toISOString(), ...meta }));
};
const line = (text) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text }] } });

before(async () => {
  const scratch = tmpDir('agentctl-chat-');
  const claude = path.join(scratch, 'claude');
  fs.symlinkSync(execFileSync('bash', ['-c', 'command -v tee'], { encoding: 'utf8' }).trim(), claude);
  tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'twism', '-x', '200', '-y', '40', '-n', 'scratch', 'sleep 600');
  const coordinator = newWindow('coordinator', `printf '%s\\n' '────────────────' '❯ ' '────────────────'; exec ${claude} -a /dev/null >/dev/null`);
  tmux('set-option', '-p', '-t', coordinator.paneId, actions.ROLE_OPTION, 'coordinator');
  const worker = newWindow('map-pins', `printf '%s\\n' 'Do you want to proceed?' '❯ 1. Yes'; exec ${claude} -a /dev/null >/dev/null`);
  tmux('set-option', '-p', '-t', worker.paneId, actions.TASK_OPTION, 'map-pins', ';', 'set-option', '-p', '-t', worker.paneId, actions.PROFILE_OPTION, 'twism');
  await sleep(300);

  const claudeDir = path.join(scratch, 'home');
  fs.mkdirSync(path.join(claudeDir, 'projects', '-w-map'), { recursive: true });
  fs.mkdirSync(path.join(claudeDir, 'sessions'));
  const file = path.join(claudeDir, 'projects', '-w-map', `${SID}.jsonl`);
  fs.writeFileSync(file, `${line('Hello from the coordinator')}\n`);
  const pid = tmux('display-message', '-p', '-t', coordinator.paneId, '#{pane_pid}');
  fs.writeFileSync(path.join(claudeDir, 'sessions', `${pid}.json`), JSON.stringify({ sessionId: SID, status: 'busy' }));
  fs.writeFileSync(path.join(claudeDir, 'projects', '-w-map', `${SID.replace(/^1/, '2')}.jsonl`), `${JSON.stringify({ type: 'custom-title', customTitle: 'map-old' })}\n${line('Old task done')}\n`);

  const stateDir = tmpDir('agentctl-chat-state-');
  fs.writeFileSync(path.join(stateDir, 'groups.json'), JSON.stringify({ maps: { label: 'Store <maps>', prefixes: ['map'], epic: 'TWISM-1' } }), { mode: 0o600 });
  writeTask(stateDir, { id: 'map-pins', tickets: ['TWISM-7'], epic: 'TWISM-1', ...worker });

  writeTask(stateDir, { id: 'map-old', archivedAt: new Date().toISOString() });
  fs.writeFileSync(path.join(stateDir, 'subgroups.json'), JSON.stringify({ 'TWISM-7': 'Fast <pins>' }), { mode: 0o600 });
  writeTask(stateDir, { id: 'other-codex', harness: 'codex', archivedAt: new Date().toISOString() });
  const profiles = [{ name: 'twism', label: 'Twism', stateDir, session: '', harness: 'claude', claudeDir }];
  const server = createDashboardServer({ stateDir, profiles, key: KEY, auditFile: path.join(scratch, 'audit.jsonl'), reviews: { file: path.join(scratch, 'none.json'), command: ['false'] } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  env = { server, port: server.address().port, file };
  env.page = (await get('/')).body;
  env.csrf = env.page.match(/const CSRF = "([^"]+)"/)[1];
});
after(() => {
  env?.server.close();
  try {
    tmux('kill-server');
  } catch {}
});

describe('GET /api/chat', () => {
  test('returns the coordinator conversation and that it is working', async () => {
    const chat = (await get('/api/chat?coordinator=twism')).json();
    assert.deepEqual([chat.ok, chat.busy, chat.dialog, chat.entries.at(-1).text], [true, true, false, 'Hello from the coordinator']);
  });

  test('sends nothing again while the conversation has not changed', async () => {
    const { version } = (await get('/api/chat?coordinator=twism')).json();
    const again = (await get(`/api/chat?coordinator=twism&since=${encodeURIComponent(version)}`)).json();
    assert.deepEqual([again.unchanged, 'entries' in again], [true, false]);
  });

  test('a closed task still shows its conversation', async () => {
    const chat = (await get('/api/chat?id=map-old')).json();
    assert.deepEqual([chat.ok, chat.live, chat.entries.at(-1).text], [true, false, 'Old task done']);
  });

  test('without a conversation it explains why, and still reports an open dialog', async () => {
    const pins = (await get('/api/chat?id=map-pins')).json();
    assert.deepEqual([pins.ok, pins.dialog, pins.entries.length], [true, true, 0]);
    assert.match(pins.reason, /conversation/);
    assert.match((await get('/api/chat?id=other-codex')).json().reason, /Codex/);
  });

  test('refuses unknown tasks, paths, unknown profiles and a missing cookie, token or foreign origin', async () => {
    for (const query of ['id=nope', 'id=../../etc/passwd', 'coordinator=nope', '']) assert.equal((await get(`/api/chat?${query}`)).status, 409, query);
    assert.equal((await get('/api/chat?coordinator=twism', { Cookie: '' })).status, 401);
    assert.equal((await get('/api/chat?coordinator=twism', { 'X-Dashboard-Token': 'x' })).status, 403);
    assert.equal((await get('/api/chat?coordinator=twism', { Origin: 'null' })).status, 403);
    assert.equal((await get('/api/chat?coordinator=twism', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  });
});

describe('the page', () => {
  test('lists the coordinator in a suit and the tasks folded by group, escaped', () => {
    assert.match(env.page, /<nav class="side"/);
    assert.match(env.page, /href="#coordinator\/twism"[^]*?#spr-coordinator/);
    assert.match(env.page, /<details class="grp" data-group="maps"[^]*?Store &lt;maps&gt;[^]*?href="#chat\/map-pins"/);
  });

  test('the sidebar characters do not restyle the small buttons on the board cards', () => {
    assert.match(env.page, /class="mini"[^>]*data-peek|data-peek[^>]*class="mini"|class="mini" type="button"/);
    assert.doesNotMatch(env.page, /\.mini\{[^}]*zoom/);
    assert.doesNotMatch(env.page.match(/<nav class="side"[^]*?<\/nav>/)[0], /class="mini"/);
  });

  test('shows the Jira task as a subgroup inside its group, on the sidebar and the board', () => {
    assert.match(env.page, /data-group="maps"[^]*?<details class="sub" data-group="maps\/TWISM-7"[^>]*><summary[^>]*>[^]*?TWISM-7 Fast &lt;pins&gt;[^]*?href="#chat\/map-pins"/);
    assert.match(env.page, /<div class="csh">TWISM-7 Fast &lt;pins&gt;<\/div>/);
  });

  test('can be resized and starts light, with the theme set before the first paint', () => {
    assert.match(env.page, /<div class="grip" role="separator"[^>]*aria-valuemin="\d+" aria-valuemax="\d+"/);
    assert.ok(env.page.indexOf('agents.theme') < env.page.indexOf('<body'));
    assert.match(env.page, /:root\{color-scheme:light/);
    assert.doesNotMatch(env.page, /prefers-color-scheme/);
  });

  test('its scripts parse', () => {
    for (const [, script] of env.page.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new Function(script));
  });
});

test('GET /api/board returns fresh lists without the key, token or old tasks in full', async () => {
  const res = await get('/api/board');
  const board = res.json();
  assert.match(board.sidebar, /data-group="maps"/);
  assert.match(board.board, /class="card/);
  assert.equal(board.items['map-pins'].replyable, true);
  assert.ok(!res.body.includes(KEY) && !res.body.includes(env.csrf));
  assert.equal((await get('/api/board', { Cookie: '' })).status, 401);
});

test('the page is compressed when the browser accepts it, with its own protections kept', async () => {
  const plain = await get('/');
  const packed = await get('/', { 'Accept-Encoding': 'gzip, br' });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(packed.headers['content-encoding'], 'gzip');
  assert.equal(packed.headers.vary, 'Accept-Encoding');
  assert.equal(packed.headers['content-type'], 'text/html; charset=utf-8');
  assert.match(packed.headers['content-security-policy'], /script-src 'nonce-/);
  assert.ok(Number(packed.headers['content-length']) < plain.body.length / 2);
});

test('GET /api/board sends almost nothing when nothing changed, and is compressed otherwise', async () => {
  const { versions } = (await get('/api/board')).json();
  const { times, ...again } = (await get(`/api/board?${new URLSearchParams(versions)}`)).json();
  assert.deepEqual(again, { ok: true, versions });
  assert.deepEqual(Object.keys(times), ['map-pins']);
  const partly = (await get(`/api/board?${new URLSearchParams({ ...versions, sidebar: 'old' })}`)).json();
  assert.deepEqual(['sidebar' in partly, 'board' in partly, 'items' in partly], [true, false, false]);
  const packed = await get('/api/board', { 'Accept-Encoding': 'gzip' });
  assert.equal(packed.headers['content-encoding'], 'gzip');
  assert.equal(packed.headers['cache-control'], 'no-store');
});

test('one click opens the agent in the terminal: its live tab, or a resumed session when the tab is closed', () => {
  const script = env.page.match(/const terminalLinkHtml = [^]*?\n\};/)[0];
  const terminalLinkHtml = new Function('esc', `${script} return terminalLinkHtml;`)((s) => String(s).replace(/"/g, '&quot;'));
  const live = { win: '7', session: 'my work', resume: { href: 'tmuxjump://resume/x' } };
  assert.equal(terminalLinkHtml(live, 'mini2'), '<a class="mini2 desktop-only" href="tmuxjump://my%20work/7">Open in terminal</a>');
  assert.equal(terminalLinkHtml({ ...live, win: '-' }, 'btn'), '<a class="btn desktop-only" href="tmuxjump://resume/x">Resume in terminal</a>');
  assert.equal(terminalLinkHtml({ ...live, win: '-', resume: {} }, 'btn'), '');
  assert.match(env.page, /terminalLinkHtml\(a, 'mini2'\)/);
});
