// Reads each agent's input box from a tmux capture. Everything unclear is `blocked` or `draft`, so a
// wrong reading delays a message and never types over a person's words or answers a dialog.
const stripCodes = (text) => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
const squash = (text) => text.replace(/\s+/g, '');

const DIALOG_START = /^\s*(?:Would you like to|Do you trust|Do you want to|Press enter to continue|enter\/esc confirm|approval required)/i;

const codexView = (raw) => {
  const all = raw.split('\n');
  const plain = all.map(stripCodes);
  // Codex puts the active prompt at column zero; continuation text starts two columns later. Never
  // interpret a quoted prompt marker as a new composer.
  const footer = plain.findLastIndex((line) => /^  (?:GPT-|gpt-)/.test(line));
  const end = footer < 0 ? plain.length : footer;
  const index = plain.slice(0, end).findLastIndex((line) => /^›(?:\s|$)/.test(line));
  const outside = plain.filter((_, i) => index < 0 || i < index || i >= end).slice(-30);
  const dialog = outside.some((line) => DIALOG_START.test(line)) || (index >= 0 && /^›\s*\d+\./.test(plain[index]));
  if (dialog) return { kind: 'blocked', reason: 'dialog' };
  if (index < 0 || footer < 0) return { kind: 'blocked', reason: 'unrecognized' };
  const content = plain[index].replace(/^›\s?/, '').trimEnd();
  const continuation = plain
    .slice(index + 1, footer)
    .map((line) => line.trim())
    .filter(Boolean);
  const body = [content, ...continuation].filter(Boolean).join(' ');
  const after = all[index].slice(all[index].indexOf('›') + 1);
  const ghost =
    /\x1b\[(?:[0-9;]*;)?2m/.test(after) &&
    /^(Ask Codex to do anything|Find and fix a bug in @filename|Explain this codebase|Implement \{feature\}|Write tests for @filename)$/.test(content);
  const busy = /esc to interrupt|tab to queue/i.test(plain.slice(Math.max(0, index - 12)).join('\n'));
  const empty = (!content || ghost) && !continuation.length;
  return { kind: empty ? (busy ? 'busy' : 'idle') : 'draft', content, body, busy };
};

const codexOwns = (view, text) => {
  if (view.kind !== 'draft') return false;
  if (/^\[Pasted Content \d+ chars\]$/.test(view.content)) {
    if (view.body !== view.content) return false;
    const count = Number(view.content.match(/\d+/)[0]);
    return count === Buffer.byteLength(text, 'utf8') || count === Array.from(text).length;
  }
  // Ratatui may split a word at a terminal column boundary. Ownership is only checked during this
  // uninterrupted paste transaction, never on a later retry.
  return squash(view.body) === squash(text);
};

const DIM_ON = 2;
const EXTENDED_COLOURS = [38, 48, 58];
// `38;5;2` and `38;2;r;g;b` carry a 2 that is a colour, not the dim attribute.
const dimAfter = (dim, params) => {
  const codes = params.split(/[;:]/).map(Number);
  let state = dim;
  for (let i = 0; i < codes.length; i++) {
    if (EXTENDED_COLOURS.includes(codes[i])) i += codes[i + 1] === 5 ? 2 : 4;
    else if (codes[i] === DIM_ON) state = true;
    else if (codes[i] === 0 || codes[i] === 22) state = false;
  }
  return state;
};

// Each line without the text drawn dim. tmux carries a style over line ends, so the state does too.
const withoutDimText = (raw) => {
  let dim = false;
  return raw.split('\n').map((line) =>
    line
      .split(/(\x1b\[[0-?]*[ -/]*[@-~])/)
      .map((part) => {
        const sgr = part.match(/^\x1b\[([0-9;:]*)m$/);
        if (sgr) dim = dimAfter(dim, sgr[1]);
        return part.startsWith('\x1b[') || dim ? '' : part;
      })
      .join(''),
  );
};

const CLAUDE_RULE = /^\s*─{8,}/;
const CLAUDE_CHOICE = /^\s*❯|enter to confirm|esc to cancel|do you want to/i;
const CLAUDE_ATTACHMENT = /^\[(?:Pasted text|Image|\.\.\.Truncated text)/;

// Claude's input box is the `❯` line between the last two horizontal rules. Its dialogs replace that
// box and also mark the selected option with `❯`, numbered or not, but never between two rules.
const claudeView = (raw) => {
  const plain = raw.split('\n').map((line) => stripCodes(line).trimEnd());
  const typed = withoutDimText(raw);
  const bottom = plain.findLastIndex((line) => CLAUDE_RULE.test(line));
  const top = bottom < 1 ? -1 : plain.slice(0, bottom).findLastIndex((line) => CLAUDE_RULE.test(line));
  const below = plain.slice(bottom + 1);
  if (below.some((line) => CLAUDE_CHOICE.test(line))) return { kind: 'blocked', reason: 'dialog' };
  if (top < 0 || !/^❯(?:\s|$)/.test(plain[top + 1])) return { kind: 'blocked', reason: 'unrecognized' };
  const inside = (lines) => lines.slice(top + 1, bottom).map((line, i) => (i ? line : line.replace(/^❯\s?/, '')).trim());
  const body = inside(plain).filter(Boolean).join(' ');
  const busy = below.some((line) => /esc to interrupt/i.test(line));
  const empty = !squash(inside(typed).join('')) && !CLAUDE_ATTACHMENT.test(body);
  return { kind: empty ? (busy ? 'busy' : 'idle') : 'draft', content: body, body, busy };
};

const claudeOwns = (view, text) => {
  if (view.kind !== 'draft') return false;
  const collapsed = view.body.match(/^\[Pasted text #\d+(?: \+(\d+) lines?)?\]$/);
  if (!collapsed) return squash(view.body) === squash(text);
  const newlines = text.split('\n').length - 1;
  return [newlines, newlines + 1].includes(Number(collapsed[1] || 0));
};

const COMPOSERS = {
  codex: { classify: codexView, owns: codexOwns, submitKey: (view) => (view.busy ? 'Tab' : 'Enter'), pasteText: (text) => text },
  claude: {
    classify: claudeView,
    owns: claudeOwns,
    submitKey: () => 'Enter',
    // An `@path` at the cursor opens the file picker, and Enter would pick a file instead of sending.
    pasteText: (text) => (/(^|\s)@\S*$/.test(text) ? `${text} ` : text),
  },
};

const composerFor = (command) => COMPOSERS[command] || null;

module.exports = { composerFor };
