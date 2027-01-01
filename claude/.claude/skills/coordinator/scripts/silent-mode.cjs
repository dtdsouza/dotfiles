// Silent mode is one file: while it exists the sound hooks stay quiet (bell.sh, and the same check
// in ~/.claude/settings.json) and tmux passes no bell on. Tabs still get their bell mark.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { tmux } = require('./tmux.cjs');

const BELL_ACTIONS = ['any', 'none', 'current', 'other'];
const DEFAULT_BELL = 'any';

const silentFile = () => path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'agentctl', 'silent');

const validBell = (text) => (BELL_ACTIONS.includes(text.trim()) ? text.trim() : DEFAULT_BELL);
const setBell = (action) => tmux(['set-option', '-g', 'bell-action', action]);

// The file holds the tmux bell-action to bring back.
const createSilentMode = (file = silentFile()) => {
  const isOn = () => fs.existsSync(file);
  const turnOn = () => {
    if (!isOn()) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, validBell(tmux(['show-options', '-gv', 'bell-action'])), { mode: 0o600 });
    }
    setBell('none');
  };
  const turnOff = () => {
    if (!isOn()) return;
    const bell = validBell(fs.readFileSync(file, 'utf8'));
    fs.rmSync(file, { force: true });
    setBell(bell);
  };
  return {
    isOn,
    set: (on) => (on ? turnOn() : turnOff()),
    // A new tmux server starts with its own bell again.
    reapply: () => { if (isOn()) setBell('none'); },
  };
};

module.exports = { createSilentMode };
