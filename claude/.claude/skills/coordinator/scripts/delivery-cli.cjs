#!/usr/bin/env node
// Invoked only by agentctl. The caller names the receiving profile's ledger; no other ledger is read.
// Usage: delivery-cli.cjs send <state-dir> <profile> <coordinator|task-id> <text>|--file <path> [--id <key>]
//        delivery-cli.cjs peer <state-dir> <profile> <pane-id> <from-profile> <text>|--file <path> [--id <key>]
//        delivery-cli.cjs status|retry|schedule <state-dir>
//        delivery-cli.cjs resolve <state-dir> <target> <id> submitted|discarded
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const transport = require('./delivery.cjs');
const { AGENT_COMMANDS, agentPanes } = require('./agents.cjs');

const RETRY_SECONDS = Number(process.env.AGENTCTL_DELIVERY_RETRY_SECONDS) || 10;
const RETRY_LIMIT = 8640;
const MAX_PEER_CHARS = 4000;
const DELIVERED = ['accepted', 'queued'];
const SETTLED = [...DELIVERED, 'failed', 'uncertain'];
const EXIT_NOT_DELIVERED = 3;
const EXIT_NO_COORDINATOR = 4;

class NoCoordinator extends Error {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

const only = (panes, target) => {
  if (panes.length !== 1) throw Error(`Target ${target} closed, untagged or ambiguous; nothing sent`);
  const [pane] = panes;
  if (!AGENT_COMMANDS.includes(pane.command)) throw Error(`Target ${target} is not running Claude or Codex; nothing sent`);
  return transport.withProfile(pane);
};

const resolveCoordinator = (panes, profile) => {
  const found = panes.filter((p) => p.profile === profile && p.role === 'coordinator');
  if (!found.length) throw new NoCoordinator(`The ${profile} coordinator is not running; nothing sent`);
  return only(found, 'coordinator');
};

const resolveTask = (panes, stateDir, profile, id) => {
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(id)) throw Error('Invalid task id');
  const meta = readJson(path.join(stateDir, 'tasks', id, 'meta.json'));
  if (meta.profile !== profile || meta.id !== id) throw Error(`Task is not a ${profile} worker`);
  const pane = only(panes.filter((p) => p.profile === profile && p.task === id && !p.role), id);
  if (pane.command !== (meta.harness || 'claude')) throw Error(`Target ${id} does not run ${meta.harness}; nothing sent`);
  return pane;
};

const resolve = (stateDir, profile, target) =>
  target === 'coordinator' ? resolveCoordinator(agentPanes(), profile) : resolveTask(agentPanes(), stateDir, profile, target);

const entries = (stateDir) =>
  transport.queueFolders(stateDir).flatMap((dir) =>
    fs
      .readdirSync(dir)
      .filter((file) => file.endsWith('.json'))
      .map((file) => readJson(path.join(dir, file))),
  );

const unsettled = (stateDir) => entries(stateDir).filter((entry) => !SETTLED.includes(entry.status));

const schedule = (stateDir) => {
  const base = path.join(stateDir, 'delivery');
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  spawn('flock', ['-w', '2', path.join(base, 'retry.lock'), process.execPath, __filename, 'retry', stateDir], { detached: true, stdio: 'ignore' }).unref();
};

const retry = async (stateDir) => {
  for (let tick = 0; tick < RETRY_LIMIT; tick++) {
    const pending = unsettled(stateDir);
    if (!pending.length) return;
    const targets = new Map(pending.map((entry) => [transport.folder(stateDir, entry.pane), entry.pane]));
    for (const pane of targets.values()) await transport.drain({ stateDir, pane });
    await sleep(RETRY_SECONDS * 1000);
  }
};

const readMessage = (args) => {
  const fromFile = args[0] === '--file';
  const text = fromFile ? fs.readFileSync(args[1], 'utf8') : args[0];
  const rest = args.slice(fromFile ? 2 : 1);
  if (typeof text !== 'string') throw Error('Message text or --file is required');
  if (rest.length && (rest[0] !== '--id' || !rest[1] || rest.length !== 2)) throw Error('Expected --id <id>');
  return { text, id: rest[1] };
};

// One line, so nothing inside the text can look like a line of its own from the dashboard or the user.
const peerPayload = (from, text) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) throw Error('The message is empty');
  if (flat.length > MAX_PEER_CHARS) throw Error(`The message is longer than ${MAX_PEER_CHARS} characters; send a file path instead`);
  return `[from the ${from} coordinator] ${flat}`;
};

const deliver = async ({ stateDir, pane, payload, id, target }) => {
  const result = await transport.deliver({ stateDir, pane, text: payload, id });
  console.log(JSON.stringify({ status: result.status, id: result.id, target, reason: result.reason, receipt: result.receipt }));
  if (unsettled(stateDir).length) schedule(stateDir);
  if (['failed', 'uncertain'].includes(result.status)) process.exitCode = EXIT_NOT_DELIVERED;
};

const send = async (stateDir, [profile, target, ...message]) => {
  const { text, id } = readMessage(message);
  const pane = resolve(stateDir, profile, target);
  const payload = `[via agentctl] ${text}`;
  await deliver({ stateDir, pane, payload, target, id: id || crypto.createHash('sha256').update(JSON.stringify([target, payload])).digest('hex') });
};

const peer = async (stateDir, [profile, paneId, from, ...message]) => {
  const { text, id } = readMessage(message);
  const target = `the ${profile} coordinator`;
  const pane = only(agentPanes().filter((p) => p.id === paneId), target);
  if (pane.profile !== profile || pane.task) throw Error(`${paneId} is not ${target}; nothing sent`);
  await deliver({ stateDir, pane, payload: peerPayload(from, text), target, id: id || crypto.randomUUID() });
};

const status = (stateDir) => {
  const rows = entries(stateDir)
    .sort((a, b) => a.order.localeCompare(b.order))
    .map(({ id, status: state, reason, createdAt, updatedAt, pane }) => ({ id, status: state, reason, createdAt, updatedAt, target: pane.role || pane.task || pane.id, harness: pane.command }));
  console.log(JSON.stringify(rows, null, 2));
};

const resolveReceipt = async (stateDir, [target, id, outcome]) => {
  const result = await transport.resolveReceipt({ stateDir, target, id, outcome });
  console.log(JSON.stringify({ status: result.status, id: result.id, target, resolution: result.resolution, receipt: result.receipt }));
  schedule(stateDir);
};

const COMMANDS = { send, peer, status, retry, schedule, resolve: resolveReceipt };

const main = async ([mode, stateDir, ...args] = process.argv.slice(2)) => {
  const command = COMMANDS[mode];
  if (!command || !stateDir) throw Error('Usage: send|peer|status|retry|schedule|resolve <state-dir> ...');
  await command(stateDir, args);
};

if (require.main === module) {
  main().catch((error) => {
    console.error(`agentctl delivery: ${error.message}`);
    process.exitCode = error instanceof NoCoordinator ? EXIT_NO_COORDINATOR : 1;
  });
}
module.exports = { main, resolve, schedule, entries, peerPayload };
