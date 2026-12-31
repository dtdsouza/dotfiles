'use strict';

// The served pages' navigation: the sidebar's links and loops, and a bottom tab bar on the phone. The file:// copy keeps the plain topbar.
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const svg = (paths) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  agents: svg('<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>'),
  files: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
  loops: svg('<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>'),
  mr: svg('<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7"/><path d="M18 15.5V9a3 3 0 0 0-3-3h-4"/><path d="M13 3.5L10.5 6 13 8.5"/>'),
  bug: svg('<rect x="7" y="7" width="10" height="13" rx="5"/><path d="M9 7V5a3 3 0 0 1 6 0v2"/><path d="M3 13h4M17 13h4M4 7l3 2M20 7l-3 2M4 19l3-2M20 19l-3-2"/>'),
  loop: svg('<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
};
ICONS.board = svg('<rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="10" rx="1.5"/><rect x="17" y="4" width="4" height="13" rx="1.5"/>');
const iconOf = (name) => ICONS[name] || ICONS.loop;

const loopSwitchHtml = (l) =>
  `<button class="lswitch" type="button" role="switch" aria-checked="false" aria-label="${esc(l.name)}" data-loop-switch="${esc(l.id)}" disabled></button>`;

const loopLinksHtml = (loops) =>
  loops
    .map((l) => `<div class="lside"><a class="ri" href="#loop/${esc(l.id)}" data-loop-link="${esc(l.id)}" title="${esc(l.name)}">${iconOf(l.icon)}<i class="ldot" data-dot="unknown"></i><span class="rl"><span>${esc(l.name)}</span><small class="rsub" data-loop-sub="${esc(l.id)}"></small></span></a>${loopSwitchHtml(l)}</div>`)
    .join('');

// loopsScript paints the data-loop-* hooks.
const sideNavHtml = ({ files = false }) =>
  `<a class="ri" href="#" data-nav="agents">${ICONS.agents}<span class="rl"><span>Chats</span></span></a><a class="ri" href="#board" data-nav="board">${ICONS.board}<span class="rl"><span>Board</span></span></a>`
  + (files ? `<a class="ri" href="#files" data-nav="files">${ICONS.files}<span class="rl"><span>Files</span></span></a>` : '');
const sideLoopsHtml = (loops) => (loops.length ? `<div class="ssec">Loops</div>${loopLinksHtml(loops)}<div class="rfoot" data-loops-total></div>` : '');

const tabBarHtml = ({ loops = [], files = false }) =>
  `<nav class="tabbar" aria-label="Main"><a href="#" data-nav="agents">${ICONS.agents}<span>Agents</span></a><a href="#board" data-nav="board">${ICONS.board}<span>Board</span></a>`
  + (loops.length ? `<a href="#loops" data-nav="loops">${ICONS.loops}<span>Loops</span><i class="tdot" hidden></i></a>` : '')
  + (files ? `<a href="#files" data-nav="files">${ICONS.files}<span>Files</span></a>` : '')
  + '</nav>';

const shellCss = `
.shell{display:flex;min-height:100vh}.main{flex:1;min-width:0}
.ri{position:relative;display:flex;align-items:center;gap:12px;min-height:40px;padding:0 10px;border-radius:12px;color:var(--text);text-decoration:none;border:1px solid transparent;background:none;font:500 13px var(--body);cursor:pointer;text-align:left;width:100%}
.ri svg{flex:none}.ri:hover{color:var(--fg);background:var(--soft)}.ri.on{color:var(--fg);border-color:var(--green-30);background:var(--green-12)}
.rl{display:flex;flex-direction:column;min-width:0;line-height:1.25}.rl>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rsub{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rfoot{font-size:11px;color:var(--muted);padding:6px 10px}
.ldot{position:absolute;left:28px;top:9px;width:8px;height:8px;border-radius:50%;border:1.5px solid var(--bg);background:var(--muted)}
.ldot[data-dot="running"]{background:var(--green-ink)}.ldot[data-dot="needs"]{background:var(--blue-glow)}.ldot[data-dot="error"]{background:var(--red)}.ldot[data-dot="paused"]{background:var(--amber)}.ldot[data-dot="off"]{background:var(--muted)}
.tabbar{display:none}
@media (max-width:640px){
.tabbar{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:5;border-top:1px solid var(--line);background:var(--surface);padding:4px 8px calc(4px + env(safe-area-inset-bottom))}
.tabbar a{position:relative;flex:1;display:flex;flex-direction:column;align-items:center;gap:2px;min-height:52px;justify-content:center;color:var(--muted);text-decoration:none;font:600 11px var(--body)}
.tabbar a.on{color:var(--green-ink)}.tdot{position:absolute;top:8px;left:calc(50% + 6px);width:8px;height:8px;border-radius:50%;background:var(--blue-glow)}
body.served{padding-bottom:72px}.toast{bottom:84px}body.open .tabbar{display:none}body.open .toast{bottom:96px}}
`;

// Routing is by hash: '' the agent list (on a wide screen with the last chat), #chat/<task key> and
// #coordinator/<profile> a conversation, #board, #files or #files/<profile>, #loops, #loop/<id>. A bare task id is an old link to
// its chat; #review/... and #draft/... open their drawer over the board.
const shellScript = `
const viewOfHash = () => { const h = decodeURIComponent(location.hash.slice(1)); if (h === 'loops') return { view: 'loops' }; if (document.querySelector('.filesview') && (h === 'files' || h.startsWith('files/'))) return { view: 'files', profile: h.slice(6) }; if (h.startsWith('loop/')) return { view: 'loop', id: h.slice(5) }; if (h.startsWith('chat/')) return { view: 'chat', key: h.slice(5) }; if (h.startsWith('coordinator/')) return { view: 'chat', key: ':coordinator:' + h.slice(12) }; if (h === 'board' || h.startsWith('review/') || h.startsWith('draft/')) return { view: 'board' }; return Object.hasOwn(ITEMS, h) ? { view: 'chat', key: h } : { view: 'home' }; };
function markNav(route) {
  const nav = route.view === 'board' || route.view === 'files' ? route.view : route.view.startsWith('loop') ? 'loops' : 'agents';
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === nav));
  document.querySelectorAll('[data-loop-link]').forEach((a) => a.classList.toggle('on', route.view === 'loop' && a.dataset.loopLink === route.id));
}
function applyRoute() {
  const route = viewOfHash();
  const board = document.querySelector('.boardarea');
  const view = document.querySelector('.loopview');
  const chats = route.view === 'home' || route.view === 'chat';
  document.body.dataset.view = route.view;
  board.hidden = route.view !== 'board';
  view.hidden = !route.view.startsWith('loop');
  const files = document.querySelector('.filesview');
  if (files) files.hidden = route.view !== 'files';
  document.querySelector('.chatview').hidden = !chats;
  markNav(route);
  if (window.renderChatRoute) window.renderChatRoute(route);
  if (window.renderLoopRoute) window.renderLoopRoute(route);
  if (window.renderFilesRoute) window.renderFilesRoute(route);
  if (!chats) { window.scrollTo(0, 0); document.querySelector('.main').scrollTop = 0; }
  const hash = decodeURIComponent(location.hash.slice(1));
  if (hash.startsWith('draft/') && window.openDraftDrawer && !document.body.classList.contains('open')) window.openDraftDrawer(hash);
}
// Only a real move to another address gets here; the drawer changes the address without this event.
window.addEventListener('hashchange', () => { closeDrawer({ keepAddress: true }); applyRoute(); });
applyRoute();
`;

module.exports = { ICONS, sideNavHtml, sideLoopsHtml, tabBarHtml, shellCss, shellScript };
