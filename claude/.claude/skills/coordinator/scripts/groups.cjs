#!/usr/bin/env node
// Usage: groups.cjs <ls|new|sub|set|epic|members> <state-dir> <profile> <profile-label> [args]   (agentctl.sh group ...)
// Which initiative (group) a task belongs to, and which piece of it (subgroup, normally the Jira
// ticket). Only explicit choices are stored (meta.group, meta.subgroup, meta.epic, groups.json,
// subgroups.json, epics.json); the rest is worked out on every read, so a new rule also
// groups old tasks and no backfill ever rewrites the ledger.
const fs = require('fs');
const path = require('path');
const { PRIMARY_PROFILE } = require('./profiles.cjs');
const { ticketsOf } = require('./dashboard-jira.cjs');

const SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/;
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const JIRA_KEY = /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/;
const REPO_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const MAX_LABEL = 60;
const MAX_BYTES = 256 * 1024;
const REVIEW_TASK = /^review-/;
const REVIEWS = { group: 'mr-reviews', label: 'MR reviews' };
const UNSORTED = { group: 'unsorted', label: 'Unsorted' };
const RESERVED = [REVIEWS.group, UNSORTED.group];
const REGISTRY_FILE = 'groups.json';
const EPICS_FILE = 'epics.json';
const SUBGROUPS_FILE = 'subgroups.json';
const STATUSES = ['review', 'blocked', 'working', 'done'];

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const own = (record, key) => (Object.hasOwn(record, key) ? record[key] : undefined);

const isLabel = (value) => typeof value === 'string' && Boolean(value.trim()) && value.length <= MAX_LABEL;
const isSubgroup = (id) => typeof id === 'string' && (JIRA_KEY.test(id) || SLUG.test(id));

const groupProblem = (slug, entry) => {
  if (!SLUG.test(slug) || RESERVED.includes(slug)) return 'the id must be short kebab-case and not reserved';
  if (!isRecord(entry) || !isLabel(entry.label)) return `needs a label of at most ${MAX_LABEL} characters`;
  if (entry.epic !== undefined && !JIRA_KEY.test(String(entry.epic))) return 'epic must be a Jira key';
  if (entry.color !== undefined && !(Number.isInteger(entry.color) && entry.color >= 0 && entry.color <= 359)) return 'color must be a hue from 0 to 359';
  const lists = [entry.prefixes ?? [], entry.repos ?? []];
  if (!lists.every(Array.isArray)) return 'prefixes and repos must be lists';
  if (!lists[0].every((p) => SLUG.test(String(p)))) return 'a prefix must be kebab-case';
  if (!lists[1].every((r) => REPO_PATH.test(String(r)) && !String(r).split('/').some((part) => /^\.+$/.test(part)))) return 'a repo must be a relative path like tools/shop';
  return '';
};

const cleanGroup = ({ label, epic, color, prefixes = [], repos = [] }) => ({
  label: label.trim(),
  ...(epic === undefined ? {} : { epic }),
  ...(color === undefined ? {} : { color }),
  prefixes,
  repos,
});

const readRecord = (file) => {
  const name = path.basename(file);
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    return error.code === 'ENOENT' ? { value: {} } : { value: {}, warning: `${name}: cannot be read` };
  }
  if (stat.uid !== process.getuid() || stat.mode & 0o022) return { value: {}, warning: `${name}: must be yours and not writable by others` };
  if (stat.size > MAX_BYTES) return { value: {}, warning: `${name}: too large` };
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isRecord(value) ? { value } : { value: {}, warning: `${name}: must be a JSON object` };
  } catch {
    return { value: {}, warning: `${name}: not valid JSON` };
  }
};

const readGroups = (stateDir) => {
  const registry = readRecord(path.join(stateDir, REGISTRY_FILE));
  const cache = readRecord(path.join(stateDir, EPICS_FILE));
  const names = readRecord(path.join(stateDir, SUBGROUPS_FILE));
  const checked = Object.entries(registry.value).map(([slug, entry]) => ({ slug, entry, problem: groupProblem(slug, entry) }));
  return {
    groups: Object.fromEntries(checked.filter((c) => !c.problem).map((c) => [c.slug, cleanGroup(c.entry)])),
    epics: Object.fromEntries(Object.entries(cache.value).filter(([ticket, epic]) => JIRA_KEY.test(ticket) && (epic === null || JIRA_KEY.test(String(epic))))),
    subgroups: Object.fromEntries(Object.entries(names.value).filter(([id, label]) => isSubgroup(id) && isLabel(label))),
    warnings: [registry.warning, cache.warning, names.warning, ...checked.filter((c) => c.problem).map((c) => `${REGISTRY_FILE}: ${JSON.stringify(c.slug)}: ${c.problem}`)].filter(Boolean),
  };
};

const hasSegments = (dir, repo) => `${dir || ''}/`.includes(`/${repo}/`);

const longestPrefix = (id, groups) =>
  Object.entries(groups)
    .flatMap(([slug, g]) => (g.prefixes || []).map((prefix) => ({ slug, prefix })))
    .filter(({ prefix }) => id === prefix || id.startsWith(`${prefix}-`))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];

const nameOf = (id, subgroups) => (JIRA_KEY.test(id) ? [id, own(subgroups, id)].filter(Boolean).join(' ') : own(subgroups, id) || id);

const matchGroup = (meta, { groups, epics, subgroups = {}, profile, profileLabel }) => {
  const id = String(meta.id || '');
  const tickets = ticketsOf(meta, profile);
  const epic = JIRA_KEY.test(String(meta.epic)) ? meta.epic : tickets.map((t) => own(epics, t)).find(Boolean);
  const found = (slug, source, confirmed = true) => ({ group: slug, label: groups[slug].label, color: groups[slug].color, source, confirmed, epic: groups[slug].epic || epic });
  const plain = ({ group, label }, source) => ({ group, label, color: undefined, source, confirmed: true, epic });

  if (own(groups, String(meta.group))) return found(meta.group, 'explicit');
  if (REVIEW_TASK.test(id)) return plain(REVIEWS, 'system');
  const slugOfEpic = (key) => Object.keys(groups).find((slug) => groups[slug].epic === key);
  if (epic) return slugOfEpic(epic) ? found(slugOfEpic(epic), 'epic') : plain({ group: epic.toLowerCase(), label: epic }, 'epic');
  // A task can carry the epic itself as its ticket.
  const direct = tickets.find(slugOfEpic);
  if (direct) return found(slugOfEpic(direct), 'epic');
  if (tickets.length) return plain({ group: tickets[0].toLowerCase(), label: nameOf(tickets[0], subgroups) }, 'ticket');
  const byRepo = Object.keys(groups).find((slug) => (groups[slug].repos || []).some((r) => hasSegments(meta.repo, r) || hasSegments(meta.workdir, r)));
  if (byRepo) return found(byRepo, 'repo');
  const byPrefix = longestPrefix(id, groups);
  if (byPrefix) return found(byPrefix.slug, 'prefix', false);
  return profile === PRIMARY_PROFILE ? plain(UNSORTED, 'none') : plain({ group: profile, label: profileLabel || profile }, 'profile');
};

const subgroupOf = (meta, found, { epics, profile }) => {
  if (found.source === 'system') return '';
  if (isSubgroup(meta.subgroup)) return meta.subgroup;
  if (!['explicit', 'epic'].includes(found.source)) return '';
  const tickets = ticketsOf(meta, profile).filter((t) => t !== found.epic);
  return tickets.find((t) => found.epic && own(epics, t) === found.epic) || tickets[0] || '';
};

const resolveGroup = (meta, context) => {
  const found = matchGroup(meta, context);
  const subgroup = subgroupOf(meta, found, context);
  return { ...found, subgroup, subgroupLabel: subgroup && nameOf(subgroup, context.subgroups || {}) };
};

const urgency = ({ counts }) => counts.review * 100 + counts.blocked * 50 + counts.working * 10;

const groupTasks = (items) =>
  [...new Set(items.map((a) => a.groupId))]
    .map((id) => {
      const mine = items.filter((a) => a.groupId === id);
      return { id, label: mine[0].groupLabel, color: mine[0].groupColor, counts: Object.fromEntries(STATUSES.map((s) => [s, mine.filter((a) => a.status === s).length])) };
    })
    .sort((a, b) => urgency(b) - urgency(a) || a.label.localeCompare(b.label));

// Newest first, but agents active in the same ten minutes keep one order: they take turns every few
// seconds, and a list that jumps is hard to read and has to be sent again.
const RECENCY_STEP_SECONDS = 600;
const step = (a) => Math.floor(a.updated / RECENCY_STEP_SECONDS);
const isLive = (a) => a.win !== '-';
const byRecency = (a, b) => step(b) - step(a) || Number(isLive(b)) - Number(isLive(a)) || (isLive(a) ? 0 : b.updated - a.updated) || String(a.id).localeCompare(String(b.id));

// A group's tasks: those directly in it, and one entry per subgroup with its own tasks.
const subgroupsOf = (items) => ({
  loose: items.filter((a) => !a.subgroupId),
  subs: [...new Set(items.map((a) => a.subgroupId).filter(Boolean))].map((id) => {
    const mine = items.filter((a) => a.subgroupId === id);
    return { id, label: mine[0].subgroupLabel, items: mine };
  }),
});

const fail = (message) => {
  throw new Error(message);
};

const writeJson = (file, value) => {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
};

const updateRecord = (file, change) => {
  const { value, warning } = readRecord(file);
  if (warning) fail(`${warning}; fix it first, nothing was written`);
  writeJson(file, change(value));
};

const readMetas = (stateDir) => {
  const dir = path.join(stateDir, 'tasks');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((id) => {
    try {
      return [JSON.parse(fs.readFileSync(path.join(dir, id, 'meta.json'), 'utf8'))];
    } catch {
      return [];
    }
  });
};

const jiraKey = (value) => {
  const key = String(value || '').toUpperCase();
  return JIRA_KEY.test(key) ? key : fail(`not a Jira key: ${value || '(empty)'}`);
};

const NEW_OPTIONS = {
  '--label': (g, v) => ({ ...g, label: v }),
  '--epic': (g, v) => ({ ...g, epic: jiraKey(v) }),
  '--color': (g, v) => ({ ...g, color: Number(v) }),
  '--prefix': (g, v) => ({ ...g, prefixes: [...g.prefixes, v] }),
  '--repo': (g, v) => ({ ...g, repos: [...g.repos, v] }),
};

const parseNew = (args, group = { prefixes: [], repos: [] }) => {
  if (!args.length) return group;
  const [flag, value, ...rest] = args;
  const apply = own(NEW_OPTIONS, flag);
  if (!apply || value === undefined) fail(`unknown or empty option: ${flag}`);
  return parseNew(rest, apply(group, value));
};

const subgroupId = (value, subgroups) => {
  const key = String(value || '').toUpperCase();
  if (JIRA_KEY.test(key)) return key;
  return own(subgroups, String(value)) ? value : fail(`no subgroup '${value || ''}'; use a Jira key, or create it with: group sub <id> --label "..."`);
};

const COMMANDS = {
  new: ({ stateDir }, [slug = '', ...args]) => {
    const group = parseNew(args);
    const problem = groupProblem(slug, group);
    if (problem) fail(`group ${slug || '(no id)'}: ${problem}`);
    updateRecord(path.join(stateDir, REGISTRY_FILE), (groups) => ({ ...groups, [slug]: cleanGroup(group) }));
    return `group ${slug}: ${group.label}`;
  },
  sub: ({ stateDir }, [id = '', flag, label]) => {
    const key = JIRA_KEY.test(id.toUpperCase()) ? id.toUpperCase() : id;
    if (!isSubgroup(key)) fail(`subgroup ${id || '(no id)'}: the id must be a Jira key or short kebab-case`);
    if (flag !== '--label' || !isLabel(label)) fail(`subgroup ${key}: needs --label with at most ${MAX_LABEL} characters`);
    updateRecord(path.join(stateDir, SUBGROUPS_FILE), (names) => ({ ...names, [key]: label.trim() }));
    return `subgroup ${key}: ${label.trim()}`;
  },
  set: ({ stateDir, groups, subgroups }, [id = '', slug = '', flag, sub]) => {
    const file = path.join(stateDir, 'tasks', id, 'meta.json');
    if (!TASK_ID.test(id) || !fs.existsSync(file)) fail(`no task '${id}'`);
    if (slug !== 'auto' && !own(groups, slug)) fail(`no group '${slug}'; create it with: group new ${slug || '<id>'} --label "..."`);
    if (flag !== undefined && (flag !== '--sub' || slug === 'auto')) fail('usage: group set <task-id> <group> [--sub <TICKET|id>] | group set <task-id> auto');
    const subgroup = flag ? subgroupId(sub, subgroups) : '';
    const { group: _group, subgroup: _subgroup, ...meta } = JSON.parse(fs.readFileSync(file, 'utf8'));
    writeJson(file, slug === 'auto' ? meta : { ...meta, group: slug, ...(subgroup ? { subgroup } : {}) });
    return `${id} -> ${slug}${subgroup ? ` / ${subgroup}` : ''}`;
  },
  epic: ({ stateDir }, [ticket, epic]) => {
    const key = jiraKey(ticket);
    const value = epic === 'none' ? null : jiraKey(epic);
    updateRecord(path.join(stateDir, EPICS_FILE), (epics) => ({ ...epics, [key]: value }));
    return `${key} -> ${value || 'no epic'}`;
  },
  check: ({ groups }, [slug]) => (own(groups, slug) ? '' : fail(`no group '${slug}'; create it with: group new ${slug} --label "..."`)),
  'check-sub': ({ subgroups }, [id]) => subgroupId(id, subgroups),
  members: ({ resolve, metas }, [slug]) => metas().filter((m) => resolve(m).group === slug).map((m) => m.id).join('\n'),
  ls: ({ groups, resolve, metas }) => {
    const active = metas().filter((m) => !m.archivedAt).map(resolve);
    const labels = { ...Object.fromEntries(Object.entries(groups).map(([slug, g]) => [slug, g.label])), ...Object.fromEntries(active.map((g) => [g.group, g.label])) };
    const row = (slug, label, count) => `${slug.padEnd(32)} ${label.padEnd(36)} ${count}`;
    const lines = ([slug, label]) => {
      const mine = active.filter((g) => g.group === slug);
      const subs = [...new Set(mine.map((g) => g.subgroup).filter(Boolean))].map((id) => mine.filter((g) => g.subgroup === id));
      return [row(slug, label, mine.length), ...subs.map((same) => row(`  ${same[0].subgroup}`, same[0].subgroupLabel, same.length))];
    };
    return [row('GROUP', 'LABEL', 'ACTIVE'), ...Object.entries(labels).flatMap(lines)].join('\n');
  },
};

const main = ([command, stateDir, profile, profileLabel, ...args]) => {
  const run = own(COMMANDS, String(command));
  if (!run || !stateDir) fail('usage: group ls | new <id> --label <text> [--epic KEY] [--prefix p] [--repo path] [--color 0-359] | sub <TICKET|id> --label <text> | set <task-id> <group|auto> [--sub <TICKET|id>] | epic <TICKET> <EPIC|none>');
  const { groups, epics, subgroups, warnings } = readGroups(stateDir);
  warnings.forEach((w) => console.error(`agentctl: warning: ${w}`));
  const resolve = (meta) => resolveGroup(meta, { groups, epics, subgroups, profile, profileLabel });
  const output = run({ stateDir, groups, subgroups, resolve, metas: () => readMetas(stateDir) }, args);
  if (output) console.log(output);
};

module.exports = { byRecency, readGroups, resolveGroup, groupTasks, subgroupsOf };

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`agentctl: ${error.message}`);
    process.exit(1);
  }
}
