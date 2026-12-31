// Browser code shared by the served page's scripts, inlined before all of them.

// A hidden tab asks for nothing; it catches up once when it is shown again. Returns how to stop.
function pollWhileVisible(read, everyMs) {
  const readIfShown = () => { if (!document.hidden) read(); };
  const timer = setInterval(readIfShown, everyMs);
  document.addEventListener('visibilitychange', readIfShown);
  return () => { clearInterval(timer); document.removeEventListener('visibilitychange', readIfShown); };
}
