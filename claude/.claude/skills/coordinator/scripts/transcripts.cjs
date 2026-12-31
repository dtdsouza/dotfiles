// Turns a Claude Code conversation file into what the dashboard's chat shows: the user's words, the
// agent's words, agent reports and short step names. Tool output, commands, file contents, folder
// names and thinking stay here: nothing the page does not need may leave this module.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { PRIMARY_PROFILE } = require('./profiles.cjs');
const { splitAttachments } = require('./dashboard-uploads.cjs');

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PID = /^\d{1,10}$/;
const HEAD_BYTES = 64 * 1024;
const MB = 1024 * 1024;
// Conversations grow past 100 MB, mostly tool output, so only the end is read; a wider window is
// tried when the first one holds too few messages or none from the user.
const WINDOWS = [2 * MB, 8 * MB, 24 * MB];
const ENOUGH_ENTRIES = 30;
const MAX_ENTRIES = 300;
const MAX_TEXT = 20000;
const MAX_STEP = 100;
const MAX_CACHE = 40;

// Every pattern must take time in proportion to the text: it runs on whatever an agent was sent.
const SECRETS = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g,
  /[?&]key=[\w-]{20,}/g,
  /\b(?:sk-[A-Za-z0-9_-]{20,}|gl[a-z]{2,5}-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[a-z]-[A-Za-z0-9-]{10,}|A[KS]IA[A-Z0-9]{16})/g,
  /\b(?:xapp-[A-Za-z0-9-]{10,}|AIza[\w-]{30,}|ya29\.[\w-]{20,}|ATATT[\w=-]{20,}|npm_[A-Za-z0-9]{30,}|tskey-[A-Za-z0-9-]{10,}|[rs]k_(?:live|test)_[A-Za-z0-9]{16,})/g,
  /(?<![\w-])(?=(?:[\w-]*-)?eyJ[\w-]{10})[\w-]+\.[\w-]{10,}\.[\w-]{10,}/g,
  /\bauthorization["']?\s{0,5}[:=]\s{0,5}["']?(?:bearer|basic)\s{1,5}[^\s"']{8,}/gi,
  /\baws_secret_access_key["']?\s{0,5}[:=]\s{0,5}[^\s,]+/gi,
  /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@]{0,200}:[^\s/@]{1,200}@/gi,
];
const mask = (text) => SECRETS.reduce((t, secret) => t.replace(secret, '[hidden]'), String(text));
// Cut well past the limit before masking, at a space, so no token loses its recognisable beginning or end.
const cutEarly = (text, max) => {
  if (text.length <= 2 * max) return text;
  const head = text.slice(0, 2 * max);
  return head.slice(0, Math.max(head.lastIndexOf(' '), head.lastIndexOf('\n')) + 1 || undefined);
};
const clip = (text, max = MAX_TEXT) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const INJECTED = /^\s*<(task-notification|command-[a-z]+|local-command-[a-z]+|bash-[a-z]+)\b/;
const TASK_PROMPT = /^Read your task brief at \S+ and carry it out\.$/;
const DASHBOARD_PREFIX = '[via dashboard] ';
const REPORT = /^\s*(?:\[via agentctl\]\s*)?\[([A-Za-z0-9._-]{1,100})\]\s*(done|blocked|question|progress)\b:?\s*([\s\S]*)$/;

const claudeDirOf = (profile, home = os.homedir()) => profile.claudeDir || path.join(home, profile.name === PRIMARY_PROFILE ? '.claude' : `.claude-${profile.name}`);

const baseName = (file) => String(file || '').split('/').pop();
const words = (name) => name.replace(/_/g, ' ').trim();
const STEP = {
  Read: (i) => `Read ${baseName(i.file_path) || 'a file'}`,
  Edit: (i) => `Edited ${baseName(i.file_path) || 'a file'}`,
  Write: (i) => `Wrote ${baseName(i.file_path) || 'a file'}`,
  NotebookEdit: (i) => `Edited ${baseName(i.notebook_path) || 'a notebook'}`,
  Bash: (i) => (typeof i.description === 'string' && i.description.trim()) || 'Ran a command',
  Grep: () => 'Searched the code',
  Glob: () => 'Looked for files',
  WebSearch: () => 'Searched the web',
  WebFetch: () => 'Read a web page',
  Agent: () => 'Started a helper agent',
  Task: () => 'Started a helper agent',
  Skill: (i) => `Used the ${String(i.skill || '').slice(0, 60)} skill`,
  SendMessage: () => 'Sent a message',
};
const stepName = ({ name, input }) => {
  const known = Object.hasOwn(STEP, name) && STEP[name](input || {});
  const mcp = String(name).match(/^mcp__(?:.*__)?([^_].*)$/);
  return clip(mask(cutEarly(known || `Used ${words(mcp ? mcp[1] : String(name))}`, MAX_STEP * 10)).replace(/\s+/g, ' '), MAX_STEP);
};

const isObject = (value) => Boolean(value) && typeof value === 'object';
const objectsIn = (list) => (Array.isArray(list) ? list.filter(isObject) : []);
const isText = (block) => block.type === 'text' && typeof block.text === 'string';
const textsOf = (content) => (typeof content === 'string' ? [content] : objectsIn(content).filter(isText).map((b) => b.text));

const REMINDER = { open: '<system-reminder>', close: '</system-reminder>' };
// The harness adds these to what the user sent. One that never closes, or holds another, hides the
// rest; an agent may only be naming the tag, so its own words after it stay.
const stripReminders = (text, byAgent = false) => {
  let kept = '';
  let from = 0;
  for (let open = text.indexOf(REMINDER.open); open !== -1; open = text.indexOf(REMINDER.open, from)) {
    kept += text.slice(from, open);
    const inner = open + REMINDER.open.length;
    const close = text.indexOf(REMINDER.close, inner);
    if (byAgent && close === -1) return kept + text.slice(open);
    if (close === -1 || (!byAgent && text.slice(inner, close).includes(REMINDER.open))) return kept;
    from = close + REMINDER.close.length;
  }
  return kept + text.slice(from);
};
const cleanText = (text, byAgent = false) => clip(mask(cutEarly(stripReminders(text, byAgent).replace(/<\/?pasted_content[^<>]*>/g, ''), MAX_TEXT)).trim());

const reportOf = (text, sender) => {
  const found = text.match(REPORT);
  if (found) return { from: found[1], status: found[2], text: cleanText(found[3]) };
  return sender ? { from: clip(cleanText(sender), 100), status: 'progress', text: cleanText(text) } : null;
};

const userEntry = (record, at) => {
  const peer = record.origin && record.origin.kind === 'peer';
  if (record.isSidechain || record.isCompactSummary || record.isVisibleInTranscriptOnly || (record.isMeta && !peer)) return null;
  if (peer) return { kind: 'report', at, ...reportOf(String(record.origin.body || ''), String(record.origin.name || 'another agent')) };
  const parts = textsOf(record.message.content).map((t) => stripReminders(t)).filter((t) => t.trim());
  if (INJECTED.test(parts[0] || '')) return null;
  const text = cleanText(parts.filter((t) => !INJECTED.test(t)).join('\n'));
  if (!text) return null;
  if (TASK_PROMPT.test(text)) return { kind: 'task', at };
  if (text.startsWith(DASHBOARD_PREFIX)) {
    const { files, ...sent } = splitAttachments(text.slice(DASHBOARD_PREFIX.length));
    return { kind: 'me', at, ...sent, ...(files.length ? { files } : {}) };
  }
  const report = reportOf(text);
  return report ? { kind: 'report', at, ...report } : { kind: 'me', at, text };
};

const askEntry = (block, at, answered) => ({
  kind: 'ask',
  at,
  answered: answered.has(block.id),
  questions: objectsIn(block.input && block.input.questions).map((q) => ({
    question: cleanText(String(q.question || '')),
    options: objectsIn(q.options).map((o) => clip(cleanText(String(o.label || '')), 200)),
  })),
});

const blockEntry = (block, at, answered) => {
  if (isText(block) && block.text.trim()) return { kind: 'agent', at, text: cleanText(block.text, true) };
  if (block.type !== 'tool_use') return null;
  return block.name === 'AskUserQuestion' ? askEntry(block, at, answered) : { kind: 'step', at, name: stepName(block) };
};

const foldSteps = (entries) => {
  const folded = [];
  for (const entry of entries) {
    const last = folded[folded.length - 1];
    if (last && last.kind === 'work' && !last.until) {
      if (entry.kind === 'step') last.steps.push(entry.name);
      last.end = entry.at;
      if (entry.kind === 'step') continue;
      last.until = true;
    }
    folded.push(entry.kind === 'step' ? { kind: 'work', at: entry.at, end: entry.at, steps: [entry.name] } : entry);
  }
  return folded.map(({ end, until, ...entry }) => (entry.kind === 'work' ? { ...entry, seconds: Math.max(0, Math.round((end - entry.at) / 1000)) } : entry));
};

const blocksOf = (record) => objectsIn(record.message.content);

const recordEntries = (record, answered) => {
  const at = Date.parse(record.timestamp) || 0;
  try {
    if (record.type === 'user') return [userEntry(record, at)].filter(Boolean);
    return record.type === 'assistant' && !record.isSidechain ? blocksOf(record).map((b) => blockEntry(b, at, answered)).filter(Boolean) : [];
  } catch {
    return [];
  }
};

// The file belongs to another program, so a record it writes differently is skipped, never fatal.
const toEntries = (records) => {
  const usable = objectsIn(records).filter((r) => isObject(r.message));
  const answered = new Set(usable.filter((r) => r.type === 'user').flatMap(blocksOf).filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id));
  return foldSteps(usable.flatMap((r) => recordEntries(r, answered)));
};

const readSlice = (file, start, length) => {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const buffer = Buffer.alloc(length);
    return buffer.subarray(0, fs.readSync(fd, buffer, 0, length, start)).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
};

const parseLines = (text) =>
  text.split('\n').flatMap((line) => {
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });

const cache = new Map();
const remember = (key, value) => {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  return value;
};

const readConversation = (file, { windows = WINDOWS } = {}) => {
  const { size, mtimeMs } = fs.lstatSync(file);
  const stamp = `${size}-${Math.round(mtimeMs)}`;
  const cached = cache.get(file);
  if (cached && cached.stamp === stamp) return cached.conversation;
  const read = (window) => {
    const start = Math.max(0, size - window);
    const text = readSlice(file, start, size - start);
    // The first line of a window is almost always cut in half.
    return { window, entries: toEntries(parseLines(start ? text.slice(text.indexOf('\n') + 1) : text)), cut: start > 0 };
  };
  const candidates = windows.slice(Math.max(0, windows.indexOf(cached && cached.window)));
  const found = candidates.reduce((best, window) => (best && (!best.cut || (best.entries.length >= ENOUGH_ENTRIES && best.entries.some((e) => e.kind === 'me' || e.kind === 'task'))) ? best : read(window)), null);
  const shown = { truncated: found.cut || found.entries.length > MAX_ENTRIES, entries: found.entries.slice(-MAX_ENTRIES) };
  // The file grows with every tool result, so its size says little about what the chat shows.
  const version = crypto.createHash('sha256').update(JSON.stringify(shown)).digest('base64url');
  const conversation = { ...shown, version };
  remember(file, { stamp, window: found.window, conversation });
  return conversation;
};

const ownFile = (file, projects) => {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.uid === process.getuid() && fs.realpathSync(file).startsWith(`${fs.realpathSync(projects)}${path.sep}`);
  } catch {
    return false;
  }
};

const liveSession = (claudeDir, agentPid) => {
  if (!PID.test(String(agentPid || ''))) return null;
  try {
    const session = JSON.parse(fs.readFileSync(path.join(claudeDir, 'sessions', `${agentPid}.json`), 'utf8'));
    return SESSION_ID.test(String(session.sessionId)) ? { id: session.sessionId, busy: session.status === 'busy' } : null;
  } catch {
    return null;
  }
};

const listDir = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

const titles = new Map();
const hasTitle = (file, title) => {
  const { ino, size } = fs.lstatSync(file);
  const key = `${file}:${ino}`;
  if (!titles.has(key)) {
    const found = [...readSlice(file, 0, Math.min(size, HEAD_BYTES)).matchAll(/"customTitle":("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]));
    // A session's first lines never change, but a file caught before its title was written must be read again.
    if (!found.length && size < HEAD_BYTES) return false;
    titles.set(key, found);
  }
  return titles.get(key).includes(title);
};

// The page never names a file: agentPid, title and workdir all come from tmux and the ledger.
const findTranscript = ({ claudeDir, agentPid, title, workdir }) => {
  const projects = path.join(claudeDir, 'projects');
  const session = liveSession(claudeDir, agentPid);
  if (session) {
    const file = listDir(projects).map((dir) => path.join(projects, dir, `${session.id}.jsonl`)).find((f) => ownFile(f, projects));
    if (file) return { file, busy: session.busy };
  }
  if (!title || !workdir) return null;
  const folder = path.join(projects, String(workdir).replace(/[^A-Za-z0-9]/g, '-'));
  const file = listDir(folder)
    .filter((name) => name.endsWith('.jsonl') && SESSION_ID.test(name.slice(0, -'.jsonl'.length)))
    .map((name) => path.join(folder, name))
    .filter((f) => ownFile(f, projects))
    .map((f) => ({ f, at: fs.lstatSync(f).mtimeMs }))
    .sort((a, b) => b.at - a.at)
    .find(({ f }) => hasTitle(f, title));
  return file ? { file: file.f, busy: false } : null;
};

module.exports = { claudeDirOf, findTranscript, readConversation, toEntries };
