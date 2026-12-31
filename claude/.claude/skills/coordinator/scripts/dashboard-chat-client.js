// Browser code, inlined into the served page after the other scripts: it uses their ITEMS, PROFILES,
// CSRF, esc, toast, drawer, peekUrl, coordinatorPeekId and viewOfHash. renderMarkdown, CHAT and the
// sidebar script come right before it.
const chatView = document.querySelector('.chatview');
const phoneWidth = matchMedia('(max-width: 640px)');

// Conversation.
const NO_CHAT = { key: '', version: '', mode: 'chat', data: null, pending: '', timer: 0 };
const SEEN_CHATS = 12;
// The last conversations read, so opening one again shows it at once.
let seenChats = [];
let chat = { key: '', version: '', mode: 'chat', data: null, pending: '', timer: 0 };
const isCoordinator = (key) => key.startsWith(':coordinator:');
const profileOfKey = (key) => key.slice(':coordinator:'.length);
const routeOf = (key) => (isCoordinator(key) ? '#coordinator/' + profileOfKey(key) : '#chat/' + encodeURIComponent(key));
const itemOf = (key) => (Object.hasOwn(ITEMS, key) ? ITEMS[key] : null);
const known = (key) => (isCoordinator(key) ? PROFILES.some((p) => p.name === profileOfKey(key)) : !!itemOf(key));
const chatName = (key) => (isCoordinator(key) ? PROFILES.find((p) => p.name === profileOfKey(key)).label + ' coordinator' : itemOf(key).tab.replace(/-(review|blocked|done)$/, ''));
const canReply = (key) => isCoordinator(key) || !!itemOf(key).replyable;
const replyKey = (key) => (isCoordinator(key) ? coordinatorPeekId(profileOfKey(key)) : key);

const duration = (s) => (s < 60 ? s + 's' : s < 3600 ? Math.floor(s / 60) + 'm' + (s % 60 ? ' ' + (s % 60) + 's' : '') : Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm');
const REPORT_LABEL = { done: 'done', blocked: 'blocked', question: 'question', progress: 'update' };
function reportHtml(e) {
  const prefix = isCoordinator(chat.key) && profileOfKey(chat.key) !== CHAT.primary ? profileOfKey(chat.key) + '/' : '';
  const target = itemOf(prefix + e.from);
  const tag = target ? 'a' : 'div';
  return '<' + tag + ' class="upd u-' + esc(e.status) + '"' + (target ? ' href="' + esc(routeOf(prefix + e.from)) + '"' : '') + '><span class="uh"><b>' + esc(e.from) + '</b> ' + (REPORT_LABEL[e.status] || '') + '</span><span class="ub">' + esc(e.text) + '</span></' + tag + '>';
}
const askHtml = (e) => '<div class="ask' + (e.answered ? ' answered' : '') + '"><b>' + (e.answered ? 'Question, answered' : 'Needs your answer') + '</b>' + e.questions.map((q) => '<p>' + esc(q.question) + '</p><ul>' + q.options.map((o) => '<li>' + esc(o) + '</li>').join('') + '</ul>').join('') + (e.answered ? '' : '<small>Choose an option in the terminal.</small>') + '</div>';
const ENTRY = {
  me: (e) => '<div class="me">' + esc(e.text) + '</div>',
  task: () => '<div class="me task"><b>Task</b> ' + esc((itemOf(chat.key) || {}).goal || 'Work on the brief.') + '</div>',
  agent: (e) => '<div class="ai">' + renderMarkdown(e.text) + '</div>',
  work: (e) => '<details class="work" data-at="' + e.at + '"><summary>Worked for ' + duration(e.seconds) + ' · ' + e.steps.length + (e.steps.length === 1 ? ' step' : ' steps') + '</summary><ol>' + e.steps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol></details>',
  report: reportHtml,
  ask: askHtml,
};

const attr = (name, value) => ' ' + name + '="' + esc(value) + '"';
function headHtml(key) {
  const a = isCoordinator(key) ? null : itemOf(key);
  const facts = a ? [[a.groupLabel, a.subgroupLabel].filter(Boolean).join(' › '), a.model, a.ctx ? 100 - a.ctx + '% of memory used' : ''].filter(Boolean).map((f) => '<span>' + esc(f) + '</span>').join('') + (a.tickets || []).map((k) => '<a href="' + esc(JIRA_BROWSE + k) + '" target="_blank" rel="noopener noreferrer">' + esc(k) + '</a>').join('') : '<span>Routes your work to the agents</span>';
  const row = [...listEl.querySelectorAll('.arow')].find((r) => r.dataset.key === key);
  const terminal = canReply(key);
  return '<a class="ib backb" href="#" aria-label="Back to the list">‹</a>' + (row ? '<span class="aspr">' + row.querySelector('.aspr').innerHTML + '</span>' : '')
    + '<div class="ct"><h2>' + esc(chatName(key)) + '</h2><div class="facts">' + facts + '</div></div>'
    + (a ? '<span class="pill st-' + a.status + '">' + LABEL[a.status] + '</span>' : '')
    + (terminal ? '<div class="seg cseg"><button type="button" data-mode="chat"' + (chat.mode === 'chat' ? ' class="on"' : '') + '>Chat</button><button type="button" data-mode="terminal"' + (chat.mode === 'terminal' ? ' class="on"' : '') + '>Terminal</button></div>' : '')
    + (a && a.closable ? '<button class="mini2" type="button"' + attr('data-close', key) + '>Close tab</button>' : '')
    + (a ? terminalLinkHtml(a, 'mini2') + '<button class="mini2" type="button" data-details>Details</button>' : '<button class="mini2 desktop-only" type="button" data-act="focus" data-profile="' + esc(profileOfKey(key)) + '">Go to tab</button>');
}
function paintHead() {
  const html = headHtml(chat.key);
  const head = chatView.querySelector('.chead');
  if (head && head.dataset.html !== html && !head.querySelector('.armed')) { head.innerHTML = html; head.dataset.html = html; }
}
const nearBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 80;
function paintBody(html, stick) {
  const body = chatView.querySelector('.cbody');
  const bottom = stick || nearBottom(body);
  const open = new Set([...body.querySelectorAll('.work[open]')].map((d) => d.dataset.at));
  body.innerHTML = html;
  body.querySelectorAll('.work').forEach((d) => { d.open = open.has(d.dataset.at); });
  if (bottom) body.scrollTop = body.scrollHeight;
}
function chatHtml(d) {
  const last = [...d.entries].reverse().find((e) => e.kind === 'work');
  return '<div class="msgs">' + (d.truncated ? '<p class="note">Older messages are in the terminal.</p>' : '') + d.entries.map((e) => ENTRY[e.kind](e)).join('')
    + (d.reason ? '<p class="note">' + esc(d.reason) + '</p>' : '')
    + (chat.pending ? '<div class="me pending">' + esc(chat.pending) + '</div>' : '')
    + (d.dialog ? '<div class="ask"><b>Waiting in the terminal</b><p>A menu or permission question is open. Answer it in the terminal.</p></div>' : '')
    + (d.busy ? '<div class="livenow"><i></i>Working' + (last ? ': ' + esc(last.steps[last.steps.length - 1]) : '') + '</div>' : '') + '</div>';
}
async function readChat(path) {
  const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Dashboard-Token': CSRF } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error((res.status === 403 && data.reload) || res.status === 401 ? 'The dashboard server restarted: reload the page.' : data.error || 'Loading failed (HTTP ' + res.status + ').');
  return data;
}
async function refreshChat(first) {
  const { key, mode } = chat;
  if (!key) return;
  const current = () => chat.key === key && chat.mode === mode;
  try {
    if (mode === 'terminal') {
      const peek = await readChat(peekUrl(replyKey(key)));
      if (current()) paintBody('<pre class="term">' + esc(peek.lines.join('\n') || '(the terminal is empty)') + '</pre>', first);
      return;
    }
    const target = isCoordinator(key) ? 'coordinator=' + encodeURIComponent(profileOfKey(key)) : 'id=' + encodeURIComponent(key);
    const next = await readChat('/api/chat?' + target + (chat.version ? '&since=' + encodeURIComponent(chat.version) : ''));
    if (!current()) return;
    const data = next.unchanged ? { ...chat.data, busy: next.busy, dialog: next.dialog } : next;
    const landed = !next.unchanged && next.entries.some((e) => e.kind === 'me' && e.text === chat.pending && e.at >= chat.sentAt);
    const before = chat.painted;
    chat = { ...chat, data, version: data.version, pending: landed ? '' : chat.pending };
    const html = chatHtml(data);
    if (html !== before) paintBody(html, first);
    chat = { ...chat, painted: html };
    seenChats = [{ key, data }, ...seenChats.filter((s) => s.key !== key)].slice(0, SEEN_CHATS);
  } catch (err) {
    if (current()) { const box = chatView.querySelector('.cerr'); box.textContent = err.message; box.hidden = false; }
    return;
  }
  if (current()) chatView.querySelector('.cerr').hidden = true;
}
const pollChat = () => setInterval(() => { if (!document.hidden) refreshChat(false); }, CHAT.pollMs);
function showChat(key, mode) {
  clearInterval(chat.timer);
  chat = { key, mode: mode || 'chat', version: '', data: null, pending: '', painted: '', timer: pollChat() };
  chatView.innerHTML = '<header class="chead"></header><div class="cbody"><p class="note">Loading…</p></div><p class="cerr" role="status" hidden></p>'
    + (canReply(key) ? '<form class="reply comp" data-reply="' + esc(replyKey(key)) + '" autocomplete="off"><input name="text" maxlength="2000" placeholder="Message ' + esc(chatName(key)) + '" aria-label="Message ' + esc(chatName(key)) + '" enterkeyhint="send"><button class="btn" type="submit">Send</button></form>' : '<p class="note cend">This agent is closed. Open Details to resume it.</p>');
  activeKey = key;
  paintHead();
  applyList();
  const seen = chat.mode === 'chat' && seenChats.find((s) => s.key === key);
  if (seen) {
    const html = chatHtml(seen.data);
    chat = { ...chat, data: seen.data, version: seen.data.version, painted: html };
    paintBody(html, true);
  }
  refreshChat(true);
}
function leaveChat() { clearInterval(chat.timer); chat = NO_CHAT; activeKey = ''; applyList(); }
function showGone() { leaveChat(); chatView.innerHTML = '<p class="note">This agent is not in the list any more.</p>'; }
// Another screen is open: the conversation, its scroll position and a half-written message stay.
function parkChat() { clearInterval(chat.timer); chat = { ...chat, timer: 0 }; activeKey = ''; applyList(); }
function resumeChat() {
  chat = { ...chat, timer: pollChat() };
  activeKey = chat.key;
  paintHead();
  applyList();
  refreshChat(false);
}

// Called by the shell's router on every hash change.
window.renderChatRoute = (route) => {
  const last = stored('agents.lastChat', '');
  const wanted = route.view === 'chat' ? route.key : route.view === 'home' && !phoneWidth.matches ? (last && known(last) ? last : ':coordinator:' + PROFILES[0].name) : '';
  if (!wanted) return parkChat();
  if (!known(wanted)) return showGone();
  if (route.view === 'chat') store('agents.lastChat', wanted);
  if (chat.key !== wanted) showChat(wanted);
  else if (!chat.timer) resumeChat();
};
window.openChat = (key, mode) => {
  if (!known(key)) return;
  if (chat.key === key && mode) showChat(key, mode);
  const hash = routeOf(key);
  if (location.hash !== hash) location.hash = hash;
  if (mode && chat.mode !== mode) setTimeout(() => showChat(key, mode));
};
window.openCoordinatorChat = (profile) => window.openChat(':coordinator:' + (profile || PROFILES[0].name));
window.dashboardRouteHash = () => { const { view } = document.body.dataset; return view === 'board' || view === 'files' ? '#' + view : chat.timer ? routeOf(chat.key) : ''; };
// The chat already shows the live pane and a reply box, so Details leaves them out.
window.dashboardDrawer = () => '';
window.dashboardDrawerOpened = () => {};

chatView.addEventListener('click', (e) => {
  const mode = e.target.closest('[data-mode]');
  if (mode && mode.dataset.mode !== chat.mode) return showChat(chat.key, mode.dataset.mode);
  if (e.target.closest('[data-details]')) openDrawer(chat.key);
});
chatView.addEventListener('submit', (e) => {
  const text = e.target.querySelector('input').value.trim();
  if (!text) return;
  const { key } = chat;
  const watch = setInterval(() => {
    const button = chatView.querySelector('.comp button');
    if (button && button.disabled) return;
    clearInterval(watch);
    const input = chatView.querySelector('.comp input');
    // The shared submit handler empties the box only when the message was sent.
    if (chat.key !== key || !input || input.value) return;
    if (chat.mode === 'chat') { chat = { ...chat, pending: text, sentAt: Date.now() - 60000 }; if (chat.data) paintBody(chatHtml(chat.data), true); }
    refreshChat(true);
  }, 150);
}, true);
document.addEventListener('visibilitychange', () => { if (!document.hidden && chat.timer) refreshChat(false); });

document.querySelector('#refresh').addEventListener('click', (e) => { e.preventDefault(); window.dashboardRefresh(); });

// Fresh lists without reloading the page, so a reader keeps their place.
let versions = VERSIONS;
// A board that came while the user was busy with the old one; it is shown at the next quiet moment.
let waitingBoard = null;
function showWaitingBoard() {
  if (waitingBoard === null || window.dashboardBusy()) return;
  document.querySelector('.boardbody').innerHTML = waitingBoard;
  waitingBoard = null;
  applyFilter();
  applyCollapsed(readCollapsed());
  buildPhoneFeed();
}
function takeItems(next) {
  if (next.items) {
    const kept = new Set(next.keys);
    Object.keys(ITEMS).forEach((key) => { if (!kept.has(key)) delete ITEMS[key]; });
    Object.assign(ITEMS, next.items);
  }
  Object.entries(next.times).forEach(([key, updated]) => { if (ITEMS[key]) ITEMS[key] = { ...ITEMS[key], updated }; });
}
function takeBoard(next) {
  takeItems(next);
  if (next.sidebar !== undefined) listEl.innerHTML = next.sidebar;
  if (next.board !== undefined) waitingBoard = next.board;
  versions = next.versions || versions;
  applyList();
  if (chat.key && !known(chat.key)) showGone();
  else if (chat.key) paintHead();
  showWaitingBoard();
  paintAges();
}
window.dashboardRefresh = async () => {
  if (document.hidden) return;
  try {
    const next = await readChat('/api/board?' + Object.entries(versions).map(([part, version]) => part + '=' + encodeURIComponent(version)).join('&'));
    document.querySelector('[data-snapshot]').textContent = new Date().toLocaleTimeString('en-GB', { hour12: false });
    takeBoard(next);
  } catch (err) { if (/reload/.test(err.message)) toast(err.message, false); }
};
