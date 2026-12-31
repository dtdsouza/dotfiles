// Which agent (claude or codex) runs in a tmux pane. tmux names the leader of the foreground group,
// and a worker's leader is the `bash agentctl.sh _run` that started the agent, so ask the processes.
const fs = require('fs');
const { execFileSync } = require('child_process');
const { tmuxStrict } = require('./tmux.cjs');

const AGENT_COMMANDS = ['claude', 'codex'];
const SHELLS = ['bash', 'zsh', 'sh'];
const PANE_FORMAT =
  '#{pane_id}|#{window_id}|#{session_name}|#{pane_pid}|#{pane_current_command}|#{@agentctl-role}|#{@agentctl-profile}|#{@agentctl-task}|#{pane_tty}';

const PS_TIMEOUT_MS = 3000;

const readProcesses = () =>
  execFileSync('ps', ['-eo', 'tty=,pid=,ppid=,pgid=,tpgid=,etimes=,comm='], { encoding: 'utf8', timeout: PS_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] })
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields.length >= 7)
    .map(([tty, pid, ppid, pgid, tpgid, elapsed, comm]) => ({ tty, pid, ppid, foreground: pgid === tpgid, elapsedSeconds: Number(elapsed), comm }));

// Map<tty, [{ pid, comm }]> of foreground agents, leaving out an agent another agent started.
const foregroundAgents = (processes = readProcesses()) => {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const underAgent = (p) => {
    for (let parent = byPid.get(p.ppid); parent; parent = byPid.get(parent.ppid)) {
      if (AGENT_COMMANDS.includes(parent.comm) && parent.tty === p.tty) return true;
      if (parent.pid === parent.ppid) break;
    }
    return false;
  };
  const agents = processes.filter((p) => p.tty !== '?' && p.foreground && AGENT_COMMANDS.includes(p.comm) && !underAgent(p));
  return Map.groupBy(agents, (p) => p.tty);
};

const agentOn = (agents, tty) => {
  const found = agents.get(String(tty).replace(/^\/dev\//, '')) || [];
  return found.length === 1 ? found[0] : null;
};

const processToken = (pid) => {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ');
  return `${pid}:${stat[19]}`;
};

// A pane in a grouped session is listed once per session; the `jump-<pid>` views come and go.
const isView = (pane) => /^jump-\d+$/.test(pane.session);
const oncePerPane = (panes) => {
  const sorted = [...panes].sort((a, b) => Number(isView(a)) - Number(isView(b)));
  return sorted.filter((p, index) => sorted.findIndex((other) => other.id === p.id) === index);
};

const observe = (pane, readAgents) => {
  if (!pane.tty || ![...AGENT_COMMANDS, ...SHELLS].includes(pane.rawCommand)) return pane;
  try {
    const agent = agentOn(readAgents(), pane.tty);
    return agent ? { ...pane, command: agent.comm, processToken: processToken(agent.pid) } : pane;
  } catch {
    return { ...pane, observationError: true };
  }
};

const agentPanes = () => {
  let agents = null;
  const readAgents = () => (agents ||= foregroundAgents());
  const panes = tmuxStrict(['list-panes', '-a', '-F', PANE_FORMAT])
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id, windowId, session, pid, command, role, profile, task, tty] = line.split('|');
      return { id, windowId, session, pid, command, rawCommand: command, role, profile, task, tty, processToken: '', observationError: false };
    });
  return oncePerPane(panes).map((pane) => observe(pane, readAgents));
};

module.exports = { AGENT_COMMANDS, readProcesses, foregroundAgents, agentOn, agentPanes };
