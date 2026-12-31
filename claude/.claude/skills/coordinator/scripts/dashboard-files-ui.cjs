// The served dashboard's file features: the Files screen, each task's files in its drawer, and the
// artifact paths in ledger notes turned into viewer links.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readLedger } = require('./dashboard-actions.cjs');
const { findNoteRefs, resolveCandidate, collectMentions, createAttribution } = require('./dashboard-files-index.cjs');
const { viewHref } = require('./dashboard-files-serve.cjs');
const { fileProfileOf, scopePolicy } = require('./dashboard-files-policy.cjs');
const { PRIMARY_PROFILE, taskKey } = require('./profiles.cjs');

const FILES_PAGE_LIMIT = 300;
const DRAWER_FILES_LIMIT = 20;
const FILES_FRESH_MS = 60 * 1000;
const FILES_PRELOAD_MS = 800;
const CLIENT = fs.readFileSync(path.join(__dirname, 'dashboard-files-client.js'), 'utf8');
const KIND_LABELS = { html: 'HTML', video: 'Video', pdf: 'PDF', image: 'Image', svg: 'Image', text: 'Text' };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const ago = (ms) => {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};

const shortDir = (file, home = os.homedir()) => path.dirname(file).replace(home, '~');

const fileRow = (signer, viewable) => ({
  name: path.basename(viewable.real),
  dir: shortDir(viewable.real),
  kind: viewable.kind,
  href: viewHref(signer, viewable),
  age: ago(viewable.mtimeMs),
  mtimeMs: viewable.mtimeMs,
});

const linkHtml = (row, label) => `<a class="flink" href="${esc(row.href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;

// Everything outside a recognized, viewable path stays escaped text; a brace list keeps its text
// and gets one link per file it names.
const linkifyText = (text, { bases, policy, signer }) => {
  let html = '';
  let at = 0;
  for (const ref of findNoteRefs(text)) {
    const files = ref.candidates.map((c) => resolveCandidate(c, bases, policy)).filter(Boolean);
    if (!files.length) continue;
    html += esc(text.slice(at, ref.start));
    html +=
      files.length === 1 && ref.candidates.length === 1
        ? linkHtml(fileRow(signer, files[0]), ref.raw)
        : `${esc(ref.raw)} ${files.map((f) => linkHtml(fileRow(signer, f), path.extname(f.real).slice(1) || path.basename(f.real))).join(' ')}`;
    at = ref.end;
  }
  return html + esc(text.slice(at));
};

// One profile's attribution: its notes resolve only files under its own roots, and a file under
// another profile's roots is never its own, whatever a note or folder name says.
const profileAttribution = (stateDir, metas, policy, profile) => {
  const scoped = scopePolicy(policy, profile);
  const mentions = collectMentions(stateDir, metas, scoped);
  const attribute = createAttribution(metas, mentions.owner);
  return { ...mentions, scoped, attribute: (file) => (fileProfileOf(file.real, policy) === profile ? attribute(file) : '') };
};

// Returns the owning task key; a file belongs to at most one profile, so profiles never compete.
const createProfileAttribution = (profiles, policy) => {
  const byProfile = new Map(
    profiles.map((p) => [p.name, profileAttribution(p.stateDir, readLedger(p.stateDir).filter((m) => m.id), policy, p.name).attribute]),
  );
  return (file) => {
    const profile = fileProfileOf(file.real, policy);
    const id = byProfile.has(profile) ? byProfile.get(profile)(file) : '';
    return id ? taskKey(profile, id) : '';
  };
};

// Adds `files` (newest first) and HTML notes to each served item; the file:// copy never gets them.
// profile names whose notes these are (default: the primary); their links stay inside its roots.
const decorateItems = (items, { stateDir, policy, index, signer, profile = PRIMARY_PROFILE }) => {
  const metas = readLedger(stateDir).filter((m) => m.id);
  const byId = new Map(metas.map((m) => [m.id, m]));
  const { byTask, scoped, attribute } = profileAttribution(stateDir, metas, policy, profile);
  const indexed = new Map();
  index.list().forEach((f) => {
    const id = attribute(f);
    if (id) indexed.set(id, [...(indexed.get(id) || []), f]);
  });
  return items.map((item) => {
    const meta = byId.get(item.id) || {};
    const context = { bases: [meta.workdir, meta.repo], policy: scoped, signer };
    const unique = new Map([...(byTask.get(item.id) || []), ...(indexed.get(item.id) || [])].map((f) => [f.real, f]));
    const files = [...unique.values()].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, DRAWER_FILES_LIMIT).map((f) => fileRow(signer, f));
    return {
      ...item,
      files,
      notes: item.notes.map(([at, text]) => [at, linkifyText(text, context)]),
      notesHtml: true,
      summaryHtml: item.summary ? linkifyText(item.summary, context) : '',
    };
  });
};

const filesCss = `.fbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:16px 40px 0}
.fbar input{flex:1 1 220px;min-width:0;background:var(--surface);border:1px solid var(--line);border-radius:999px;color:var(--fg);padding:8px 14px;font:14px var(--body)}
.fnote{margin:0;padding:24px 40px 0;color:var(--muted)}
.flist{padding:12px 40px 40px;display:grid;gap:10px}
.frow{border:1.5px solid var(--line);border-radius:18px;padding:12px 14px;display:grid;gap:4px;background:linear-gradient(230deg,transparent 60%,var(--card-sheen))}
.frow .top{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.flink{color:var(--green-ink);text-decoration:none;font-weight:600;word-break:break-all}.flink:hover{text-decoration:underline}
.frow .where{font:11px/1.4 var(--mono);color:var(--muted);word-break:break-all}
.frow .age{margin-left:auto;font-size:12px;color:var(--muted)}
.fsep{width:1px;align-self:stretch;background:var(--line);margin:0 4px}
.tasklink{justify-self:start;color:var(--text);text-decoration:none}.tasklink:hover{color:var(--fg)}
.files{display:grid;gap:8px}.files .frow{padding:10px 12px}
.tl .flink,.askbox .flink{font-weight:500}
@media (max-width:640px){.fbar{padding:12px 16px 0}.flist{padding:12px 16px 32px}.flink{display:inline-block;padding:4px 0}}`;

const kindTag = (kind) => `<span class="tag">${esc(KIND_LABELS[kind] || kind)}</span>`;

const PROFILE_STORAGE_KEY = 'agentctl.files.profile';

// The same badge as a lane head: the primary profile gets tone 0, every other one tone 1.
const profileBadge = (profiles, name) => {
  const index = profiles.findIndex((p) => p.name === name);
  return index === -1 ? '' : `<span class="prof p${Math.min(index, 1)}">${esc(profiles[index].label || name)}</span>`;
};

const filesPageRow = (row, taskId, profile, profiles) =>
  `<div class="frow" data-kind="${esc(row.kind)}" data-profile="${esc(profile)}" data-text="${esc(`${row.name} ${row.dir} ${taskId}`.toLowerCase())}"><div class="top">${profileBadge(profiles, profile)}${kindTag(row.kind)}${linkHtml(row, row.name)}<span class="age">${esc(row.age)}</span></div>${
    taskId ? `<a class="tasklink pill" href="#chat/${esc(encodeURIComponent(taskId))}">${esc(taskId)}</a>` : ''
  }<div class="where">${esc(row.dir)}</div></div>`;

const filesScript = `(() => {
const FILES = ${JSON.stringify({ profileKey: PROFILE_STORAGE_KEY, freshMs: FILES_FRESH_MS, preloadMs: FILES_PRELOAD_MS })};
${CLIENT}})();
`;

const chip = (attr, value, label) => `<button class="chip" type="button" data-${attr}-filter="${esc(value)}">${esc(label)}</button>`;

// The screen without its rows: they are read in the background, so the first page stays light.
const filesViewHtml = (profiles) => {
  const kinds = [['all', 'All'], ['html', 'Reports'], ['video', 'Videos'], ['pdf', 'PDFs']].map(([value, label]) => chip('kind', value, label)).join('');
  const owners = profiles.length > 1 ? `${[{ name: 'all', label: 'All' }, ...profiles].map((p) => chip('profile', p.name, p.label || p.name)).join('')}<span class="fsep"></span>` : '';
  return `<section class="filesview" hidden><div class="topbar"><div class="brand"><h1>Files</h1><span class="pill" data-files-count>newest reports, videos and PDFs</span></div></div>
<div class="fbar">${owners}${kinds}<input type="search" placeholder="Filter by name, folder or task" aria-label="Filter files"></div>
<p class="fnote" role="status" data-files-note>Loading\u2026</p><p class="fnote" data-no-files hidden>No files match.</p><div class="flist"></div></section>`;
};

const listFiles = ({ profiles, policy, index, signer }) => {
  const attribute = createProfileAttribution(profiles, policy);
  const files = index.list().slice(0, FILES_PAGE_LIMIT);
  return { count: files.length, rows: files.map((f) => filesPageRow(fileRow(signer, f), attribute(f), fileProfileOf(f.real, policy), profiles)).join('') };
};

module.exports = { filesCss, filesScript, filesViewHtml, listFiles, createProfileAttribution, decorateItems };
