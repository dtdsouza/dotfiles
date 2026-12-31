// Browser code of the sidebar: its width, folding and search.
// SIDE and openWaiting are defined right before it.
const sideEl = document.querySelector('.side');
const listEl = document.querySelector('[data-live-list]');
const stored = (key, fallback) => { try { const v = JSON.parse(localStorage.getItem(key)); return v === null ? fallback : v; } catch (_) { return fallback; } };
const store = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {} };

// Sidebar: width, folding and search.
const grip = document.querySelector('.grip');
function setSide(width, save) {
  const px = Math.round(Math.min(SIDE.max, Math.max(SIDE.min, width)));
  document.documentElement.style.setProperty('--side', px + 'px');
  grip.setAttribute('aria-valuenow', String(px));
  if (save) store('agents.sideWidth', px);
}
const sideWidth = () => sideEl.getBoundingClientRect().width;
setSide(Number(stored('agents.sideWidth', SIDE.initial)) || SIDE.initial, false);
grip.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  grip.setPointerCapture(e.pointerId);
  document.body.classList.add('resizing');
  const from = e.clientX - sideWidth();
  const move = (m) => setSide(m.clientX - from, false);
  const stop = () => { grip.removeEventListener('pointermove', move); document.body.classList.remove('resizing'); setSide(sideWidth(), true); };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('lostpointercapture', stop, { once: true });
});
grip.addEventListener('dblclick', () => setSide(SIDE.initial, true));
grip.addEventListener('keydown', (e) => {
  const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
  if (step) { e.preventDefault(); setSide(sideWidth() + step, true); }
});

const searchEl = document.querySelector('[data-side-search]');
let activeKey = '';
let folds = stored('agents.groupFolds', {});
// A search opens every fold to show its matches; clearing it puts the user's own folds back.
function applyList() {
  const q = searchEl.value.trim().toLowerCase();
  let shown = 0;
  listEl.querySelectorAll('.arow').forEach((r) => { r.hidden = !!q && !r.dataset.text.includes(q); if (!r.hidden) shown += 1; r.classList.toggle('on', r.dataset.key === activeKey); });
  [...listEl.querySelectorAll('details[data-group]')].reverse().forEach((d) => {
    if (d.dataset.initial === undefined) d.dataset.initial = d.open ? '1' : '';
    d.hidden = !!q && !d.querySelector('.arow:not([hidden])');
    d.open = q ? true : Object.hasOwn(folds, d.dataset.group) ? folds[d.dataset.group] : d.dataset.initial === '1';
  });
  listEl.querySelectorAll('.ssec').forEach((s) => { s.hidden = !!q; });
  listEl.querySelector('[data-nothing]').hidden = shown > 0;
}
searchEl.addEventListener('input', applyList);
listEl.addEventListener('click', (e) => {
  const summary = e.target.closest('summary');
  if (summary && !searchEl.value.trim()) { const d = summary.parentElement; folds = { ...folds, [d.dataset.group]: !d.open }; store('agents.groupFolds', folds); }
  const open = e.target.closest('[data-open]');
  if (open) openWaiting(open.dataset.open);
});
