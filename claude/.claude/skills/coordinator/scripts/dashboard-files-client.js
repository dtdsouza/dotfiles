// Browser code for the Files screen, inlined into the served page: it uses the page's CSRF. FILES is
// defined right before it.
const filesView = document.querySelector('.filesview');
const fileList = filesView.querySelector('.flist');
const fileSearch = filesView.querySelector('.fbar input');
const kindChips = [...filesView.querySelectorAll('[data-kind-filter]')];
const profileChips = [...filesView.querySelectorAll('[data-profile-filter]')];
const isProfile = (name) => profileChips.some((c) => c.dataset.profileFilter === name);
// The profile choice is a convenience: storage may be missing or throw, and then it starts on All.
const savedProfile = () => { try { return localStorage.getItem(FILES.profileKey); } catch (_) { return null; } };
const saveProfile = (name) => { try { localStorage.setItem(FILES.profileKey, name); } catch (_) {} };
let kind = 'all';
let profile = isProfile(savedProfile()) ? savedProfile() : 'all';
let loadedAt = 0;
let loading = false;

function filterFiles() {
  const q = fileSearch.value.trim().toLowerCase();
  let shown = 0;
  filesView.querySelectorAll('.frow').forEach((r) => {
    r.hidden = !((kind === 'all' || r.dataset.kind === kind) && (profile === 'all' || r.dataset.profile === profile) && (!q || r.dataset.text.includes(q)));
    if (!r.hidden) shown += 1;
  });
  kindChips.forEach((c) => c.classList.toggle('on', c.dataset.kindFilter === kind));
  profileChips.forEach((c) => c.classList.toggle('on', c.dataset.profileFilter === profile));
  filesView.querySelector('[data-no-files]').hidden = !loadedAt || shown > 0;
}
kindChips.forEach((c) => c.addEventListener('click', () => { kind = c.dataset.kindFilter; filterFiles(); }));
profileChips.forEach((c) => c.addEventListener('click', () => { profile = c.dataset.profileFilter; saveProfile(profile); filterFiles(); }));
fileSearch.addEventListener('input', filterFiles);

// Links expire, so an old list is replaced; the one on screen stays until the new one is here.
async function loadFiles() {
  if (loading || Date.now() - loadedAt < FILES.freshMs) return;
  loading = true;
  const note = filesView.querySelector('[data-files-note]');
  try {
    const res = await fetch('/api/files', { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Dashboard-Token': CSRF } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.reload || res.status === 401 ? 'The dashboard server restarted: reload the page.' : data.error || 'Loading the files failed.');
    fileList.innerHTML = data.rows;
    filesView.querySelector('[data-files-count]').textContent = data.count + ' newest reports, videos and PDFs';
    loadedAt = Date.now();
    note.hidden = true;
    filterFiles();
  } catch (err) {
    note.textContent = err.message;
    note.hidden = false;
  } finally {
    loading = false;
  }
}
const filesOpen = () => !filesView.hidden && !document.hidden;

// Called by the shell's router on every hash change.
window.renderFilesRoute = (route) => {
  if (route.view !== 'files') return;
  if (isProfile(route.profile)) profile = route.profile;
  filterFiles();
  loadFiles();
};
document.addEventListener('visibilitychange', () => { if (filesOpen()) loadFiles(); });
setInterval(() => { if (filesOpen()) loadFiles(); }, FILES.freshMs);
setTimeout(loadFiles, FILES.preloadMs);
filterFiles();
