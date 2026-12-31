const { execFileSync } = require('child_process');

const tmuxArgs = (args) => (process.env.COORDINATOR_TMUX_SOCKET ? ['-L', process.env.COORDINATOR_TMUX_SOCKET, ...args] : args);
// Calls block the whole dashboard, so a tmux that hangs is given up on.
const TIMEOUT_MS = 3000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const tmuxStrict = (args) => execFileSync('tmux', tmuxArgs(args), { encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, stdio: ['ignore', 'pipe', 'pipe'] });
const timedOut = (err) => err.code === 'ETIMEDOUT';
const tmux = (args) => {
  try {
    return tmuxStrict(args);
  } catch {
    return '';
  }
};

module.exports = { tmux, tmuxStrict, timedOut };
