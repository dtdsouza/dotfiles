// Markup, styles and client script for the action controls; only the served page gets them.
const SERVED_RELOAD_SECONDS = 15;
const CONFIRM_MS = 4000;
const TOAST_MS = 3500;
const APPROVE_POLL_MS = 2000;
// A tick normally lands within seconds of the approve; past this the timer's next tick picks it up.
const APPROVE_WAIT_MS = 3 * 60 * 1000;
const TAP_TARGET_PX = 44;
const BANNER_PX = 44;

const { JIRA_BOARD_URL } = require('./dashboard-jira.cjs');
const { esc } = require('./dashboard-html.cjs');

const jiraBoardLinkHtml = `<a class="btn quiet" href="${JIRA_BOARD_URL}" target="_blank" rel="noopener noreferrer">My Jira board</a>`;


const actionsCss = `.btn.quiet{border-color:var(--line)}.btn.quiet:hover{border-color:var(--edge);box-shadow:none}
.btn[disabled],.mini[disabled]{opacity:.5;cursor:wait}
.mini.kill:hover{color:var(--red);border-color:var(--red-45)}
.mini.armed{color:var(--red);border-color:var(--red);background:var(--stripe)}
.foot .acts{display:flex;gap:6px}
.readonly{font-size:12px;color:var(--muted);text-decoration:none;border-bottom:1px dotted var(--edge)}
.readonly:hover{color:var(--fg)}
.toast{position:fixed;left:50%;bottom:24px;transform:translate(-50%,20px);opacity:0;pointer-events:none;max-width:min(560px,calc(100vw - 32px));border:1.5px solid var(--green-30);border-radius:999px;background:var(--surface);color:var(--fg);padding:9px 18px;font:500 13px var(--body);box-shadow:0 10px 30px rgba(0,0,0,.25);transition:opacity .2s,transform .2s;z-index:10}
.toast.show{opacity:1;transform:translate(-50%,0)}.toast.err{border-color:var(--red)}
.reply{display:flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:999px;padding:3px 3px 3px 12px;background:var(--surface);margin:0 0 12px;cursor:auto}
.reply:focus-within{border-color:var(--green-30)}
.reply input{flex:1;min-width:0;border:0;outline:0;background:transparent;color:var(--fg);font:13px var(--body)}
.reply input::placeholder{color:var(--muted)}
.reply .btn{padding:4px 12px}
.offline{position:fixed;top:0;left:0;right:0;z-index:11;display:flex;align-items:center;justify-content:center;gap:12px;height:${BANNER_PX}px;padding:0 12px;background:var(--amber);color:var(--bg);font:600 13px var(--body)}
.offline .mini{color:inherit;border-color:currentColor;min-height:32px}.offline .mini:hover{color:inherit}
body.lost{--banner:${BANNER_PX}px}body.lost .shell{padding-top:var(--banner)}body.lost .drawer{top:var(--banner)}
.remote .desktop-only{display:none!important}
@media (max-width:640px){.topbar .right{flex-wrap:wrap;gap:10px;width:100%}.topbar .meta{flex:1;min-width:0}}
@media (max-width:640px),(pointer:coarse){.btn,.mini,.chip,.x{min-height:${TAP_TARGET_PX}px;min-width:${TAP_TARGET_PX}px;justify-content:center}
.mini,.chip{display:inline-flex;align-items:center;padding:0 14px;font-size:13px}.x{width:${TAP_TARGET_PX}px;height:${TAP_TARGET_PX}px}
.reply{min-height:${TAP_TARGET_PX + 6}px}.reply input,.custom input{font-size:16px;min-height:${TAP_TARGET_PX}px}.reply .btn{padding:0 16px}
.foot{flex-wrap:wrap}.foot .acts{flex-wrap:wrap}}`;

const replyFormHtml = (id) =>
  `<form class="reply" data-reply="${esc(id)}" autocomplete="off"><input name="text" maxlength="2000" placeholder="Reply to this worker" aria-label="Reply to ${esc(id)}" enterkeyhint="send"><button class="btn" type="submit">Send</button></form>`;

const peekButtonHtml = (id) => `<button class="mini" data-peek="${esc(id)}" type="button">Peek</button>`;

const readOnlyHintHtml = (liveUrl) =>
  `<a class="readonly" href="${esc(liveUrl)}" title="This file is read-only. Actions need agentctl.sh dashboard --serve and its URL.">read-only · open live page</a>`;

const closeButtonHtml = (id) => `<button class="mini kill" data-close="${esc(id)}" type="button">Close tab</button>`;

const closeAllButtonHtml = (count, profile = '') =>
  count > 1 ? `<button class="mini kill" data-close-all${profile ? ` data-profile="${esc(profile)}"` : ''} type="button">Close all ${count}</button>` : '';

const servedNoticesHtml = '<div class="offline" role="status" hidden><span data-offline-text></span><button class="mini" type="button" data-reload>Reload</button></div><div class="toast" role="status" aria-live="polite"></div>';

const actionsClientScript = (csrf) => `
const CSRF = ${JSON.stringify(csrf)};
const toastEl = document.querySelector('.toast');
let toastTimer;
function toast(text, ok) {
  toastEl.textContent = text;
  toastEl.classList.toggle('err', !ok);
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ${TOAST_MS});
}
// The page never reloads on its own: a half-written message would be lost.
let connected = true;
let boardIsOld = false;
let answeredAt = new Date(GENERATED_MS);
let boardAt = answeredAt;
const clock = (at) => at.toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit' });
function paintConnection() {
  const text = !connected ? 'Not connected, last update ' + clock(answeredAt) : boardIsOld ? 'tmux does not answer, last update ' + clock(boardAt) : '';
  if (text) document.querySelector('[data-offline-text]').textContent = text;
  document.querySelector('.offline').hidden = !text;
  document.body.classList.toggle('lost', !!text);
}
function noteConnection(answered) {
  connected = answered;
  if (answered) answeredAt = new Date();
  paintConnection();
}
function noteBoard(isOld) {
  boardIsOld = isOld;
  if (!isOld) boardAt = new Date();
  paintConnection();
}
async function act(path, body) {
  const { message } = await jsonAnswer(fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Dashboard-Token': CSRF }, body: JSON.stringify(body || {}) }));
  return message;
}
const run = (button, path, body, after) => runWork(button, () => act(path, body), after);
async function runWork(button, work, after) {
  button.disabled = true;
  try { toast(await work(), true); if (after) after(); } catch (err) { toast(err.message, false); } finally { button.disabled = false; }
}
const typing = () => [...document.querySelectorAll('.reply input[name=text]')].some((i) => i === document.activeElement || i.value !== '');
window.dashboardBusy = () => typing() || document.querySelectorAll('.fchip').length > 0 || document.body.classList.contains('open') || !!document.querySelector('.armed, .approving');
const profileBody = (el, body) => (el && el.dataset.profile ? { ...body, profile: el.dataset.profile } : body);
function armed(button, label) {
  if (button.classList.contains('armed')) { button.classList.remove('armed'); clearTimeout(button.armTimer); return true; }
  const original = button.textContent;
  button.classList.add('armed');
  button.textContent = label;
  button.armTimer = setTimeout(() => { button.classList.remove('armed'); button.textContent = original; }, ${CONFIRM_MS});
  return false;
}
// Task ids never contain ':', so these cannot collide with a ledger task; ':coordinator' alone is the primary profile's.
const COORDINATOR_PEEK = ':coordinator';
const coordinatorPeekId = (profile) => (profile ? COORDINATOR_PEEK + ':' + profile : COORDINATOR_PEEK);
const peekProfile = (id) => (id.startsWith(COORDINATOR_PEEK + ':') ? id.slice(COORDINATOR_PEEK.length + 1) : '');
const isCoordinatorPeek = (id) => id === COORDINATOR_PEEK || id.startsWith(COORDINATOR_PEEK + ':');
const peekUrl = (id) => (isCoordinatorPeek(id) ? '/api/coordinator/peek' + (peekProfile(id) ? '?profile=' + encodeURIComponent(peekProfile(id)) : '') : '/api/peek?id=' + encodeURIComponent(id));
window.readTaskDetails = (key) => getJson('/api/task?id=' + encodeURIComponent(key));
document.addEventListener('submit', (e) => {
  const form = e.target.closest('form.reply');
  if (!form) return;
  e.preventDefault();
  const input = form.querySelector('input[name=text]');
  const text = input.value.trim();
  const button = form.querySelector('button[type=submit]');
  const files = filesOf(form);
  if (button.disabled) return;
  if (!text && !files.length) return input.focus();
  const toCoordinator = isCoordinatorPeek(form.dataset.reply);
  const profile = peekProfile(form.dataset.reply);
  const body = toCoordinator ? (profile ? { text, profile } : { text }) : { id: form.dataset.reply, text };
  const work = async () => {
    const uploads = files.length ? { files: await uploadAll(form, files, toCoordinator ? 'profile=' + encodeURIComponent(profile) : 'id=' + encodeURIComponent(form.dataset.reply)) } : {};
    return act(toCoordinator ? '/api/message' : '/api/reply', { ...body, ...uploads });
  };
  runWork(button, work, () => {
    setFiles(form, []);
    if (input.value.trim() === text) input.value = '';
    input.blur();
    form.dispatchEvent(new CustomEvent('reply-sent', { bubbles: true, detail: { text, files: files.map((f) => f.name) } }));
  });
});
const reloadSoon = () => setTimeout(reloadIfIdle, 1200);
function showApproving(button, label) {
  const spin = document.createElement('span');
  spin.className = 'spin';
  spin.setAttribute('aria-hidden', 'true');
  button.replaceChildren(spin, document.createTextNode(label));
}
const approveButtons = (ref, sha) => [...document.querySelectorAll('[data-approve]')].filter((b) => b.dataset.approve === ref && b.dataset.sha === sha);
// The card and the open review drawer each carry a button for the same review; both follow one approve.
function markApproving(ref, sha, label) {
  approveButtons(ref, sha).forEach((b) => { b.disabled = true; (b.closest('.rvcard, .rvbar') || b).classList.add('approving'); showApproving(b, label); });
}
function settleApprove(ref, sha, label, enabled) {
  approveButtons(ref, sha).forEach((b) => { b.disabled = !enabled; (b.closest('.rvcard, .rvbar') || b).classList.remove('approving'); b.textContent = label; });
}
function removeReview(ref, sha) {
  const cards = [...document.querySelectorAll('.rvcard')].filter((c) => c.dataset.review === ref && c.dataset.sha === sha);
  if (drawer.classList.contains('review') && cards.some((c) => location.hash === '#' + encodeURIComponent(c.dataset.id))) closeDrawer();
  cards.forEach((card) => {
    const count = card.closest('.col') && card.closest('.col').querySelector('.count');
    card.classList.add('gone');
    setTimeout(() => {
      card.remove();
      if (!count) return;
      const left = Math.max(0, Number(count.dataset.total) - 1);
      count.dataset.total = String(left);
      count.textContent = String(left);
    }, 450);
  });
}
const reviewState = (ref, sha) => getJson('/api/reviews/status?ref=' + encodeURIComponent(ref) + '&head_sha=' + encodeURIComponent(sha));
// The click only records the decision; the poller's tick sends it to GitLab, so the card stays until state.json says it landed.
async function approveOnGitlab(button) {
  const ref = button.dataset.approve;
  const sha = button.dataset.sha;
  markApproving(ref, sha, 'Approving…');
  try {
    await act('/api/reviews/approve', { ref, head_sha: sha });
  } catch (err) {
    settleApprove(ref, sha, 'Approve', true);
    return toast(err.message, false);
  }
  toast('Approving ' + ref + ' on GitLab…', true);
  const deadline = Date.now() + ${APPROVE_WAIT_MS};
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, ${APPROVE_POLL_MS}));
    let data;
    try { data = await reviewState(ref, sha); } catch (err) { if (err.reload) break; continue; }
    if (data.state === 'approved') { toast('Approved ' + ref + ' on GitLab', true); return removeReview(ref, sha); }
    if (data.state === 'merged' || data.state === 'closed') { toast(ref + ' was ' + data.state + ' meanwhile; no approve needed.', true); return removeReview(ref, sha); }
    if (data.state === 'declined') return removeReview(ref, sha);
    if (data.state === 'failed') {
      settleApprove(ref, sha, 'Approve failed', false);
      return toast('GitLab did not take the approve for ' + ref + (data.reason ? ': ' + data.reason : '.'), false);
    }
  }
  settleApprove(ref, sha, 'Approve recorded', false);
  toast('Recorded; the poller approves ' + ref + ' on its next tick.', true);
}
document.addEventListener('click', (e) => {
  if (e.target.closest('.card form.reply')) { e.stopPropagation(); return; }
  const peekButton = e.target.closest('[data-peek]');
  if (peekButton) {
    e.stopPropagation();
    return window.openChat(peekButton.dataset.peek, 'terminal');
  }
  if (e.target.closest('[data-reload]')) return location.reload();
  const focus = e.target.closest('[data-act="focus"]');
  if (focus) return run(focus, '/api/coordinator/focus', profileBody(focus, {}));
  const approve = e.target.closest('[data-approve]');
  if (approve) { e.stopPropagation(); if (armed(approve, 'Confirm approve')) approveOnGitlab(approve); return; }
  const close = e.target.closest('[data-close]');
  if (close) { e.stopPropagation(); if (armed(close, 'Confirm close')) run(close, '/api/tabs/close', { id: close.dataset.close }, reloadSoon); return; }
  const all = e.target.closest('[data-close-all]');
  if (all) { e.stopPropagation(); if (armed(all, 'Confirm close all')) run(all, '/api/tabs/close-done', profileBody(all, {}), reloadSoon); }
}, true);
setInterval(reloadIfIdle, ${SERVED_RELOAD_SECONDS * 1000});
`;

module.exports = {
  SERVED_RELOAD_SECONDS,
  actionsCss,
  jiraBoardLinkHtml,
  readOnlyHintHtml,
  servedNoticesHtml,
  replyFormHtml,
  peekButtonHtml,
  closeButtonHtml,
  closeAllButtonHtml,
  actionsClientScript,
};
