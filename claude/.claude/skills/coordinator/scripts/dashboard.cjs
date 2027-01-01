#!/usr/bin/env node
// Usage: dashboard.cjs <state-dir> [out-file]   (out-file defaults to <state-dir>/status.html)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { faviconLink } = require('./favicon.cjs');
const { KIND_LABELS, esc } = require('./dashboard-html.cjs');
const { captureAll } = require('./pane-captures.cjs');
const { ADOPT_HINT, listPanes, matchTaskTabs, sessionProfilesOf } = require('./task-tabs.cjs');
const ui = require('./dashboard-actions-ui.cjs');
const { filesCss, filesScript, filesViewHtml } = require('./dashboard-files-ui.cjs');
const { SPRITES, spriteKind, spriteHtml, spriteDefsHtml, spriteCss } = require('./dashboard-sprites.cjs');
const { PRIMARY_PROFILE, loadProfiles, taskKey } = require('./profiles.cjs');
const { byRecency, groupTasks, subgroupsOf, readGroups, resolveGroup } = require('./groups.cjs');
const { readReviews, reviewCardHtml, reviewsCss } = require('./dashboard-reviews.cjs');
const { reviewDrawerCss, reviewDrawerScript } = require('./dashboard-review-ui.cjs');
const { JIRA_BROWSE, jiraCss, ticketsOf, ticketTagsHtml } = require('./dashboard-jira.cjs');
const { sidebarHtml, sidebarListHtml, sidebarCss } = require('./dashboard-sidebar-ui.cjs');
const { chatCss, chatScript } = require('./dashboard-chat-ui.cjs');
const { sideNavHtml, sideLoopsHtml, tabBarHtml, shellCss, shellScript } = require('./dashboard-shell-ui.cjs');
const { loopsCss, loopsScript } = require('./dashboard-loops-ui.cjs');
const { draftCardHtml, draftsCss } = require('./loops-drafts.cjs');

const { silentScript } = require('./dashboard-silent-ui.cjs');
const { themed, themeHeadScript, themeButtonHtml, themeButtonCss, themeScript } = require('./dashboard-theme.cjs');

const PAGE_LIB = fs.readFileSync(path.join(__dirname, 'dashboard-page-lib.js'), 'utf8');
const PAGE_RELOAD_SECONDS = 300;
const STALE_ON_FOCUS_SECONDS = 60;
const DEFAULT_PORT = 47317;
const ARCHIVE_WINDOW_DAYS = 30;
const RECENT_SECONDS = 86400;
const SNAPSHOT_LINES = 30;
const SNAPSHOT_LINE_WIDTH = 160;
// Reloads restart CSS animations, so a head script derives the shimmer's phase from the clock to keep it continuous.
const SHIMMER_MS = 2400;
const CTX_HIGH_USED_PERCENT = 30;
const CTX_CRITICAL_USED_PERCENT = 60;
const NOTE_PREVIEW_CHARS = 220;
const AGENTCTL_PATH = path.join(__dirname, 'agentctl.sh');
const MODEL_FAMILIES = ['opus', 'sonnet', 'fable', 'haiku', 'gpt'];
const SUFFIX_STATUS = { review: 'review', blocked: 'blocked', done: 'done' };

const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

// unreadable counts the tasks whose record is there but broken; a folder without one is being created.
const readTaskRecords = (stateDir) => {
  const tasksDir = path.join(stateDir, 'tasks');
  if (!fs.existsSync(tasksDir)) return { tasks: [], unreadable: 0 };
  const ids = fs.readdirSync(tasksDir).filter((id) => fs.existsSync(path.join(tasksDir, id, 'meta.json')));
  const tasks = ids.flatMap((id) => {
    const dir = path.join(tasksDir, id);
    try {
      const meta = JSON.parse(readText(path.join(dir, 'meta.json')));
      if (!meta || typeof meta !== 'object') return [];
      return [{ meta, phase: readText(path.join(dir, 'phase')).trim(), notes: parseNotes(readText(path.join(dir, 'notes.md'))), goal: parseGoal(readText(path.join(dir, 'brief.md'))) }];
    } catch {
      return [];
    }
  });
  return { tasks, unreadable: ids.length - tasks.length };
};
const readTasks = (stateDir) => readTaskRecords(stateDir).tasks;

const readNotes = (stateDir, id) => parseNotes(readText(path.join(stateDir, 'tasks', id, 'notes.md')));

const plainMarkdown = (text) => text.replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ').trim();

const parseGoal = (brief) => {
  const section = brief.match(/^##? Goal\b[^\n]*\n([\s\S]*?)(?=^##? |(?![\s\S]))/m);
  const paragraph = section ? section[1].trim().split(/\n\s*\n/)[0] : '';
  const fallback = (brief.match(/^# (?!Goal\b)(.+)$/m) || [])[1] || '';
  return plainMarkdown((paragraph || fallback).replace(/^\s*[-*] /gm, ''));
};

const parseNotes = (text) =>
  text.split('\n').reduce((notes, line) => {
    const m = line.match(/^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) (.*)$/);
    if (m) return [...notes, [m[1].slice(5), m[2]]];
    if (!line.trim() || !notes.length) return notes;
    const [last, ...rest] = [...notes].reverse();
    return [...rest.reverse(), [last[0], `${last[1]}\n${line}`]];
  }, []);

const snapshotOf = (text) =>
  text
    .split('\n')
    .map((l) => l.replace(/\s+$/, '').slice(0, SNAPSHOT_LINE_WIDTH))
    .filter((l) => l && !/^[─━\s]+$/.test(l))
    .slice(-SNAPSHOT_LINES);

const buildItem = ({ meta, phase, notes, goal }, tab, group, text = '') => {
  const suffix = tab && tab.windowName.match(/-(review|blocked|done)$/);
  const tabClosed = !tab;
  const status = tabClosed ? 'done' : suffix ? SUFFIX_STATUS[suffix[1]] : 'working';
  const snapshot = tab ? snapshotOf(text) : [];
  const ctx = snapshot.map((l) => l.match(/ctx:(\d+)%/)).filter(Boolean).pop();
  const lastNote = notes.length ? notes[notes.length - 1][1] : '';
  const flags = [
    meta.archivedAt && tab ? 'archived in the ledger, tab still open' : '',
    tabClosed && !meta.archivedAt ? 'tab closed but the task is not archived in the ledger' : '',
    tab && tab.legacy ? `tab predates task tags; ${ADOPT_HINT}` : '',
    ['exited', 'setup-failed'].includes(phase) ? `phase: ${phase}` : '',
  ].filter(Boolean);
  return {
    id: meta.id,
    key: meta.id,
    profile: PRIMARY_PROFILE,
    tab: tab ? tab.windowName : meta.name,
    status,
    win: tab ? tab.windowId : '-',
    pane: tab ? tab.id : '-',
    session: tab ? tab.session : meta.session,
    harness: meta.harness || 'claude',
    model: meta.model,
    effort: meta.effort || '-',
    ctx: ctx ? ctx[1] : '',
    ctxMeter: ctx ? ctxMeterHtml(ctx[1]) : '',
    where: (meta.workdir || '').replace(process.env.HOME || '\0', '~'),
    since: (meta.createdAt || '').slice(0, 16).replace('T', ' '),
    phase,
    updated: tab ? tab.activity : Math.floor(Date.parse(meta.archivedAt || meta.createdAt) / 1000) || 0,
    archived: Boolean(meta.archivedAt),
    summary: lastNote,
    goal,
    notes,
    snapshot,
    flags,
    groupId: group.group,
    groupLabel: group.label,
    groupColor: group.color,
    groupSource: group.source,
    subgroupId: group.subgroup || '',
    subgroupLabel: group.subgroupLabel || '',
    epic: group.epic,
  };
};

const isRecent = (iso) => Date.now() - Date.parse(iso) < ARCHIVE_WINDOW_DAYS * 86400 * 1000;

// scope = { profile, sessionProfiles, panes, tasks }: a task only shows a tab its profile's pane owns.
const collectItems = (stateDir, { profile = PRIMARY_PROFILE, profileLabel = '', sessionProfiles = new Map(), panes = listPanes(), tasks = readTasks(stateDir) } = {}) => {
  const { groups, epics, subgroups } = readGroups(stateDir);
  const tabs = matchTaskTabs(tasks.map((t) => t.meta), panes, { profile, sessionProfiles });
  const texts = captureAll([...tabs.values()].map((tab) => tab.id));
  return tasks
    .filter((t) => t.meta.id && (!t.meta.archivedAt || tabs.has(t.meta.id) || isRecent(t.meta.archivedAt)))
    .map((t) => ({ ...buildItem(t, tabs.get(t.meta.id), resolveGroup(t.meta, { groups, epics, subgroups, profile, profileLabel }), texts.get(tabs.get(t.meta.id)?.id)), tickets: ticketsOf(t.meta, profile) }))
    .sort(byRecency);
};

// tasks: Map<profile name, readTasks()> when the caller has read the ledgers already.
const collectProfileItems = (profiles, panes = listPanes(), tasks = new Map()) => {
  const sessionProfiles = sessionProfilesOf(profiles);
  return profiles.flatMap((p) =>
    collectItems(p.stateDir, { profile: p.name, profileLabel: p.label, sessionProfiles, panes, tasks: tasks.get(p.name) }).map((a) => ({ ...a, profile: p.name, key: taskKey(p.name, a.id) })),
  );
};

const LIGHT = `color-scheme:light;--green:#baf764;--bg:#f4f6fb;--surface:#fff;--fg:#0b1020;--text:rgba(11,16,32,.78);--muted:rgba(11,16,32,.62);--line:rgba(11,16,32,.12);--soft:rgba(11,16,32,.04);--edge:rgba(11,16,32,.3);
--green-ink:#3f6b0a;--green-30:rgba(63,107,10,.35);--green-12:rgba(122,190,30,.14);--blue-glow:#2f5bff;--amber:#9a6200;--red:#d93636;--red-45:rgba(217,54,54,.5);--stripe:rgba(217,54,54,.07);
--card-sheen:rgba(11,16,32,.03);--opus:#6a3ed1;--sonnet:#a24c10;--fable:#a7306d;--haiku:#0b7066;--gpt:#0b5f8a;--scrim:rgba(11,16,32,.3);--pre:#1b2235`;
const DARK = `color-scheme:dark;--bg:#000516;--surface:#0c1121;--fg:#fff;--text:rgba(255,255,255,.7);--muted:rgba(255,255,255,.55);--line:rgba(255,255,255,.1);--soft:rgba(255,255,255,.05);--edge:rgba(255,255,255,.25);
--green:#baf764;--green-ink:#baf764;--green-30:rgba(186,247,100,.3);--green-12:rgba(186,247,100,.12);--blue-glow:#4a74ff;--amber:#ffc65c;--red:#ff6b6b;--red-45:rgba(255,107,107,.45);--stripe:rgba(255,107,107,.07);
--card-sheen:rgba(255,255,255,.05);--opus:#c7a6ff;--sonnet:#ffae7d;--fable:#ff9bd6;--haiku:#72d9cd;--gpt:#7fd1ff;--scrim:rgba(0,5,22,.55);--pre:#e6e9f2;`;
const FONTS = '--display:"Clash Display",Arial,sans-serif;--body:Inter,sans-serif;--mono:"JetBrains Mono",ui-monospace,monospace';
const css = `${themed({ light: LIGHT + ';' + FONTS, dark: DARK })}${themeButtonCss}
*{box-sizing:border-box;margin:0}
body{background:var(--bg);color:var(--text);font:400 14px/1.5 var(--body);-webkit-font-smoothing:antialiased;letter-spacing:-.01em}
h1,h2{font-family:var(--display);font-weight:600;color:var(--fg);line-height:1.05}
.pill{display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:3px 10px;font-size:12px;border:1px solid var(--line);color:var(--text);white-space:nowrap}
.btn{display:inline-flex;align-items:center;gap:6px;border:1.5px solid var(--green-30);border-radius:999px;padding:6px 14px;color:var(--fg);font:500 12px var(--body);background:transparent;cursor:pointer;white-space:nowrap}
.btn{text-decoration:none}
.btn.on,.chip.on{border-color:var(--green-ink);background:var(--green-12)}
.topbar .right{display:flex;align-items:center;gap:16px}
.filters{display:flex;gap:6px;flex-wrap:wrap;padding:0 6px 14px}
.chip{border:1px solid var(--line);border-radius:999px;padding:3px 11px;font:500 12px var(--body);color:var(--text);background:transparent;cursor:pointer}
.chip:hover{border-color:var(--edge)}
.custom{display:flex;gap:6px;align-items:center;width:100%;margin-top:4px;font-size:12px}
.custom input{background:var(--surface);border:1px solid var(--line);border-radius:999px;color:var(--fg);padding:3px 10px;font:12px var(--body)}
.empty{font-size:12px;color:var(--muted);padding:6px}
[hidden]{display:none!important}
.btn:hover{border-color:var(--green-ink);box-shadow:0 0 18px var(--green-12)}
.dot{width:8px;height:8px;border-radius:50%;display:inline-block;flex:none}
.s-working{background:var(--green-ink);box-shadow:0 0 10px rgba(186,247,100,.6)}
.s-review{background:var(--blue-glow);box-shadow:0 0 10px rgba(74,116,255,.7)}
.s-blocked{background:var(--red);box-shadow:0 0 10px rgba(255,107,107,.6)}
.s-done{background:var(--muted)}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:22px 40px;border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:12px}.brand h1{font-size:24px}
.meta{font-size:12px;color:var(--muted)}
.board{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:20px;padding:28px 40px}
.col{background:linear-gradient(var(--soft),transparent 40%);border:1px solid var(--line);border-radius:32px;padding:18px;min-height:480px}
.colhead{display:flex;align-items:center;gap:10px;padding:4px 6px 16px}.colhead h2{font-size:20px}
.count{margin-left:auto;font:500 12px var(--body);color:var(--muted)}
.card{position:relative;overflow:hidden;border:1.5px solid var(--line);border-radius:24px;padding:16px;margin-bottom:14px;background:linear-gradient(230deg,transparent 60%,var(--card-sheen));cursor:pointer;transition:border-color .2s,transform .2s}
.card:hover{border-color:var(--edge);transform:translateY(-1px)}
.card.ask{border-color:rgba(74,116,255,.5)}
.card.blocked{border-color:var(--red-45);background:repeating-linear-gradient(135deg,var(--stripe) 0 7px,transparent 7px 16px)}
.card.working::before,.card.working::after{content:"";position:absolute;top:0;left:20px;right:20px;height:2px;border-radius:2px}
.card.working::before{background:var(--soft)}
.card.working::after{background:linear-gradient(90deg,transparent,var(--green-ink),transparent) no-repeat;background-size:35% 100%;animation:shimmer ${SHIMMER_MS}ms linear infinite;animation-delay:var(--shimmer-delay,0s)}
@keyframes shimmer{from{background-position:-60% 0}to{background-position:160% 0}}
.card.done.open{border-color:var(--green-30);background:linear-gradient(90deg,var(--green-12),transparent 55%)}
.card.done.open::before{content:"";position:absolute;left:0;top:18px;bottom:18px;width:3px;border-radius:0 3px 3px 0;background:var(--green-ink)}
.card.done.closed{border-color:var(--green-12);background:none}
.card.done.closed h4,.card.done.closed .goal{color:var(--text)}.card.done.closed .line{color:var(--muted)}
.card.sel{border-color:var(--green-ink);box-shadow:0 0 24px var(--green-12)}
.card h4{font:600 14px var(--body);color:var(--fg);margin-bottom:8px;word-break:break-word}
.card h4 a{color:inherit;text-decoration:none}.card h4 a:hover{text-decoration:underline}
.card h4 .wid{font:400 11px var(--mono);color:var(--muted);margin-left:6px;white-space:nowrap}
.row{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px}
.tag{display:inline-flex;align-items:center;gap:5px;border-radius:6px;padding:1px 7px;font:500 11px/18px var(--body);background:var(--soft);border:1px solid var(--line);color:var(--text);white-space:nowrap}
.tag[class*="m-"]{color:var(--model);border-color:color-mix(in srgb,var(--model) 40%,transparent);background:color-mix(in srgb,var(--model) 10%,transparent)}
.m-opus{--model:var(--opus)}.m-sonnet{--model:var(--sonnet)}.m-fable{--model:var(--fable)}.m-haiku{--model:var(--haiku)}.m-gpt{--model:var(--gpt)}
.tag.live{color:var(--green-ink);border-color:var(--green-30)}
.tag.live::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--green-ink)}
.meter{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--muted);margin:-2px 0 12px}
.meter .bar{flex:1;height:3px;border-radius:3px;background:var(--line);overflow:hidden}
.meter .bar i{display:block;height:100%;border-radius:3px;background:var(--green-ink)}
.kv .meter{margin:0;color:var(--muted)}
.meter.high .bar i{background:var(--amber)}.meter.critical .bar i{background:var(--red)}
.goal{font-size:13px;color:var(--fg);margin-bottom:6px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.line{font-size:12px;color:var(--muted);margin-bottom:12px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.q{font-size:13px;color:var(--fg);background:var(--soft);border-left:2px solid var(--blue-glow);border-radius:8px;padding:8px 10px;margin-bottom:12px;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.card.blocked .q{border-left-color:var(--red);background:var(--surface)}
.warn{font-size:12px;color:var(--amber);margin-bottom:10px}
.foot{display:flex;justify-content:space-between;align-items:center;gap:8px}
.mini{border:1px solid var(--line);border-radius:999px;padding:2px 10px;font:500 11px/18px var(--body);color:var(--muted);background:transparent;cursor:pointer;white-space:nowrap}
.mini:hover{color:var(--fg);border-color:var(--edge)}
.drawer .goal{display:block;margin:4px 0 8px}
.age{font-size:12px;color:var(--muted)}
.scrim{position:fixed;inset:0;background:var(--scrim);opacity:0;pointer-events:none;transition:opacity .25s}
.drawer{position:fixed;top:0;right:0;bottom:0;width:540px;max-width:100vw;border-left:1px solid var(--line);background:linear-gradient(var(--surface),var(--bg) 45%);padding:24px 28px;overflow-y:auto;overflow-x:hidden;transform:translateX(100%);transition:transform .25s ease}
body.open .scrim{opacity:1;pointer-events:auto}body.open .drawer{transform:none}
.dhead{display:flex;align-items:center;justify-content:space-between}
.x{background:none;border:1px solid var(--line);border-radius:999px;color:var(--text);width:30px;height:30px;cursor:pointer;font-size:14px}
.drawer h2{font-size:22px;margin:12px 0 6px;word-break:break-word}
.askbox{font-size:13px;color:var(--fg);background:var(--soft);border-left:2px solid var(--blue-glow);border-radius:8px;padding:10px 12px;margin-top:10px;white-space:pre-wrap;word-break:break-word}
.askbox.blocked{border-left-color:var(--red)}.askbox.flag{border-left-color:var(--amber);color:var(--amber)}
.kv{display:grid;grid-template-columns:110px 1fr;gap:6px 12px;font-size:12px;margin:14px 0 6px}
.kv span:nth-child(odd){color:var(--muted)}.kv span:nth-child(even){color:var(--fg);word-break:break-word}
h5{font:600 12px var(--body);color:var(--muted);text-transform:uppercase;letter-spacing:.08em;margin:20px 0 10px}
.tl{border-left:1px solid var(--line);margin-left:4px}
.tl div{position:relative;padding:0 0 12px 16px;font-size:13px;white-space:pre-wrap;word-break:break-word}
.tl div::before{content:"";position:absolute;left:-4px;top:6px;width:7px;height:7px;border-radius:50%;background:var(--blue-glow)}
.tl b{color:var(--fg);font-weight:500;margin-right:6px}
pre{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:14px;font:12px/1.55 var(--mono);color:var(--pre);white-space:pre-wrap;word-break:break-word;margin:0}
.ghost{color:var(--muted)}
.hint{font-size:11px;color:var(--muted);margin-top:6px}
.cmd{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:16px}
.cmd code{flex:1 1 100%;min-width:0;background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:8px 14px;color:var(--fg);font:12px/1.5 var(--mono);white-space:pre-wrap;word-break:break-all}
@media (max-width:1100px){.board{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:640px){.topbar{padding:16px}.board{grid-template-columns:minmax(0,1fr);padding:16px;gap:16px}.col{min-height:0;border-radius:24px;padding:14px}.drawer{padding:20px 16px}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}.card.working::after{background-position:50% 0}}
.lane{margin:0 40px;padding:20px 0 0;border-top:1px solid var(--line)}.lane:first-of-type{border-top:0}
.lanehead{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:14px}
.lanetitle{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.lanetitle h2{font-size:22px}
.lanetoggle{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border:1px solid var(--line);border-radius:999px;background:transparent;color:var(--text);cursor:pointer;font:14px var(--body);transition:transform .2s,border-color .2s}
.lanetoggle:hover{border-color:var(--edge);color:var(--fg)}
.lane.collapsed .lanetoggle{transform:rotate(-90deg)}
.lanesum{font-size:12px;color:var(--muted)}.lane:not(.collapsed) .lanesum{display:none}
.lane.collapsed .board{display:none}.lane.collapsed{padding-bottom:6px}
.lane .board{padding:0 0 22px}.lane .col{min-height:0}
.prof{display:inline-flex;align-items:center;border-radius:999px;padding:1px 9px;font:600 11px/18px var(--body);border:1px solid var(--line);color:var(--fg);white-space:nowrap}
.prof.p0{color:var(--blue-glow);border-color:color-mix(in srgb,var(--blue-glow) 50%,transparent);background:color-mix(in srgb,var(--blue-glow) 10%,transparent)}
.prof.p1{color:var(--green-ink);border-color:var(--green-30);background:var(--green-12)}
.feedtop{padding:12px 16px 0}.seg{display:flex;border:1px solid var(--line);border-radius:999px;padding:3px;gap:3px}
.seg button{flex:1;border:0;border-radius:999px;padding:8px 0;font:600 13px var(--body);color:var(--text);background:transparent;cursor:pointer}
.seg button.on{background:var(--green-12);color:var(--fg);box-shadow:inset 0 0 0 1px var(--green-30)}
.feed{padding:4px 16px 24px}.sec{font:600 11px var(--body);color:var(--muted);text-transform:uppercase;letter-spacing:.08em;margin:18px 2px 10px}
.cgroup:not(:has(.card:not([hidden]))){display:none}.cgh{font:600 12px var(--body);color:var(--muted);padding:2px 6px 8px}.cgroup+.cgroup{margin-top:6px}.csh{font:500 12px var(--body);color:var(--fg);padding:0 6px 6px}
@media (max-width:640px){.lane{margin:0 16px}}`;

const ctxMeterHtml = (ctx) => {
  const used = 100 - Number(ctx);
  const level = used >= CTX_CRITICAL_USED_PERCENT ? 'critical' : used >= CTX_HIGH_USED_PERCENT ? 'high' : '';
  return `<div class="meter ${level}" title="context window: ${used}% used"><span class="bar"><i style="width:${used}%"></i></span><span>ctx ${used}% used</span></div>`;
};

const modelClass = (model) => {
  const family = MODEL_FAMILIES.find((f) => String(model).toLowerCase().includes(f));
  return family ? ` m-${family}` : '';
};

// Outside the primary profile a bare `claude` would open the wrong account, so agentctl resumes it.
const resumeCommand = (a) => {
  if (a.harness === 'codex') return `cd ${a.where} && codex resume`;
  if (a.profile === PRIMARY_PROFILE) return `cd ${a.where} && claude --resume ${a.id}`;
  return `bash ${AGENTCTL_PATH} --profile ${a.profile} resume ${a.id}`;
};
const jumpCommand = (a) => (a.win !== '-' ? `tmux select-window -t ${a.session}:${a.win}` : resumeCommand(a));
// Codex sessions are resumed by hand: `codex resume` asks which one.
const resumeHref = (a) => {
  if (a.harness === 'codex') return '';
  return `tmuxjump://resume/${a.profile === PRIMARY_PROFILE ? '' : `${encodeURIComponent(a.profile)}/`}${encodeURIComponent(a.id)}`;
};

const trimNote = (note) => {
  const flat = note.replace(/\s+/g, ' ').trim();
  return flat.length > NOTE_PREVIEW_CHARS ? `${flat.slice(0, NOTE_PREVIEW_CHARS - 1)}…` : flat;
};

const cardHtml = (a, served) => {
  const live = a.win !== '-';
  const cls = a.status === 'done' ? `done ${live ? 'open' : 'closed'}` : a.status === 'review' ? 'ask' : a.status;
  const goal = a.goal ? `<div class="goal">${esc(a.goal)}</div>` : '';
  const note = a.summary ? `<div class="${a.status === 'review' || a.status === 'blocked' ? 'q' : 'line'}">${esc(trimNote(a.summary))}</div>` : '';
  const liveTag = a.status === 'done' ? '<span class="tag live">tab open</span>' : '';
  const tickets = ticketTagsHtml(a.tickets || []);
  const meta = live
    ? `<div class="row">${tickets}${liveTag}<span class="tag${modelClass(a.model)}">${esc(a.model)}</span><span class="tag">${esc(a.effort)}</span></div>${a.ctxMeter}`
    : tickets ? `<div class="row">${tickets}</div>` : '';
  const wid = live ? `<span class="wid">${esc(a.win)}</span>` : '';
  const jump = jumpCommand(a);
  const copy = `<button class="mini desktop-only" data-copy="${esc(jump)}" title="${esc(jump)}">${live ? 'Copy jump' : 'Copy resume'}</button>`;
  const close = served && served.closable.has(a.key) ? ui.closeButtonHtml(a.key) : '';
  const replyable = Boolean(served && served.replyable.has(a.key));
  const reply = replyable ? ui.replyFormHtml(a.key) : '';
  const peek = replyable ? ui.peekButtonHtml(a.key) : '';
  const sprite = spriteHtml(spriteKind({ status: a.status, live }), a.id);
  return `<div class="card ${cls}" data-id="${esc(a.key)}" data-profile="${esc(a.profile)}">${sprite}<h4>${served ? `<a href="#chat/${esc(encodeURIComponent(a.key))}">${esc(a.tab)}</a>` : esc(a.tab)}${wid}</h4>${meta}${goal}${note}${a.flags.map((f) => `<div class="warn">⚠ ${esc(f)}</div>`).join('')}${reply}<div class="foot"><span class="age" data-ago="${esc(a.key)}" data-long></span><span class="acts">${peek}${close}${copy}</span></div></div>`;
};

const FILTERS_HTML = `<div class="filters"><button class="chip" data-range="today">Today</button><button class="chip" data-range="7">7 days</button><button class="chip" data-range="30">30 days</button><button class="chip" data-range="all">All</button><button class="chip" data-range="custom">Custom</button>
<div class="custom" hidden><input type="date" data-from> <span>to</span> <input type="date" data-to></div></div><div class="empty" hidden>No sessions in this range.</div>`;

// reviews: mr-review-autoloop reviews waiting on a decision, shown after the workers' asks in Needs you.
// drafts: loop drafts ({ loop, draft }) waiting on approval, shown after the reviews.
const groupedCardsHtml = (list, served) => {
  const cards = (items) => items.map((a) => cardHtml(a, served)).join('');
  if (!served) return cards(list);
  return groupTasks(list).map((g) => {
    const { loose, subs } = subgroupsOf(list.filter((a) => a.groupId === g.id));
    const nested = subs.map((s) => `<div class="cgroup"><div class="csh">${esc(s.label)}</div>${cards(s.items)}</div>`).join('');
    return `<div class="cgroup"><div class="cgh">${esc(g.label)}</div>${cards(loose)}${nested}</div>`;
  }).join('');
};

const columnHtml = (items, [title, dotClass, status], served, profile = '', reviews = [], drafts = []) => {
  const list = items.filter((a) => a.status === status);
  const shownReviews = status === 'review' ? reviews : [];
  const shownDrafts = status === 'review' ? drafts : [];
  const total = list.length + shownReviews.length + shownDrafts.length;
  const filters = status === 'done' ? FILTERS_HTML : '';
  const closeAll = served && status === 'done' ? ui.closeAllButtonHtml(list.filter((a) => served.closable.has(a.key)).length, profile) : '';
  const reviewCards = shownReviews.map((r) => reviewCardHtml(r, { served: Boolean(served), profile: profile || PRIMARY_PROFILE })).join('');
  const draftCards = shownDrafts.map(({ loop, draft }) => draftCardHtml(loop, draft, { served: Boolean(served), profile: profile || PRIMARY_PROFILE })).join('');
  return `<div class="col" data-status="${status}"><div class="colhead"><span class="dot ${dotClass}"></span><h2>${title}</h2><span class="count" data-total="${total}">${total}</span>${closeAll}</div>${filters}${groupedCardsHtml(list, served)}${reviewCards}${draftCards}</div>`;
};

const COLUMNS = [
  ['Needs you', 's-review', 'review'],
  ['Blocked', 's-blocked', 'blocked'],
  ['Working', 's-working', 'working'],
  ['Done', 's-done', 'done'],
];

const boardHtml = (items, served, profile, reviews = [], drafts = []) => `<div class="board">${COLUMNS.map((c) => columnHtml(items, c, served, profile, reviews, drafts)).join('')}</div>`;

const LANE_SUMMARY = [
  ['review', 'needs you', 'need you'],
  ['blocked', 'blocked', 'blocked'],
  ['working', 'working', 'working'],
];

const laneSummary = (items, reviewCount = 0, draftCount = 0) =>
  [...LANE_SUMMARY.map(([status, one, many]) => [items.filter((a) => a.status === status).length, one, many]), [reviewCount, 'review', 'reviews'], [draftCount, 'draft', 'drafts']]
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`)
    .join(' · ') || 'nothing open';

// Option 3 of the two-coordinator review: one swimlane per profile. A lane collapses to its header
// (the summary stays), remembered per browser.
const lanesHtml = (items, profiles, served, reviews = [], drafts = []) => {
  const reviewLane = (profiles.find((p) => p.name === PRIMARY_PROFILE) || profiles[0]).name;
  return profiles
    .map((p, index) => {
      const mine = items.filter((a) => a.profile === p.name);
      const myReviews = p.name === reviewLane ? reviews : [];
      const myDrafts = p.name === reviewLane ? drafts : [];
      const where = `${p.session ? `tmux session ${p.session} · ` : ''}${p.harness} · ledger ${p.stateDir.replace(process.env.HOME || '\0', '~')}`;
      const toggle = `<button class="lanetoggle" type="button" data-lane-toggle="${esc(p.name)}" aria-expanded="true" title="Collapse or expand the ${esc(p.label)} lane">▾</button>`;
      const summary = `<span class="lanesum" data-lane-sum="${esc(p.name)}">${esc(laneSummary(mine, myReviews.length, myDrafts.length))}</span>`;
      return `<section class="lane" data-profile="${esc(p.name)}"><div class="lanehead"><div class="lanetitle">${toggle}<span class="prof p${Math.min(index, 1)}">${esc(p.label)}</span><h2>${esc(p.label)}</h2><span class="meta">${esc(where)}</span>${summary}</div></div>${boardHtml(mine, served, p.name, myReviews, myDrafts)}</section>`;
    })
    .join('');
};

// Only the file:// copy carries everything: the served page reads terminal text live and loads a
// task's notes and files when its drawer opens.
const clientItems = (items, served) => Object.fromEntries(items.map(({ snapshot, notes, summary, ...a }) => [a.key, { ...a, ...(served ? {} : { snapshot, notes, summary }), resume: { command: resumeCommand(a), href: resumeHref(a) } }]));

const clientScript = (items, generatedAt, profiles = [], served = null) => `
const ITEMS = ${JSON.stringify(clientItems(items, served)).replace(/</g, '\\u003c')};
const PROFILES = ${JSON.stringify(profiles.map((p, index) => ({ name: p.name, label: p.label, tone: Math.min(index, 1) }))).replace(/</g, '\\u003c')};
const GENERATED_AT = ${JSON.stringify(generatedAt)};
const GENERATED_MS = ${Date.now()};
const STALE_MS = ${STALE_ON_FOCUS_SECONDS * 1000};
const LABEL = { working: 'working', review: 'needs you', blocked: 'blocked', done: 'done' };
const JIRA_BROWSE = ${JSON.stringify(JIRA_BROWSE)};
const esc = ${esc};
const snapshotLine = (l) => l.trimStart().startsWith('❯') ? '<span class="ghost">' + esc(l) + '  ← prompt line: may be a ghost suggestion</span>' : esc(l);
const drawer = document.querySelector('.drawer');
const KIND_LABEL = ${JSON.stringify(KIND_LABELS)};
const fileRowHtml = (f) => '<div class="frow"><div class="top"><span class="tag">' + esc(KIND_LABEL[f.kind] || f.kind) + '</span><a class="flink" href="' + esc(f.href) + '" target="_blank" rel="noopener noreferrer">' + esc(f.name) + '</a><span class="age">' + esc(f.age) + '</span></div><div class="where">' + esc(f.dir) + '</div></div>';
const terminalLinkHtml = (a, look) => {
  const live = a.win !== '-';
  const href = live ? 'tmuxjump://' + encodeURIComponent(a.session) + '/' + a.win : a.resume.href;
  return href ? '<a class="' + look + ' desktop-only" href="' + esc(href) + '">' + (live ? 'Open in terminal' : 'Resume in terminal') + '</a>' : '';
};
// more: the notes and files. The file:// copy has them in ITEMS; the served page loads them.
function drawerHtml(a, more) {
  const live = a.win !== '-';
  const jump = live ? 'tmux select-window -t ' + a.session + ':' + a.win : a.resume.command;
  const ask = (a.status === 'review' || a.status === 'blocked') && more.summary ? '<div class="askbox ' + a.status + '">' + (more.summaryHtml || esc(more.summary)) + '</div>' : '';
  const files = more.files && more.files.length ? '<h5>Files</h5><div class="files">' + more.files.map(fileRowHtml).join('') + '</div>' : '';
  const notes = more.error ? '<div class="askbox blocked">' + esc(more.error) + '</div>' : !more.notes ? '<div class="hint" role="status">Loading\u2026</div>'
    : '<div class="tl">' + (more.notes.length ? more.notes.slice().reverse().map(([t, n]) => '<div><b>' + esc(t) + '</b>' + (more.notesHtml ? n : esc(n)) + '</div>').join('') : '<div>no notes yet</div>') + '</div>';
  return \`
    <div class="dhead"><span class="pill"><span class="dot s-\${a.status}"></span>\${LABEL[a.status]}\${a.win !== '-' ? ' \\u00b7 ' + esc(a.win) + ' \\u00b7 ' + esc(a.pane) : ''}</span><button class="x" aria-label="Close" title="Close (Esc)">\\u2715</button></div>
    <h2>\${esc(a.tab)}</h2>\${a.goal ? '<div class="goal">' + esc(a.goal) + '</div>' : ''}\${ask}
    \${a.flags.map((f) => '<div class="askbox flag">\\u26a0 ' + esc(f) + '</div>').join('')}\${files}
    <div class="kv"><span>Task id</span><span>\${esc(a.id)}</span>\${(a.tickets || []).length ? '<span>Tickets</span><span>' + a.tickets.map((k) => '<a class="tag jira" href="' + esc(JIRA_BROWSE + k) + '" target="_blank" rel="noopener noreferrer">' + esc(k) + '</a>').join(' ') + '</span>' : ''}<span>Workdir</span><span>\${esc(a.where)}</span>
      <span>Model</span><span>\${esc(a.model)}/\${esc(a.effort)}</span>\${a.ctxMeter ? '<span>Context</span><span>' + a.ctxMeter + '</span>' : ''}
      <span>Phase</span><span>\${esc(a.phase || '-')}</span><span>Since</span><span>\${esc(a.since)}</span>
      <span>Last active</span><span>\${ageText(a, true)}</span></div>
    <h5>Ledger notes</h5>\${notes}
    \${(a.snapshot || []).length ? '<h5>Pane snapshot \\u00b7 ' + esc(GENERATED_AT) + '</h5><pre>' + a.snapshot.map(snapshotLine).join('\\n') + '</pre><div class="hint">Last lines of tmux capture-pane. A \\u276f line may be Claude\\'s grey suggestion, not text the worker typed.</div>' : ''}
    \${jump ? '<div class="cmd desktop-only"><code>' + esc(jump) + '</code><button class="btn" data-copy="' + esc(jump) + '">Copy</button>' + terminalLinkHtml(a, 'btn') + '</div>' : ''}\`;
}
// One drawer for tasks, reviews and drafts. What it covers comes back on close: the address and the focus.
let drawerTurn = 0;
let drawerGone = null;
let drawerReturn = { hash: '', focus: null };
const drawerIsOpen = () => document.body.classList.contains('open');
// An address that names a drawer has no screen of its own to go back to.
function screenHash() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (/^(review|draft)\\//.test(h)) return '#board';
  if (!Object.hasOwn(ITEMS, h)) return location.hash;
  return document.body.classList.contains('served') ? '#chat/' + encodeURIComponent(h) : '';
}
function leaveDrawer() {
  drawerTurn += 1;
  const gone = drawerGone;
  drawerGone = null;
  if (gone) gone();
}
const focusClose = () => { const x = drawer.querySelector('.x'); if (x) x.focus(); };
// Returns the turn to pass to fillDrawer() once the rest has loaded.
function showDrawer({ kind = '', id, html, onClose = null }) {
  leaveDrawer();
  if (!drawerIsOpen()) drawerReturn = { hash: screenHash(), focus: document.activeElement };
  drawerGone = onClose;
  drawer.className = ('drawer ' + kind).trim();
  drawer.innerHTML = html;
  drawer.inert = false;
  document.body.classList.add('open');
  document.querySelectorAll('.card').forEach((c) => c.classList.toggle('sel', c.dataset.id === id));
  history.replaceState(null, '', '#' + encodeURIComponent(id));
  focusClose();
  return drawerTurn;
}
// A late answer counts only while the same opening of the drawer is still on screen.
function fillDrawer(turn, html) {
  if (turn !== drawerTurn) return;
  const hadFocus = drawer.contains(document.activeElement);
  drawer.innerHTML = html;
  if (hadFocus) focusClose();
}
function closeDrawer({ keepAddress = false } = {}) {
  if (!drawerIsOpen()) return;
  leaveDrawer();
  document.body.classList.remove('open');
  drawer.inert = true;
  document.querySelectorAll('.card.sel').forEach((c) => c.classList.remove('sel'));
  if (!keepAddress) history.replaceState(null, '', location.pathname + drawerReturn.hash);
  if (drawerReturn.focus && drawerReturn.focus.focus) drawerReturn.focus.focus({ preventScroll: true });
}
async function openDrawer(id) {
  if (id.startsWith('review/')) return window.openReviewDrawer && window.openReviewDrawer(id);
  if (id.startsWith('draft/')) return window.openDraftDrawer && window.openDraftDrawer(id);
  if (!Object.hasOwn(ITEMS, id)) return;
  const a = ITEMS[id];
  const turn = showDrawer({ id, html: drawerHtml(a, a) });
  if (!window.readTaskDetails) return;
  const more = await window.readTaskDetails(id).catch((err) => ({ error: err.message }));
  fillDrawer(turn, drawerHtml(a, more));
}
const FILTER_KEY = 'agents.doneFilter';
const readFilter = () => { try { return JSON.parse(localStorage.getItem(FILTER_KEY)) || { range: 'today' }; } catch (_) { return { range: 'today' }; } };
const writeFilter = (f) => { try { localStorage.setItem(FILTER_KEY, JSON.stringify(f)); } catch (_) {} };
let filter = readFilter();
const daysAgoStart = (n) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - n).getTime(); };
const filterBounds = (f) => {
  if (f.range === 'today') return [daysAgoStart(0), Infinity];
  if (f.range === '7') return [daysAgoStart(6), Infinity];
  if (f.range === '30') return [daysAgoStart(29), Infinity];
  if (f.range === 'custom') return [f.from ? new Date(f.from + 'T00:00:00').getTime() : -Infinity, f.to ? new Date(f.to + 'T23:59:59.999').getTime() : Infinity];
  return [-Infinity, Infinity];
};
function applyFilterTo(col) {
  const [lo, hi] = filterBounds(filter);
  const cards = [...col.querySelectorAll('.card')];
  cards.forEach((c) => { const t = Number(ITEMS[c.dataset.id] ? ITEMS[c.dataset.id].updated : c.dataset.updated) * 1000; c.hidden = !(t >= lo && t <= hi); });
  const shown = cards.filter((c) => !c.hidden).length;
  col.querySelector('.count').textContent = shown === cards.length ? String(cards.length) : shown + ' of ' + cards.length;
  col.querySelector('.empty').hidden = shown > 0;
  col.querySelectorAll('.chip').forEach((b) => b.classList.toggle('on', b.dataset.range === filter.range));
  const custom = col.querySelector('.custom');
  custom.hidden = filter.range !== 'custom';
  custom.querySelector('[data-from]').value = filter.from || '';
  custom.querySelector('[data-to]').value = filter.to || '';
}
function applyFilter() { document.querySelectorAll('[data-status="done"]').forEach(applyFilterTo); }
function setFilter(next) { filter = next; writeFilter(filter); applyFilter(); }
const LANES_KEY = 'agents.collapsedLanes';
const readCollapsed = () => { try { return new Set(JSON.parse(localStorage.getItem(LANES_KEY)) || []); } catch (_) { return new Set(); } };
const writeCollapsed = (set) => { try { localStorage.setItem(LANES_KEY, JSON.stringify([...set])); } catch (_) {} };
function applyCollapsed(collapsed) {
  document.querySelectorAll('.lane').forEach((lane) => {
    const closed = collapsed.has(lane.dataset.profile);
    lane.classList.toggle('collapsed', closed);
    const toggle = lane.querySelector('[data-lane-toggle]');
    if (toggle) toggle.setAttribute('aria-expanded', String(!closed));
  });
}
function toggleLane(profile) {
  const collapsed = readCollapsed();
  if (collapsed.has(profile)) collapsed.delete(profile); else collapsed.add(profile);
  writeCollapsed(collapsed);
  applyCollapsed(collapsed);
}
document.addEventListener('change', (e) => {
  if (e.target.matches('[data-from], [data-to]')) {
    const custom = e.target.closest('.custom');
    setFilter({ range: 'custom', from: custom.querySelector('[data-from]').value, to: custom.querySelector('[data-to]').value });
  }
});
function reloadIfIdle() { if (window.dashboardRefresh) return window.dashboardRefresh(); if (!(window.dashboardBusy && window.dashboardBusy())) location.reload(); }
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - GENERATED_MS > STALE_MS) reloadIfIdle(); });
document.addEventListener('click', (e) => {
  const laneToggle = e.target.closest('[data-lane-toggle]');
  if (laneToggle) return toggleLane(laneToggle.dataset.laneToggle);
  const refresh = e.target.closest('#refresh');
  if (refresh && !window.dashboardRefresh) { refresh.textContent = 'Refreshing…'; setTimeout(() => location.reload(), 1500); return; }
  const chip = e.target.closest('[data-range]');
  if (chip) return setFilter({ ...filter, range: chip.dataset.range });
  const copy = e.target.closest('[data-copy]');
  if (copy) { const label = copy.textContent; navigator.clipboard?.writeText(copy.dataset.copy).then(() => { copy.textContent = 'Copied'; setTimeout(() => (copy.textContent = label), 1200); }); return; }
  if (e.target.closest('.x') || e.target.classList.contains('scrim')) return closeDrawer();
  if (e.target.closest('.card a[href]')) return;
  const card = e.target.closest('.card');
  if (card) return window.openChat && ITEMS[card.dataset.id] ? window.openChat(card.dataset.id) : openDrawer(card.dataset.id);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) closeDrawer(); });
paintAges();
applyFilter();
applyCollapsed(readCollapsed());
// Option 5 of the two-coordinator review: on a phone the lanes become one feed, most urgent first.
const profileBadge = (name) => { const p = PROFILES.find((x) => x.name === name) || { label: name, tone: 1 }; return '<span class="prof p' + p.tone + '">' + esc(p.label) + '</span>'; };
function buildPhoneFeed() {
  const lanes = [...document.querySelectorAll('.lane')];
  if (lanes.length < 2 || !matchMedia('(max-width: 640px)').matches) return;
  const top = document.createElement('div');
  top.className = 'feedtop';
  top.innerHTML = '<div class="seg">' + ['all', ...PROFILES.map((p) => p.name)].map((n, i) => '<button type="button" data-feed="' + esc(n) + '"' + (i ? '' : ' class="on"') + '>' + (n === 'all' ? 'All' : esc((PROFILES.find((p) => p.name === n) || {}).label || n)) + '</button>').join('') + '</div>';
  const feed = document.createElement('div');
  feed.className = 'feed';
  for (const [title, statuses] of [['Needs you', ['review', 'blocked']], ['Working', ['working']], ['Done', ['done']]]) {
    const cards = lanes.flatMap((l) => [...l.querySelectorAll('.col')].filter((c) => statuses.includes(c.dataset.status)).flatMap((c) => [...c.querySelectorAll('.card')]));
    const visible = cards.filter((c) => !c.hidden);
    feed.insertAdjacentHTML('beforeend', '<div class="sec">' + title + ' · ' + visible.length + '</div>');
    cards.forEach((c) => { c.querySelector('h4').insertAdjacentHTML('afterbegin', profileBadge(c.dataset.profile) + ' '); feed.appendChild(c); });
  }
  lanes[0].before(top);
  top.after(feed);
  lanes.forEach((l) => { l.hidden = true; });
  top.addEventListener('click', (e) => {
    const b = e.target.closest('[data-feed]');
    if (!b) return;
    top.querySelectorAll('[data-feed]').forEach((x) => x.classList.toggle('on', x === b));
    feed.querySelectorAll('.card').forEach((c) => { c.style.display = b.dataset.feed === 'all' || c.dataset.profile === b.dataset.feed ? '' : 'none'; });
  });
}
buildPhoneFeed();
if (location.hash && !document.body.classList.contains('served')) openDrawer(decodeURIComponent(location.hash.slice(1)));
`;

// The parts /api/board sends again: the sidebar list, the board and the tasks that can still change.
// A live tab's activity time moves all the time, so it travels apart from them, in `times`.
const boardParts = (items, { served, profiles = [], reviews = [], drafts = [], warnings = [] }) => {
  const isLive = (a) => a.win !== '-';
  const changing = items.filter((a) => isLive(a) || Date.now() / 1000 - a.updated < RECENT_SECONDS);
  return {
    sidebar: sidebarListHtml({ items, profiles: profiles.length ? profiles : [{ name: PRIMARY_PROFILE, label: 'Twism' }], reviews, drafts, warnings }),
    board: profiles.length > 1 ? lanesHtml(items, profiles, served, reviews, drafts) : boardHtml(items, served, '', reviews, drafts),
    items: clientItems(changing.map(({ updated, ...a }) => (isLive(a) ? a : { ...a, updated })), served),
    keys: items.map((a) => a.key),
    times: Object.fromEntries(items.filter(isLive).map((a) => [a.key, a.updated])),
  };
};
const partVersions = ({ sidebar, board, items, keys }) =>
  Object.fromEntries(Object.entries({ sidebar, board, items: { items, keys } }).map(([name, part]) => [name, crypto.createHash('sha256').update(JSON.stringify(part)).digest('base64url')]));
const withVersions = (parts) => ({ ...parts, versions: partVersions(parts) });
// Only the parts whose version differs from the one the page has.
const changedParts = (parts, known) => {
  const { versions } = parts;
  const changed = (name) => known[name] !== versions[name];
  return {
    versions, times: parts.times,
    ...(changed('sidebar') ? { sidebar: parts.sidebar } : {}),
    ...(changed('board') ? { board: parts.board } : {}),
    ...(changed('items') ? { items: parts.items, keys: parts.keys } : {}),
  };
};

const liveUrl = () => `http://127.0.0.1:${process.env.COORDINATOR_DASHBOARD_PORT || DEFAULT_PORT}/`;

// options.reviews: mr-review-autoloop reviews waiting on a decision (readReviews()); omitted means none.
// options.served = { csrf, nonce, closable, replyable, remote, files } for the page the local server sends;
// without it the page is the read-only file:// copy. remote marks a page served through the tailnet.
const render = (items, options = {}) => {
  const { served } = options;
  const profiles = options.profiles || [];
  const laned = profiles.length > 1;
  const generatedAt = new Date().toLocaleTimeString('en-GB', { hour12: false });
  const nonce = served ? ` nonce="${served.nonce}"` : '';
  const reloadSeconds = served ? ui.SERVED_RELOAD_SECONDS : PAGE_RELOAD_SECONDS;
  const reloadNote = reloadSeconds >= 60 ? `${reloadSeconds / 60} min` : `${reloadSeconds}s`;
  const metaRefresh = served ? '' : `<meta http-equiv="refresh" content="${PAGE_RELOAD_SECONDS}">`;
  const refreshHref = served ? '/' : 'tmuxjump://refresh';
  const actions = served ? ui.jiraBoardLinkHtml : ui.readOnlyHintHtml(liveUrl());
  const shell = Boolean(served);
  const loops = (served && served.loops) || [];
  const drafts = served ? options.drafts || [] : [];
  const parts = shell ? options.parts || withVersions(boardParts(items, { ...options, drafts })) : null;
  const board = parts ? parts.board : laned ? lanesHtml(items, profiles, null, options.reviews || []) : boardHtml(items, null, '', options.reviews || []);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${metaRefresh}
<title>Agents</title>
${faviconLink(items)}
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<link href="https://api.fontshare.com/v2/css?f[]=clash-display@600&display=swap" rel="stylesheet">
<style>${css}${ui.actionsCss}${spriteCss}${reviewsCss}${jiraCss}${served ? reviewDrawerCss + shellCss + loopsCss + draftsCss + sidebarCss + chatCss : ''}${served && served.files ? filesCss : ''}</style>
<script${nonce}>${themeHeadScript};document.documentElement.style.setProperty('--shimmer-delay', -(Date.now() % ${SHIMMER_MS}) + 'ms');</script></head><body${served ? ` class="served${served.remote ? ' remote' : ''}"` : ''}>
${shell ? `<div class="shell">${sidebarHtml({ list: parts.sidebar, navHtml: sideNavHtml({ files: Boolean(served.files) }), loopsHtml: sideLoopsHtml(loops), silent: served.silent })}<div class="main"><section class="chatview"></section><div class="boardarea" hidden>` : ''}
<div class="topbar"><div class="brand"><h1>${shell ? 'Board' : 'Agents'}</h1><span class="pill">coordinator ledger + tmux</span></div><div class="right">${actions}<div class="meta">snapshot <span data-snapshot>${generatedAt}</span> · ${shell ? 'updates' : 'reloads'} every ${reloadNote}</div>${shell ? '' : themeButtonHtml}<a class="btn" id="refresh" href="${refreshHref}">↻ Refresh</a></div></div>
${spriteDefsHtml(shell ? Object.keys(SPRITES) : items.map((a) => spriteKind({ status: a.status, live: a.win !== '-' })))}
${shell ? `<div class="boardbody">${board}</div></div><section class="loopview" hidden></section>${served.files ? filesViewHtml(profiles) : ''}</div></div>${tabBarHtml({ loops, files: Boolean(served.files) })}` : board}
<div class="scrim"></div><aside class="drawer" role="dialog" aria-label="Details" inert></aside>${served ? ui.servedNoticesHtml : ''}
<script${nonce}>${PAGE_LIB}${clientScript(items, generatedAt, profiles.length || !shell ? profiles : [{ name: PRIMARY_PROFILE, label: 'Twism' }], served)}${themeScript}${served ? `const VERSIONS = ${JSON.stringify(parts.versions)};` + ui.actionsClientScript(served.csrf) + silentScript + reviewDrawerScript + loopsScript + chatScript + (served.files ? filesScript : '') + shellScript : ''}</script></body></html>`;
};

const writePage = (stateDir, out, options = {}) => {
  const tmpFile = `${out}.${process.pid}.tmp`;
  const profiles = loadProfiles({ primaryStateDir: stateDir });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  try {
    fs.writeFileSync(tmpFile, render(collectProfileItems(profiles), { reviews: readReviews(), ...options, profiles }), { mode: 0o600 });
    fs.renameSync(tmpFile, out);
  } catch (err) {
    fs.rmSync(tmpFile, { force: true });
    throw err;
  }
};

module.exports = { DEFAULT_PORT, css, parseGoal, readNotes, readTaskRecords, buildItem, collectItems, collectProfileItems, boardParts, partVersions, withVersions, changedParts, render, writePage };

if (require.main === module) {
  const [stateDir, out] = process.argv.slice(2);
  if (!stateDir) {
    console.error('usage: dashboard.cjs <state-dir> [out-file]');
    process.exit(1);
  }
  writePage(stateDir, out || path.join(stateDir, 'status.html'));
}
