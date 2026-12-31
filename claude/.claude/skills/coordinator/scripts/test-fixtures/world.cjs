// A throwaway world for the two-account tests: temp HOME, ledgers, fake agents on PATH and a private
// tmux server. Nothing here can reach the real sessions, ledgers or logins.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const SCRIPTS = path.join(__dirname, '..');
const AGENTCTL = path.join(SCRIPTS, 'agentctl.sh');
const SETUP = path.join(SCRIPTS, 'personal-setup.sh');
// What a careless shell or an old tmux server could carry into a launch.
const HOSTILE = {
  ANTHROPIC_API_KEY: 'probe-key',
  ANTHROPIC_AUTH_TOKEN: 'probe-token',
  ANTHROPIC_CUSTOM_HEADERS: 'x: y',
  CLAUDE_CODE_OAUTH_TOKEN: 'probe-oauth',
  CLAUDE_CODE_USE_BEDROCK: '1',
};
const PRIVATE_VARS = /^(ANTHROPIC_|CLAUDE|AGENT_PROFILE|AGENTCTL_|COORDINATOR_|TMUX)/;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (check, ms = 8000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const value = await check();
    if (value) return value;
    await sleep(50);
  }
  return null;
};

const CODEX_PROFILE = (work, twismRoot) =>
  [
    '# a comment to keep',
    'AGENTCTL_LABEL=Personal',
    `COORDINATOR_STATE_DIR=${work}/.claude/coordinator`,
    `COORDINATOR_DEFAULT_REPO=${work}`,
    'AGENTCTL_SESSION=personal',
    'AGENTCTL_HARNESS=codex',
    'AGENTCTL_ALLOWED_HARNESSES=codex',
    'AGENTCTL_MODEL=gpt-6.1-sol',
    'AGENTCTL_COORDINATOR_MODEL=gpt-6.1-sol',
    `AGENTCTL_DENY_ROOTS=${twismRoot}`,
    "AGENTCTL_KEEP_ENV='^(HOME|PATH|TERM|TMUX|TMUX_PANE|FAKE_OUT|AGENT_PROFILE|AGENTCTL_[A-Z_]+|COORDINATOR_[A-Z_]+)$'",
    '',
  ].join('\n');

const roots = [];
process.on('exit', () => roots.forEach((root) => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })));

const makeWorld = ({ harness = 'claude' } = {}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'two-claudes-')));
  roots.push(root);
  const home = path.join(root, 'home');
  const out = path.join(root, 'out');
  const bin = path.join(home, '.local', 'bin');
  const work = path.join(home, 'workspace', 'github');
  const twismRoot = path.join(home, 'workspace', 'twism');
  const twismRepo = path.join(twismRoot, 'platform', 'monorepo');
  const twismState = path.join(twismRepo, '.claude', 'coordinator');
  const personalState = path.join(work, '.claude', 'coordinator');
  const profiles = path.join(home, '.config', 'agentctl', 'profiles');
  for (const dir of [out, bin, twismState, personalState, profiles, path.join(home, '.claude')]) fs.mkdirSync(dir, { recursive: true });
  for (const flavor of ['claude', 'codex']) {
    fs.writeFileSync(path.join(bin, flavor), `#!/bin/bash\nexec "${process.execPath}" "${path.join(__dirname, 'fake-agent.cjs')}" ${flavor} "$@"\n`, { mode: 0o755 });
  }
  const profileFile = path.join(profiles, 'personal.env');
  fs.writeFileSync(profileFile, CODEX_PROFILE(work, twismRoot));

  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !PRIVATE_VARS.test(name)));
  const socket = path.join(root, 'tmux.sock');
  const env = { ...clean, HOME: home, PATH: `${bin}:${process.env.PATH}`, FAKE_OUT: out, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_STATE_HOME: path.join(home, '.local', 'state'), AGENTCTL_DELIVERY_RETRY_SECONDS: '1', TMUX: `${socket},0,0`, SHELL: '/bin/bash' };
  const setup = (...args) => spawnSync('bash', [SETUP, ...args], { encoding: 'utf8', env });
  if (harness === 'claude') {
    setup('install');
    setup('use', 'claude');
  }

  const tmux = (...args) => execFileSync('tmux', ['-S', socket, ...args], { encoding: 'utf8', env }).trim();
  const startServer = (serverEnv = {}) => {
    const start = { ...env, ...serverEnv };
    delete start.TMUX;
    execFileSync('tmux', ['-S', socket, '-f', '/dev/null', 'new-session', '-d', '-s', 'twism', '-x', '120', '-y', '40', '-n', 'scratch', 'sleep 600'], { env: start });
    tmux('new-session', '-d', '-s', 'personal', '-x', '120', '-y', '40', '-n', 'scratch', 'sleep 600');
  };
  const agentctl = (args, extra = {}) => spawnSync('bash', [AGENTCTL, ...args], { encoding: 'utf8', env: { ...env, ...extra }, timeout: 30000 });
  const file = (pane, kind) => path.join(out, `${pane}.${kind}`);
  const started = (pane) => waitFor(() => fs.existsSync(file(pane, 'start')) && JSON.parse(fs.readFileSync(file(pane, 'start'), 'utf8')));
  const startCoordinator = async (profile, extraArgs = '') => {
    const pane = tmux('new-window', '-d', '-P', '-F', '#{pane_id}', '-t', `${profile}:`, '-n', 'scratch2', `bash ${AGENTCTL} --profile ${profile} coordinator ${extraArgs}`);
    return { pane, start: await started(pane) };
  };
  const brief = path.join(root, 'brief.md');
  fs.writeFileSync(brief, '# Goal\n\nProbe.\n');
  const taskMeta = (stateDir, id) => JSON.parse(fs.readFileSync(path.join(stateDir, 'tasks', id, 'meta.json'), 'utf8'));
  const spawnTask = async (profile, id, extra = []) => {
    const stateDir = profile === 'personal' ? personalState : twismState;
    const cwd = profile === 'personal' ? work : twismRepo;
    const result = agentctl(['--profile', profile, 'spawn', '--name', id, '--brief', brief, '--coordinator', 'coordinator', '--cwd', cwd, '--session', profile, ...extra]);
    if (result.status !== 0) throw Error(result.stderr);
    const pane = taskMeta(stateDir, id).paneId;
    return { pane, start: await started(pane) };
  };
  // Runs a command the way an agent's shell tool does: as a child of the agent in that tab.
  const runIn = async (pane, command, extraEnv = {}) => {
    fs.rmSync(file(pane, 'ran'), { force: true });
    fs.writeFileSync(`${file(pane, 'run')}.tmp`, JSON.stringify({ command, extraEnv }));
    fs.renameSync(`${file(pane, 'run')}.tmp`, file(pane, 'run'));
    return waitFor(() => fs.existsSync(file(pane, 'ran')) && JSON.parse(fs.readFileSync(file(pane, 'ran'), 'utf8')), 25000);
  };
  const submitted = (pane) => (fs.existsSync(file(pane, 'submitted')) ? fs.readFileSync(file(pane, 'submitted'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const screen = (pane) => tmux('capture-pane', '-p', '-t', pane);
  const setMode = async (pane, mode) => {
    fs.writeFileSync(file(pane, 'mode'), mode);
    await sleep(150);
  };
  const stop = () => {
    try {
      tmux('kill-server');
    } catch {}
  };
  return { root, home, out, bin, work, twismRoot, twismRepo, twismState, personalState, profileFile, env, setup, tmux, startServer, agentctl, file, started, startCoordinator, taskMeta, spawnTask, runIn, submitted, screen, setMode, stop, brief };
};

module.exports = { AGENTCTL, SCRIPTS, HOSTILE, makeWorld, waitFor, sleep };
