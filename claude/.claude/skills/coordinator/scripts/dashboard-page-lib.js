// Browser code shared by the page's scripts, inlined before all of them; the file:// copy uses only the ages.

function agoText(epochSeconds) {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - epochSeconds);
  if (s < 60) return 'now';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  return s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd';
}
function ageText(task, long) {
  const live = task.win !== '-';
  if (!live && !task.archived) return long ? 'tab closed' : '';
  const age = agoText(task.updated);
  if (!long) return age;
  return live ? 'active ' + (age === 'now' ? 'now' : age + ' ago') : 'done ' + (age === 'now' ? 'just now' : age + ' ago');
}
// Written here and not on the server, so time passing never makes a list count as changed.
function paintAges() {
  const write = (el, text) => { if (el.textContent !== text) el.textContent = text; };
  document.querySelectorAll('[data-ago]').forEach((el) => { const task = ITEMS[el.dataset.ago]; if (task) write(el, ageText(task, 'long' in el.dataset)); });
  document.querySelectorAll('[data-reviewed]').forEach((el) => { const at = Number(el.dataset.reviewed); if (at) write(el, 'reviewed ' + (agoText(at) === 'now' ? 'just now' : agoText(at) + ' ago')); });
}

// A hidden tab asks for nothing; it catches up once when it is shown again. Returns how to stop.
function pollWhileVisible(read, everyMs) {
  const readIfShown = () => { if (!document.hidden) read(); };
  const timer = setInterval(readIfShown, everyMs);
  document.addEventListener('visibilitychange', readIfShown);
  return () => { clearInterval(timer); document.removeEventListener('visibilitychange', readIfShown); };
}

// The server's answer, or an error to show. err.reload: only a new page can go on, because the key
// or the token of this one is not accepted any more. err.offline: there was no answer at all.
// Every answer also tells noteConnection (the banner) whether the page still has its server.
async function jsonAnswer(request) {
  const note = globalThis.noteConnection || (() => {});
  const lost = (message, mark) => { note(false); return Object.assign(new Error(message), mark); };
  const res = await request.catch(() => { throw lost('The dashboard does not answer.', { offline: true }); });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 || (res.status === 403 && data.reload)) throw lost('The dashboard server restarted: reload the page.', { reload: true });
  note(true);
  if (res.ok && data.ok) return data;
  throw new Error(data.error || 'Request failed (HTTP ' + res.status + ').');
}
const getJson = (path) => jsonAnswer(fetch(path, { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Dashboard-Token': CSRF } }));

// Has the message just sent shown up? The server may respace it or hide part of it, so any message
// newer than the last one known at that time counts too. Its clock may run a little behind this one.
const CLOCK_SLACK_MS = 60000;
function pendingLanded(entries, { text, sentAt, newestAt }) {
  const words = (t) => t.replace(/\s+/g, ' ').trim();
  return entries.some((e) => e.kind === 'me' && (e.at > newestAt || (e.at >= sentAt - CLOCK_SLACK_MS && words(e.text) === words(text))));
}

// A search opens every fold to show its matches; clearing it puts the user's own folds back.
const foldIsOpen = (query, saved, initial) => (query ? true : saved === undefined ? initial : saved);
