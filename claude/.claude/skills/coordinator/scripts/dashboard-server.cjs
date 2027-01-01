#!/usr/bin/env node
// Usage: dashboard-server.cjs <state-dir> [out-file]   serves the page with actions on 127.0.0.1
//        dashboard-server.cjs --print-url [--tailnet]  prints the URL to open (it carries the key)
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const zlib = require('zlib');
const { promisify } = require('util');
const { DEFAULT_PORT, css, collectProfileItems, boardParts, changedParts, readNotes, readTaskRecords, render, withVersions, writePage } = require('./dashboard.cjs');
const actions = require('./dashboard-actions.cjs');
const { PRIMARY_PROFILE, loadProfiles, taskKey, parseTaskKey } = require('./profiles.cjs');
const { readPanes, sessionProfilesOf } = require('./task-tabs.cjs');
const { readGroups } = require('./groups.cjs');
const { createSharedRead } = require('./shared-read.cjs');
const { classifyRequest, loadTailnetConfig } = require('./dashboard-tailnet.cjs');
const { loadFilePolicy } = require('./dashboard-files-policy.cjs');
const { createArtifactIndex } = require('./dashboard-files-index.cjs');
const { VIEW_PREFIX, createSigner, handleView } = require('./dashboard-files-serve.cjs');
const { decorateTask, listFiles } = require('./dashboard-files-ui.cjs');
const { DEFAULT_DECIDE, approveReview, readReviews, reviewStatus, reviewsFile, validTarget } = require('./dashboard-reviews.cjs');
const { reviewDetail } = require('./dashboard-review-detail.cjs');
const { DAY_MS, attachmentNote, createUploads, sweepUploads } = require('./dashboard-uploads.cjs');
const { claudeDirOf, findTranscript, readConversation } = require('./transcripts.cjs');
const { loadLoops } = require('./loops-registry.cjs');
const { createLoopsApi } = require('./loops-api.cjs');
const { createSilentMode } = require('./silent-mode.cjs');

const HOST = '127.0.0.1';
const COOKIE = 'agentctl_dashboard';
const MAX_BODY_BYTES = 8192;
const RATE_WINDOW_MS = 60000;
const RATE_MAX_ACTIONS = 30;
// An open peek panel polls every few seconds, so reads get their own, looser budget.
const RATE_MAX_PEEKS = 240;
const SHARE_PANES_MS = 1500;
const SHARE_BOARD_MS = 2500;
const COOKIE_MAX_AGE_SECONDS = 400 * 86400;
const FONT_SOURCES = 'https://fonts.gstatic.com https://cdn.fontshare.com https://api.fontshare.com';
const STYLE_SOURCES = 'https://fonts.googleapis.com https://api.fontshare.com';

const privateStateDir = () => path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'agentctl');
const keyFile = () => path.join(privateStateDir(), 'dashboard.key');
const defaultAuditFile = () => path.join(privateStateDir(), 'dashboard-audit.jsonl');

// The key gates the page itself: anything on 127.0.0.1 can be reached by every local user, so
// only someone who can read this 0600 file gets the cookie, the page and its CSRF token.
const loadOrCreateKey = (file = keyFile()) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(file, crypto.randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  const stat = fs.statSync(file);
  if (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    throw new Error(`${file} must be owned by you and not readable by others (chmod 600 it)`);
  }
  const key = fs.readFileSync(file, 'utf8').trim();
  if (key.length < 32) throw new Error(`${file} holds no usable key; delete it to get a new one`);
  return key;
};

const safeEqual = (a, b) => {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
};

const readCookie = (header, name) =>
  String(header || '')
    .split(';')
    .map((part) => part.trim().split('='))
    .filter(([k]) => k === name)
    .map(([, ...v]) => v.join('='))[0] || '';

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
};

const send = (res, status, body, headers = {}) => {
  const isJson = typeof body !== 'string';
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
};

const gzip = promisify(zlib.gzip);
const PACK_FROM_BYTES = 1024;

// For the larger answers, refreshed on phones too. Secrets share the compressed page, so no request
// may put its own text into one of these answers: the size would then help to guess them.
const sendPacked = async (req, res, body, headers = {}) => {
  const isJson = typeof body !== 'string';
  const text = isJson ? JSON.stringify(body) : body;
  const type = { 'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8', Vary: 'Accept-Encoding' };
  if (text.length < PACK_FROM_BYTES || !/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return send(res, 200, body, { ...type, ...headers });
  const packed = await gzip(text, { level: 5 });
  res.writeHead(200, { ...SECURITY_HEADERS, ...type, 'Content-Encoding': 'gzip', 'Content-Length': packed.length, ...headers });
  return res.end(packed);
};

const pageCsp = (nonce) =>
  [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'unsafe-inline' ${STYLE_SOURCES}`,
    `font-src ${FONT_SOURCES}`,
    'img-src data:',
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');

const LOCKED_PAGE = `<!doctype html><meta charset="utf-8"><title>Agents</title><body style="font:14px sans-serif;background:#000516;color:#fff;padding:40px">
<p>This page needs its key. Open the URL printed by <code>agentctl.sh dashboard --url</code>.</p>`;

// Bytes past the limit are dropped rather than buffered; the request is refused once it ends.
const readBody = (req) =>
  new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) reject(Object.assign(new Error('body too large'), { status: 413 }));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });

const createRateLimiter = (max) => {
  let stamps = [];
  return () => {
    const now = Date.now();
    stamps = [...stamps.filter((t) => now - t < RATE_WINDOW_MS), now];
    return stamps.length <= max;
  };
};

const appendAudit = (file, entry) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
};

// A request names a profile (or a task key carrying one); a missing name means the primary, so a
// page opened before profiles existed keeps working.
const profileOf = (context, name) => {
  const profile = context.profiles.find((p) => p.name === (name || context.profiles[0].name));
  if (!profile) throw new actions.ActionError('Unknown profile.');
  return profile;
};

const coordinatorScope = (context, profile) => ({
  name: profile.name,
  session: profile.session,
  excludeSessions: context.profiles.filter((p) => p !== profile && p.session).map((p) => p.session),
});

const TASK_KEY_PATTERN = /^(?:[a-z0-9][a-z0-9-]{0,31}\/)?[A-Za-z0-9._-]{1,100}$/;

const taskOf = (context, key) => {
  if (typeof key !== 'string' || !TASK_KEY_PATTERN.test(key)) throw new actions.ActionError('Invalid task id.');
  const { profile, id } = parseTaskKey(key);
  return { profile: profileOf(context, profile), id };
};

const taskScope = (context, profile) => ({ stateDir: profile.stateDir, profile: profile.name, sessionProfiles: sessionProfilesOf(context.profiles) });

const withProfile = (profile, result) => (result && typeof result === 'object' ? { ...result, profile: profile.name } : result);

// Who a file or a message is for: a task, or the coordinator of a profile.
const taskTarget = (context, key) => {
  const { profile, id } = taskOf(context, key);
  return { key: taskKey(profile.name, id), stateDir: profile.stateDir, profile, id };
};
const coordinatorTarget = (context, name) => {
  const profile = profileOf(context, name);
  return { key: `:coordinator:${profile.name}`, stateDir: profile.stateDir, profile };
};
const noteOf = (files) => (files.length ? attachmentNote(files) : '');

const ROUTES = {
  '/api/message': (context, body) => {
    const target = coordinatorTarget(context, body.profile);
    const type = (files) => actions.sendToCoordinator(body.text, coordinatorScope(context, target.profile), actions.MESSAGE_PREFIX, noteOf(files));
    return context.uploads.sendWith(body.files, target, type).then((r) => withProfile(target.profile, r));
  },
  '/api/reply': (context, body) => {
    const target = taskTarget(context, body.id);
    const type = (files) => actions.replyToTask(taskScope(context, target.profile), target.id, body.text, noteOf(files));
    return context.uploads.sendWith(body.files, target, type).then((r) => withProfile(target.profile, r));
  },
  '/api/coordinator/focus': (context, body) => actions.focusCoordinator(coordinatorScope(context, profileOf(context, body.profile))),
  '/api/tabs/close': (context, body) => {
    const { profile, id } = taskOf(context, body.id);
    return actions.closeTaskTab(taskScope(context, profile), id);
  },
  '/api/tabs/close-done': (context, body) => actions.closeAllDoneTabs(taskScope(context, profileOf(context, body.profile))),
  '/api/reviews/approve': (context, body) => approveReview(body, context.reviews),
  '/api/silent': (context, body) => {
    if (typeof body.on !== 'boolean') throw new actions.ActionError('Say on or off.');
    context.silent.set(body.on);
    return body.on ? 'Silent mode is on: no sound until you turn it off' : 'Sound alerts are back on';
  },
  '/api/loops/action': (context, body) => loopsOf(context).loopAction(body, context),
  '/api/loops/config': (context, body) => loopsOf(context).loopConfig(body, context),
  '/api/loops/decide': (context, body) => loopsOf(context).loopDecide(body, context),
};

const loopsOf = (context) => {
  if (!context.loops) throw new actions.ActionError('No loops are configured.');
  return context.loops;
};

// Typed text reaches a terminal, so whatever an action reports as typed is kept in a private log.
const auditTyped = (context, result) => {
  if (!result || typeof result !== 'object' || !result.task) return;
  try {
    appendAudit(context.auditFile, { at: new Date().toISOString(), profile: result.profile || PRIMARY_PROFILE, task: result.task, source: context.source, text: result.text });
  } catch (err) {
    console.error('[dashboard] writing the audit log failed:', err.message);
  }
};

const REFUSED = {
  origin: { status: 403, error: 'Cross-origin request refused.' },
  site: { status: 403, error: 'Cross-site request refused.' },
  type: { status: 415, error: 'This kind of request body is not accepted.' },
  cookie: { status: 401, error: 'Missing or wrong key cookie.' },
  token: { status: 403, error: 'Missing or wrong dashboard token.', reload: true },
};
const sendRefusal = (res, { status, ...body }) => send(res, status, { ok: false, ...body });

const isCrossSite = (req) => Boolean(req.headers['sec-fetch-site']) && req.headers['sec-fetch-site'] !== 'same-origin';
const refuseSecrets = (req, { key, csrf }) => {
  if (!safeEqual(readCookie(req.headers.cookie, COOKIE), key)) return REFUSED.cookie;
  if (!safeEqual(req.headers['x-dashboard-token'], csrf)) return REFUSED.token;
  return null;
};

// The order matters: every check that needs no secret runs first, so a cross-site or rebinding
// request is turned away before it can probe the cookie or the CSRF token.
const refuseAction = (req, context, bodyType = /^application\/json(;|$)/i) => {
  if (!context.origins.has(req.headers.origin || '')) return REFUSED.origin;
  if (isCrossSite(req)) return REFUSED.site;
  if (!bodyType.test(req.headers['content-type'] || '')) return REFUSED.type;
  return refuseSecrets(req, context);
};

// Browsers send no Origin on a same-origin GET, so a read leans on Sec-Fetch-Site and the custom
// token header (which no cross-site page can set without a preflight this server never answers).
// An Origin that is present must still be ours: a sandboxed report's fetch sends `Origin: null`.
const refuseRead = (req, context) => {
  if (req.headers.origin !== undefined && !context.origins.has(req.headers.origin)) return REFUSED.origin;
  if (isCrossSite(req)) return REFUSED.site;
  return refuseSecrets(req, context);
};

const UPLOAD_PATH = '/api/upload';
const UPLOAD_TYPE = /^application\/octet-stream$/i;
// One file, kept aside until a message names it. Neither its name nor its content is logged.
const handleUpload = async (req, res, context) => {
  const refusal = refuseAction(req, context, UPLOAD_TYPE);
  if (refusal) return sendRefusal(res, refusal);
  if (!context.allowAction()) return send(res, 429, { ok: false, error: 'Too many actions; wait a minute.' });
  const params = context.url.searchParams;
  try {
    const target = params.has('id') ? taskTarget(context, params.get('id')) : coordinatorTarget(context, params.get('profile'));
    if (target.id) actions.checkTaskReady(taskScope(context, target.profile), target.id);
    else actions.checkCoordinatorReady(coordinatorScope(context, target.profile));
    return send(res, 200, { ok: true, ...(await context.uploads.save(req, target, params.get('name'))) });
  } catch (err) {
    if (err instanceof actions.ActionError) return send(res, 409, { ok: false, error: err.message });
    console.error(`[dashboard] receiving a file failed (${err.code || err.name})`);
    return send(res, 500, { ok: false, error: 'The file could not be saved.' });
  }
};

const handleAction = async (req, res, context) => {
  if (context.url.pathname === UPLOAD_PATH) return handleUpload(req, res, context);
  const route = ROUTES[context.url.pathname];
  if (!route) return send(res, 404, { ok: false, error: 'Unknown action.' });
  const refusal = refuseAction(req, context);
  if (refusal) return sendRefusal(res, refusal);
  let body;
  try {
    body = JSON.parse((await readBody(req)) || '{}');
  } catch (err) {
    return send(res, err.status || 400, { ok: false, error: err.status === 413 ? 'Message too large.' : 'Invalid JSON.' });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { ok: false, error: 'Invalid JSON.' });
  const exempt = context.url.pathname === '/api/loops/action' && context.loops && context.loops.exemptFromLimit(body);
  if (!context.allowAction() && !exempt) return send(res, 429, { ok: false, error: 'Too many actions; wait a minute.' });
  try {
    const result = await route(context, body);
    auditTyped(context, result);
    console.error(`[dashboard] ${context.url.pathname} ok (${context.source})`);
    return send(res, 200, { ok: true, message: typeof result === 'string' ? result : result.message });
  } catch (err) {
    if (err instanceof actions.ActionError) return send(res, 409, { ok: false, error: err.message });
    // Never err.message: a failed command quotes its arguments, which can be what the user typed.
    console.error(`[dashboard] ${context.url.pathname} failed (exit ${err.status ?? err.code ?? 'unknown'})`);
    return send(res, 500, { ok: false, error: 'The action failed; see the dashboard tab for details.' });
  } finally {
    context.shared.forget();
  }
};

const keyCookie = (key, secure) => `${COOKIE}=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${COOKIE_MAX_AGE_SECONDS}${secure ? '; Secure' : ''}`;

const loopLinksOf = (context) => (context.loops ? context.loops.loops.map((l) => ({ id: l.id, name: l.name, icon: l.icon })) : []);

// Files is a screen of the dashboard page; its old address keeps working for bookmarks.
const handleFilesAddress = (req, res, context) => {
  if (!context.files) return send(res, 404, 'Not found');
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return send(res, 403, 'Cross-site request refused.');
  if (!safeEqual(readCookie(req.headers.cookie, COOKIE), context.key)) return send(res, 401, LOCKED_PAGE);
  const requested = context.url.searchParams.get('profile');
  if (requested !== null && requested !== 'all' && !context.profiles.some((p) => p.name === requested)) return send(res, 400, 'Unknown profile.');
  return send(res, 303, '', { Location: requested ? `/#files/${requested}` : '/#files' });
};

// One line for the user about what is missing from the page, and why.
const warningsOf = (profiles, records) =>
  profiles.flatMap((p) => {
    const { unreadable } = records.get(p.name);
    const found = [...(unreadable ? [`${unreadable} task${unreadable === 1 ? '' : 's'} could not be read`] : []), ...readGroups(p.stateDir).warnings];
    return found.map((text) => (profiles.length > 1 ? `${p.label}: ${text}` : text));
  });

const readModel = (context, panes) => {
  const records = new Map(context.profiles.map((p) => [p.name, readTaskRecords(p.stateDir)]));
  const tasks = new Map([...records].map(([name, record]) => [name, record.tasks]));
  const keysOf = (pick) => new Set(context.profiles.flatMap((p) => [...pick(taskScope(context, p), panes, tasks.get(p.name).map((t) => t.meta))].map((id) => taskKey(p.name, id))));
  const served = {
    closable: keysOf(actions.closableTaskIds),
    replyable: keysOf(actions.replyableTaskIds),
    files: Boolean(context.files),
    loops: loopLinksOf(context),
  };
  const items = collectProfileItems(context.profiles, panes, tasks).map((a) => ({ ...a, closable: served.closable.has(a.key), replyable: served.replyable.has(a.key) }));
  const drafts = context.loops ? context.loops.allDrafts().map(({ loop, draft }) => ({ loop: loop.id, draft })) : [];
  const options = { served, profiles: context.profiles, reviews: readReviews(context.reviews.file), drafts, warnings: warningsOf(context.profiles, records) };
  return { items, options: { ...options, parts: withVersions(boardParts(items, options)) } };
};

const readBoard = (context) => {
  const { options } = context.shared.model();
  return { ...changedParts(options.parts, Object.fromEntries(context.url.searchParams)), silent: context.silent.isOn(), ...(context.shared.isStale() ? { stale: true } : {}) };
};

// What readers may share for a moment. An action never looks here: it asks tmux again itself, and
// everything shared is forgotten when it ends.
const createSharedReads = (base, { panes: panesMs = SHARE_PANES_MS, board: boardMs = SHARE_BOARD_MS } = {}) => {
  const panes = createSharedRead(readPanes, { ttlMs: panesMs });
  const panesOrNone = () => {
    try {
      return panes.get();
    } catch {
      return [];
    }
  };
  const readFreshModel = () => {
    const found = panesOrNone();
    if (panes.failing() && model.hasAnswer()) throw new Error('tmux did not answer');
    return readModel(base, found);
  };
  const model = createSharedRead(readFreshModel, { ttlMs: boardMs });
  return { panes: panesOrNone, model: model.get, isStale: model.failing, forget: () => { panes.clear(); model.clear(); } };
};

// The request names a task or a profile, never a file; what leaves here is only what toEntries() keeps.
const readChat = (context) => {
  const params = context.url.searchParams;
  const coordinator = params.get('coordinator');
  const task = coordinator === null ? taskOf(context, params.get('id')) : null;
  const profile = task ? task.profile : profileOf(context, coordinator);
  const { meta, pane } = task ? actions.chatTask(taskScope(context, profile), task.id, context.shared.panes()) : { meta: null, pane: actions.chatCoordinator(coordinatorScope(context, profile), context.shared.panes()) };
  const state = { live: Boolean(pane), dialog: Boolean(pane && pane.dialog), busy: false, truncated: false, version: '', entries: [] };
  const harness = pane && ['claude', 'codex'].includes(pane.command) ? pane.command : (meta && meta.harness) || profile.harness;
  if (harness === 'codex') return { ...state, reason: 'This agent runs on Codex, so there is no chat view yet. Use Terminal.' };
  const found = findTranscript({ claudeDir: claudeDirOf(profile), agentPid: pane && pane.agentPid, title: meta && meta.id, workdir: meta && meta.workdir });
  if (!found) return { ...state, reason: 'No saved conversation was found for this agent.' };
  const { entries, truncated, version } = readConversation(found.file);
  const fresh = { ...state, busy: found.busy, truncated, version };
  if (params.get('since') === version) return { live: fresh.live, dialog: fresh.dialog, busy: fresh.busy, version, unchanged: true };
  return { ...fresh, entries };
};

// What only the Details drawer shows, for one task: every task's notes would double the page.
const readTask = async (context) => {
  const { profile, id } = taskOf(context, context.url.searchParams.get('id'));
  const meta = actions.readLedger(profile.stateDir).find((m) => m.id === id);
  if (!meta) throw new actions.ActionError(`Task ${id} is not in the ledger.`);
  const notes = readNotes(profile.stateDir, id);
  const plain = { notes, summary: notes.length ? notes[notes.length - 1][1] : '', files: [] };
  const task = context.files ? await decorateTask(plain, { ...context.files, profiles: context.profiles, profile, meta }) : plain;
  return { notes: task.notes, notesHtml: Boolean(task.notesHtml), summary: task.summary, summaryHtml: task.summaryHtml || '', files: task.files };
};

// The list carries signed view links, so it sits behind the same gate as the chats.
const readFiles = (context) => {
  if (!context.files) throw new actions.ActionError('The file viewer is off.');
  return listFiles({ profiles: context.profiles, ...context.files });
};

const paneText = ({ lines, command }) => ({ lines, command, at: new Date().toISOString() });
const readTaskPane = async (context) => {
  const { profile, id } = taskOf(context, context.url.searchParams.get('id'));
  return paneText(await actions.peekTask(taskScope(context, profile), id, context.shared.panes()));
};
const readCoordinatorPane = async (context) => {
  const profile = profileOf(context, context.url.searchParams.get('profile'));
  return paneText(await actions.peekCoordinator(coordinatorScope(context, profile), context.shared.panes()));
};

const reviewQuery = ({ url }) => ({ ref: url.searchParams.get('ref'), head_sha: url.searchParams.get('head_sha') });
const readReviewDetail = (context) => {
  const query = reviewQuery(context);
  if (!validTarget(query)) throw Object.assign(new actions.ActionError('Name a waiting review and its head sha.'), { status: 400 });
  return reviewDetail(query, context.reviews);
};

const loopRead = (read) => ({ read: (context) => read(loopsOf(context), context.url.searchParams) });

// errorStatus answers an ActionError. limited: false leaves a read out of the shared budget.
const READS = {
  '/api/board': { read: readBoard },
  '/api/chat': { read: readChat },
  '/api/task': { read: readTask },
  '/api/files': { read: readFiles },
  '/api/peek': { read: readTaskPane },
  '/api/coordinator/peek': { read: readCoordinatorPane },
  '/api/loops': loopRead(async (loops) => ({ loops: await loops.listLoops() })),
  '/api/loops/status': loopRead((loops, params) => loops.loopStatus(params.get('loop'))),
  '/api/loops/draft': loopRead((loops, params) => loops.loopDraft({ loop: params.get('loop'), id: params.get('id') })),
  '/api/reviews/detail': { read: readReviewDetail, packed: false },
  // The page polls this every couple of seconds after an approval, and it only reads two local files.
  '/api/reviews/status': { read: (context) => reviewStatus(reviewQuery(context), context.reviews), limited: false, errorStatus: 400, packed: false },
};

const guardedRead = async (req, res, context, { read, limited = true, errorStatus = 409, packed = true }) => {
  const refusal = refuseRead(req, context);
  if (refusal) return sendRefusal(res, refusal);
  if (limited && !context.allowPeek()) return send(res, 429, { ok: false, error: 'Too many refreshes; wait a minute.' });
  try {
    const body = { ok: true, ...(await read(context)) };
    return packed ? await sendPacked(req, res, body) : send(res, 200, body);
  } catch (err) {
    if (err instanceof actions.ActionError) return send(res, err.status || errorStatus, { ok: false, error: err.message });
    throw err;
  }
};

const handlePage = (req, res, context) => {
  if (context.url.pathname === '/files') return handleFilesAddress(req, res, context);
  if (Object.hasOwn(READS, context.url.pathname)) return guardedRead(req, res, context, READS[context.url.pathname]);
  if (context.url.pathname !== '/') return send(res, 404, 'Not found');
  if (context.url.searchParams.has('key')) {
    if (!safeEqual(context.url.searchParams.get('key'), context.key)) return send(res, 401, LOCKED_PAGE);
    return send(res, 303, '', { Location: '/', 'Set-Cookie': keyCookie(context.key, context.secure) });
  }
  if (!safeEqual(readCookie(req.headers.cookie, COOKIE), context.key)) return send(res, 401, LOCKED_PAGE);
  const nonce = crypto.randomBytes(16).toString('base64');
  const { items, options } = context.shared.model();
  const html = render(items, { ...options, served: { ...options.served, remote: context.via === 'tailnet', silent: context.silent.isOn(), csrf: context.csrf, nonce } });
  return sendPacked(req, res, html, { 'Content-Security-Policy': pageCsp(nonce) });
};

const parseUrl = (target, port) => {
  try {
    return new URL(target, `http://${HOST}:${port}`);
  } catch {
    return null;
  }
};

// files = { policy, signer, index } turns on the file viewer; null leaves it off.
const createFileViewer = (policy) => (policy ? { policy, signer: createSigner(), index: createArtifactIndex(policy) } : null);

// tailnet = { host, logins } admits requests proxied by `tailscale serve`; null keeps it local-only.
// reviews = { file, command }: the autoloop's pending.json and how to run its decide.py (tests pass a fake).
// loops: createLoopsApi() over the manifests loaded at start; null hides the Loops area.
const createDashboardServer = ({ stateDir, profiles = null, key, tailnet = null, auditFile = defaultAuditFile(), files = null, reviews = { file: reviewsFile(), command: ['python3', DEFAULT_DECIDE] }, loops = null, silent = createSilentMode(), shareMs = {} }) => {
  const knownProfiles = profiles || [{ name: PRIMARY_PROFILE, label: 'Twism', stateDir, session: '', harness: 'claude' }];
  const csrf = crypto.randomBytes(32).toString('base64url');
  const allowAction = createRateLimiter(RATE_MAX_ACTIONS);
  const allowPeek = createRateLimiter(RATE_MAX_PEEKS);
  const settings = { stateDir, profiles: knownProfiles, key, csrf, allowAction, allowPeek, auditFile, files, reviews, loops, silent, uploads: createUploads() };
  const base = { ...settings, shared: createSharedReads(settings, shareMs) };
  const handleRequest = async (req, res) => {
    const port = server.address().port;
    const arrival = classifyRequest(req.headers, { port, tailnet });
    if (arrival.refusal) return send(res, arrival.refusal[0], { ok: false, error: arrival.refusal[1] });
    const url = parseUrl(req.url, port);
    if (!url) return send(res, 400, { ok: false, error: 'Invalid address.' });
    if (files && url.pathname.startsWith(VIEW_PREFIX) && (req.method === 'GET' || req.method === 'HEAD')) {
      const self = arrival.via === 'tailnet' ? `https://${tailnet.host}` : `http://${String(req.headers.host).toLowerCase()}`;
      return handleView(req, res, { url, policy: files.policy, signer: files.signer, self });
    }
    const handler = req.method === 'GET' ? handlePage : req.method === 'POST' ? handleAction : null;
    if (!handler) return send(res, 405, { ok: false, error: 'Method not allowed.' }, { Allow: 'GET, POST' });
    return handler(req, res, { ...base, ...arrival, url });
  };
  // Every request goes through this one catch: an error that escapes it ends the whole dashboard.
  const server = http.createServer(async (req, res) => {
    try {
      await handleRequest(req, res);
    } catch (err) {
      console.error('[dashboard] request failed:', err.message);
      if (res.headersSent) res.destroy();
      else send(res, 500, { ok: false, error: 'Internal error.' });
    }
  });
  return server;
};

const portFromEnv = () => Number(process.env.COORDINATOR_DASHBOARD_PORT || DEFAULT_PORT);
const urlWithKey = (key, port = portFromEnv()) => `http://${HOST}:${port}/?key=${key}`;

const printUrl = (flag) => {
  if (flag !== '--tailnet') return console.log(urlWithKey(loadOrCreateKey()));
  const tailnet = loadTailnetConfig();
  if (!tailnet) {
    console.error('[dashboard] no tailnet name: Tailscale is not running, or COORDINATOR_DASHBOARD_TAILNET is off');
    process.exit(1);
  }
  return console.log(`https://${tailnet.host}/?key=${loadOrCreateKey()}`);
};

const main = () => {
  if (process.argv[2] === '--print-url') return printUrl(process.argv[3]);
  const [stateDir, outArg] = process.argv.slice(2);
  if (!stateDir) {
    console.error('usage: dashboard-server.cjs <state-dir> [out-file] | --print-url');
    process.exit(1);
  }
  const out = outArg || path.join(stateDir, 'status.html');
  const refreshSeconds = Number(process.env.DASHBOARD_REFRESH_SECONDS || 300);
  const key = loadOrCreateKey();
  const tailnet = loadTailnetConfig();
  const profiles = loadProfiles({ primaryStateDir: stateDir });
  const policy = loadFilePolicy(process.env, os.homedir(), profiles);
  const registry = loadLoops();
  registry.errors.forEach((e) => console.error(`[dashboard] loop manifest skipped: ${e}`));
  const auditFile = defaultAuditFile();
  const loops = registry.loops.length ? createLoopsApi({ loops: registry.loops, auditFile, appendAudit }) : null;
  const silent = createSilentMode();
  const server = createDashboardServer({ stateDir, profiles, key, tailnet, auditFile, files: createFileViewer(policy), loops, silent });
  silent.reapply();
  const regenerate = () => {
    try {
      writePage(stateDir, out);
    } catch (err) {
      console.error('[dashboard] regenerating the file failed:', err.message);
    }
  };
  const sweep = () => sweepUploads(profiles.map((p) => p.stateDir));
  server.on('error', (err) => {
    console.error(`[dashboard] cannot listen on ${HOST}:${portFromEnv()}: ${err.message}`);
    process.exit(1);
  });
  server.listen(portFromEnv(), HOST, () => {
    regenerate();
    setInterval(regenerate, refreshSeconds * 1000);
    sweep();
    setInterval(sweep, DAY_MS);
    console.log(`[dashboard] serving on http://${HOST}:${portFromEnv()}/ (open the keyed URL from \`agentctl.sh dashboard --url\`)`);
    console.log(`[dashboard] profiles: ${profiles.map((p) => `${p.name} (${p.stateDir})`).join(', ')}`);
    console.log(
      tailnet
        ? `[dashboard] also accepting https://${tailnet.host}/ through \`tailscale serve\` for ${tailnet.logins.join(', ')}`
        : '[dashboard] tailnet access off (no Tailscale name found, or COORDINATOR_DASHBOARD_TAILNET=off)',
    );
    console.log(
      policy
        ? `[dashboard] file viewer on for ${policy.roots.map((r) => r.pattern).join(', ')}`
        : '[dashboard] file viewer off (COORDINATOR_DASHBOARD_FILE_ROOTS=off or no usable root)',
    );
    console.log(`[dashboard] loops: ${registry.loops.length ? registry.loops.map((l) => l.id).join(', ') : 'none (no manifest in ~/.config/agentctl/loops)'}`);
    console.log(`[dashboard] also regenerating file://${out} every ${refreshSeconds}s; ctrl-c to stop`);
  });
};

module.exports = { COOKIE, MAX_BODY_BYTES, appendAudit, createDashboardServer, createFileViewer, loadOrCreateKey, urlWithKey };

if (require.main === module) main();
