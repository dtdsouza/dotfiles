// The visible text of many panes for the price of one tmux call.
const crypto = require('crypto');
const { tmux, tmuxStrict, timedOut } = require('./tmux.cjs');

const captureArgs = (id) => ['capture-pane', '-p', '-t', id];

// Returns Map<pane id, text>. tmux stops at the first pane that is gone, so then each is asked alone.
const captureAll = (ids) => {
  if (!ids.length) return new Map();
  const marker = `end-${crypto.randomBytes(12).toString('hex')}`;
  try {
    const texts = tmuxStrict(ids.flatMap((id, i) => [...(i ? [';', 'display-message', '-p', marker, ';'] : []), ...captureArgs(id)])).split(`${marker}\n`);
    if (texts.length === ids.length) return new Map(ids.map((id, i) => [id, texts[i]]));
  } catch (err) {
    if (timedOut(err)) throw err;
  }
  return new Map(ids.map((id) => [id, tmux(captureArgs(id))]));
};

module.exports = { captureAll };
