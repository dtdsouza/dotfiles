// Browser code shared by the served page's scripts, inlined before all of them.

// A hidden tab asks for nothing; it catches up once when it is shown again. Returns how to stop.
function pollWhileVisible(read, everyMs) {
  const readIfShown = () => { if (!document.hidden) read(); };
  const timer = setInterval(readIfShown, everyMs);
  document.addEventListener('visibilitychange', readIfShown);
  return () => { clearInterval(timer); document.removeEventListener('visibilitychange', readIfShown); };
}

// The server's answer, or an error to show. err.reload: only a new page can go on, because the key
// or the token of this one is not accepted any more. err.offline: there was no answer at all.
async function jsonAnswer(request) {
  const res = await request.catch(() => { throw Object.assign(new Error('The dashboard does not answer.'), { offline: true }); });
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.ok) return data;
  if (res.status === 401 || (res.status === 403 && data.reload)) throw Object.assign(new Error('The dashboard server restarted: reload the page.'), { reload: true });
  throw new Error(data.error || 'Request failed (HTTP ' + res.status + ').');
}
const getJson = (path) => jsonAnswer(fetch(path, { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Dashboard-Token': CSRF } }));
