'use strict';

// The served page's sidebar: coordinators, what waits for a decision, and every agent folded by
// group. The list is re-sent by /api/board; folding, search and width live in the browser.
const fs = require('fs');
const path = require('path');
const { spriteHtml, spriteKind } = require('./dashboard-sprites.cjs');
const { byRecency, groupTasks, subgroupsOf } = require('./groups.cjs');
const { reviewCardId } = require('./dashboard-reviews.cjs');
const { draftCardId } = require('./loops-drafts.cjs');
const { themeButtonHtml } = require('./dashboard-theme.cjs');
const { silentButtonHtml, silentCss } = require('./dashboard-silent-ui.cjs');
const { esc } = require('./dashboard-html.cjs');

const SIDE_MIN = 220;
const SIDE_MAX = 560;
const SIDE_DEFAULT = 292;
const SINGLES = { id: 'singles', label: 'Single tickets' };
const STATUS_LABEL = { working: 'working', review: 'needs you', blocked: 'blocked', done: 'done' };
const RANK = { review: 0, blocked: 1, working: 2, done: 3 };

const nameOf = (a) => String(a.tab || a.id).replace(/-(review|blocked|done)$/, '');
const badge = (n) => (n ? `<b class="nb">${n}</b>` : '');
const mark = (g) => `<i class="gm"${Number.isInteger(g.color) ? ` style="--h:${g.color}"` : ''}></i>`;

const agentRow = (a) => {
  const search = [a.id, a.tab, a.goal, a.summary, a.groupLabel, a.subgroupLabel, ...(a.tickets || [])].join(' ').toLowerCase().slice(0, 600);
  return `<a class="arow s-${a.status}-row" href="#chat/${esc(encodeURIComponent(a.key))}" data-key="${esc(a.key)}" data-text="${esc(search)}" title="${esc(a.goal || a.id)}"><span class="aspr">${spriteHtml(spriteKind({ status: a.status, live: a.win !== '-' }), a.id)}</span><span class="at"><span class="an">${esc(nameOf(a))}</span><span class="ag">${esc(a.goal || '')}</span></span><span class="dot s-${a.status}" title="${STATUS_LABEL[a.status]}"></span><small data-ago="${esc(a.key)}"></small></a>`;
};

const coordinatorRow = (p) =>
  `<a class="arow" href="#coordinator/${esc(p.name)}" data-key=":coordinator:${esc(p.name)}" data-text="${esc(`${p.label} coordinator`.toLowerCase())}"><span class="aspr">${spriteHtml('coordinator', `coordinator-${p.name}`)}</span><span class="at"><span class="an">${esc(p.label)} coordinator</span></span></a>`;

const waitingRow = (id, title, note) =>
  `<button class="arow" type="button" data-open="${esc(id)}" data-text="${esc(`${title} ${note}`.toLowerCase())}"><span class="aspr">${spriteHtml('review', id)}</span><span class="at"><span class="an">${esc(title)}</span><span class="ag">${esc(note)}</span></span><span class="dot s-review" title="needs you"></span></button>`;

const byUrgency = (a, b) => RANK[a.status] - RANK[b.status] || byRecency(a, b);

const doneFold = (id, done) => (done.length ? `<details class="olds" data-group="${esc(id)}:done"><summary>${done.length} done</summary>${done.map(agentRow).join('')}</details>` : '');
const isOpenTask = (a) => a.status !== 'done';

const subgroupHtml = (groupId, { id, label, items }) => {
  const open = items.filter(isOpenTask);
  const waiting = open.filter((a) => a.status !== 'working').length;
  return `<details class="sub" data-group="${esc(`${groupId}/${id}`)}" open><summary title="${esc(label)}"><span>${esc(label)}</span>${badge(waiting)}<small>${open.length}</small></summary>${open.map(agentRow).join('')}${doneFold(`${groupId}/${id}`, items.filter((a) => !isOpenTask(a)))}</details>`;
};

const groupHtml = (g, items) => {
  const mine = items.filter((a) => a.groupId === g.id).sort(byUrgency);
  const open = mine.filter(isOpenTask);
  const { loose, subs } = subgroupsOf(mine);
  // A subgroup with nobody working on it any more joins the group's own done list.
  const active = subs.filter((s) => s.items.some(isOpenTask));
  const shown = new Set(active.flatMap((s) => s.items));
  const older = doneFold(g.id, mine.filter((a) => !isOpenTask(a) && !shown.has(a)));
  return `<details class="grp" data-group="${esc(g.id)}"${open.length ? ' open' : ''}><summary>${mark(g)}<span>${esc(g.label)}</span>${badge(g.counts.review + g.counts.blocked)}<small>${open.length || ''}</small></summary>${active.map((s) => subgroupHtml(g.id, s)).join('')}${loose.filter(isOpenTask).map(agentRow).join('')}${older}</details>`;
};

// A ticket with one task is not worth a heading of its own, so those share one.
const foldSingles = (items) => {
  const size = (id) => items.filter((a) => a.groupId === id).length;
  return items.map((a) => (a.groupSource === 'ticket' && size(a.groupId) === 1 ? { ...a, groupId: SINGLES.id, groupLabel: SINGLES.label } : a));
};

const sidebarListHtml = ({ items, profiles, reviews = [], drafts = [], warnings = [] }) => {
  const folded = foldSingles(items);
  const groups = groupTasks(folded);
  const isOpen = (g) => g.counts.review + g.counts.blocked + g.counts.working > 0;
  const finished = groups.filter((g) => !isOpen(g));
  const waiting = [
    ...reviews.map((r) => waitingRow(reviewCardId(r), r.ref, r.title || 'MR review')),
    ...drafts.map(({ loop, draft }) => waitingRow(draftCardId(loop, draft), draft.title || 'Draft', 'Draft reply to approve')),
  ];
  return (warnings.length ? `<p class="swarn" role="note">${esc(warnings.join(' · '))}</p>` : '')
    + `<div class="ssec">Coordinators</div>${profiles.map(coordinatorRow).join('')}`
    + (waiting.length ? `<div class="ssec">Waiting for your decision ${badge(waiting.length)}</div>${waiting.join('')}` : '')
    + `<div class="ssec">Groups</div>${groups.filter(isOpen).map((g) => groupHtml(g, folded)).join('') || '<p class="snone">No agent is running.</p>'}`
    + (finished.length ? `<details class="fin" data-group=":finished"><summary>Finished groups <small>${finished.length}</small></summary>${finished.map((g) => groupHtml(g, folded)).join('')}</details>` : '')
    + '<p class="snone" data-nothing hidden>Nothing found.</p>';
};

const sidebarHtml = ({ list, navHtml, loopsHtml, silent = false }) =>
  `<nav class="side" aria-label="Main"><div class="shead"><b>Agents</b>${silentButtonHtml(silent)}${themeButtonHtml}</div>`
  + '<div class="ssearch"><input type="search" data-side-search placeholder="Search agents, tickets, goals" aria-label="Search agents"></div>'
  + `<div class="snav">${navHtml}</div><div class="sscroll"><div data-live-list>${list}</div>${loopsHtml}</div></nav>`
  + `<div class="grip" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Resize the sidebar" aria-valuemin="${SIDE_MIN}" aria-valuemax="${SIDE_MAX}" aria-valuenow="${SIDE_DEFAULT}" title="Drag to resize, double-click to reset"></div>`;

// openWaiting: the page's own way to open a waiting review or draft.
const CLIENT = fs.readFileSync(path.join(__dirname, 'dashboard-sidebar-client.js'), 'utf8');
const sidebarScript = (openWaiting) => `
const SIDE = ${JSON.stringify({ min: SIDE_MIN, max: SIDE_MAX, initial: SIDE_DEFAULT })};
const openWaiting = ${openWaiting};
${CLIENT}`;

const sidebarCss = `
.shell{height:100vh;height:100dvh;min-height:0;overflow:hidden}.shell>.main{overflow-y:auto;height:100%}
.side{width:var(--side,${SIDE_DEFAULT}px);flex:none;height:100%;display:flex;flex-direction:column;background:var(--surface);padding:12px 8px 0;container-type:inline-size}
.boardarea{container-type:inline-size}.foot{flex-wrap:wrap}
@container (max-width:1040px){.boardarea .board{grid-template-columns:repeat(2,minmax(0,1fr))}}@container (max-width:560px){.boardarea .board{grid-template-columns:minmax(0,1fr)}}
.grip{position:relative;width:9px;margin:0 -4px;flex:none;z-index:3;cursor:col-resize;touch-action:none}.grip::after{content:"";position:absolute;top:0;bottom:0;left:4px;width:1px;background:var(--line)}
.grip:hover::after,.grip:focus-visible::after,.resizing .grip::after{left:3px;width:3px;background:var(--blue-glow)}.grip:focus-visible{outline:0}.resizing{cursor:col-resize;user-select:none}
.shead{display:flex;align-items:center;justify-content:space-between;padding:0 4px 8px 10px}.shead b{font:600 18px var(--display);color:var(--fg)}
.ssearch{padding:0 4px 8px}.ssearch input{width:100%;border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--fg);font:13px var(--body);padding:8px 12px;outline:0}.ssearch input:focus{border-color:var(--blue-glow)}
.snav{display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;margin-bottom:4px}.side .ri{min-height:36px;gap:9px;padding:0 9px;border-radius:10px}.side .ri .ldot{left:24px;top:7px}
.sscroll{flex:1;min-height:0;overflow-y:auto;padding-bottom:20px}
.ssec{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:600;color:var(--muted);padding:14px 10px 5px}.swarn{margin:6px 4px 0;padding:7px 10px;border:1px solid var(--line);border-radius:10px;font-size:12px;color:var(--amber);overflow-wrap:anywhere}.snone{color:var(--muted);font-size:13px;padding:6px 10px}
.arow{display:flex;align-items:center;gap:9px;width:100%;min-height:36px;padding:4px 9px;border:0;border-radius:10px;background:none;color:var(--text);font:13.5px/1.35 var(--body);text-align:left;text-decoration:none;cursor:pointer}
.arow:hover,.grp>summary:hover{background:var(--soft)}.arow.on{background:var(--green-12)}.arow:focus-visible,.side summary:focus-visible{outline:2px solid var(--blue-glow);outline-offset:-2px}
.arow small,.side summary small{color:var(--muted);font-size:12px;flex:none}.at{flex:1;min-width:0}.an,.ag{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.an{color:var(--fg)}.s-done-row .an{color:var(--muted)}.ag{display:none;font-size:12px;color:var(--muted)}
@container (min-width:360px){.arow .ag{display:block}}
.aspr{line-height:0;flex:none;zoom:.5}
.side details>summary{list-style:none;cursor:pointer}.side summary::-webkit-details-marker{display:none}
.grp>summary{display:flex;align-items:center;gap:8px;min-height:34px;padding:4px 9px;border-radius:10px;font-weight:600;color:var(--fg);font-size:13.5px}.grp>summary>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.grp>summary::before,.sub>summary::before,.fin>summary::before{content:"";width:6px;height:6px;border:solid var(--muted);border-width:0 1.6px 1.6px 0;transform:rotate(-45deg);flex:none;margin:0 2px;transition:transform .15s}.grp[open]>summary::before,.sub[open]>summary::before,.fin[open]>summary::before{transform:rotate(45deg)}
.sub{margin-left:14px;border-left:1.5px solid var(--line);padding-left:4px}.sub>summary{display:flex;align-items:center;gap:8px;min-height:32px;padding:4px 9px;border-radius:10px;font-weight:500;color:var(--fg);font-size:13px}.sub>summary:hover{background:var(--soft)}.sub>summary>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lside{display:flex;align-items:center;gap:6px;padding-right:9px}.lside .ri{flex:1;min-width:0;min-height:42px}.lside .rl{flex:1}
.lswitch{position:relative;width:36px;height:21px;flex:none;border:0;border-radius:99px;background:#7d8496;cursor:pointer;transition:background .15s}.lswitch::after{content:"";position:absolute;top:3px;left:3px;width:15px;height:15px;border-radius:50%;background:#fff;transition:transform .15s}.lswitch[aria-checked=true]{background:#5b9a17}.lswitch[aria-checked=true]::after{transform:translateX(15px)}.lswitch:disabled{opacity:.45;cursor:default}.lswitch:focus-visible{outline:2px solid var(--blue-glow);outline-offset:2px}
.gm{width:10px;height:10px;border-radius:3px;flex:none;background:hsl(var(--h,220) 65% 55%)}.gm:not([style]){background:var(--edge)}
.olds>summary{padding:4px 9px 6px 50px;font-size:12px;color:var(--muted)}.fin{margin-top:8px}.fin>summary{display:flex;align-items:center;gap:8px;padding:6px 9px;font-size:12px;font-weight:600;color:var(--muted)}
.nb{min-width:19px;height:19px;padding:0 5px;border-radius:99px;background:#2f5bff;color:#fff;font:600 11px/19px var(--body);text-align:center;flex:none}
@media (max-width:640px){.shell{height:auto;overflow:visible}.shell>.main{overflow:visible;height:auto}.grip{display:none}.side{width:100%;height:auto;min-height:100vh;container-type:inline-size}.sscroll{overflow:visible}.snav{display:none}.arow{min-height:48px}.grp>summary,.sub>summary{min-height:44px}.olds>summary{min-height:36px;padding-top:9px}.ssearch input{font-size:16px;min-height:44px}
body:not([data-view=home]) .side{display:none}body[data-view=home] .main{display:none}}
${silentCss}`;

module.exports = { sidebarHtml, sidebarScript, sidebarListHtml, sidebarCss };
