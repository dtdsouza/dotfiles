// Stand-in for the claude and codex screens: draws the real input box, takes typed keys and bracketed
// paste, and submits on Enter. Files in $FAKE_OUT, named by pane, drive it and record what it got:
//   <pane>.mode       idle | busy | dialog      <pane>.run -> <pane>.ran   a command run as its child
//   <pane>.submitted  one JSON string per line  <pane>.keys                keys a dialog received
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const [flavor, ...args] = process.argv.slice(2);
process.title = flavor;
const pane = process.env.TMUX_PANE || `pid-${process.pid}`;
const file = (kind) => path.join(process.env.FAKE_OUT, `${pane}.${kind}`);
const ACCOUNT_VARS = /^(ANTHROPIC_|CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH|CLAUDE_CODE_USE|AGENTCTL_PROFILE|AGENT_PROFILE)/;
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => ACCOUNT_VARS.test(name)));
fs.writeFileSync(file('start'), JSON.stringify({ flavor, args, env, cwd: process.cwd() }));

let draft = '';
let mode = 'idle';
const rule = '─'.repeat(80);

const boxText = () => {
  const newlines = draft.split('\n').length - 1;
  if (draft.length <= 800 && newlines <= 2) return draft.replace(/\n/g, '\n  ');
  if (flavor === 'codex') return `[Pasted Content ${draft.length} chars]`;
  return `[Pasted text #1${newlines ? ` +${newlines} lines` : ''}]`;
};

const screen = () => {
  if (mode === 'dialog') return `${rule}\n Trust this repository?\n ❯ No, exit\n   Yes, I trust this repository\n enter to confirm · esc to cancel`;
  if (flavor === 'codex') return `${mode === 'busy' ? '• Working (3s • esc to interrupt)\n' : ''}› ${boxText() || '\x1b[2mAsk Codex to do anything\x1b[0m'}\n\n  GPT-6.1-Sol low`;
  return `● Ready.\n${rule}\n❯\u00a0${boxText()}\n${rule}\n  ⏵⏵ auto mode on${mode === 'busy' ? ' · esc to interrupt' : ''}`;
};
const draw = () => process.stdout.write(`\x1b[2J\x1b[H${screen().replace(/\n/g, '\r\n')}`);

const submit = () => {
  if (draft) fs.appendFileSync(file('submitted'), `${JSON.stringify(draft)}\n`);
  draft = '';
};
const onKeys = (text) => {
  if (mode === 'dialog') return fs.appendFileSync(file('keys'), text);
  for (const key of text) {
    if (key === '\r' || (key === '\t' && flavor === 'codex')) submit();
    else if (key === '\x15') draft = '';
    else draft += key;
  }
};
process.stdin.setRawMode?.(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  for (const part of chunk.split(/(\x1b\[200~[\s\S]*?\x1b\[201~)/)) {
    if (part.startsWith('\x1b[200~') && mode !== 'dialog') draft += part.slice(6, -6).replace(/\r/g, '\n');
    else onKeys(part);
  }
  draw();
});

setInterval(() => {
  const next = fs.existsSync(file('mode')) ? fs.readFileSync(file('mode'), 'utf8').trim() : 'idle';
  if (next && next !== mode) {
    mode = next;
    draw();
  }
  if (fs.existsSync(file('run'))) {
    const { command, extraEnv } = JSON.parse(fs.readFileSync(file('run'), 'utf8'));
    fs.unlinkSync(file('run'));
    const { status, stdout, stderr } = spawnSync('bash', ['-c', command], { encoding: 'utf8', env: { ...process.env, ...extraEnv } });
    fs.writeFileSync(`${file('ran')}.tmp`, JSON.stringify({ status, stdout, stderr }));
    fs.renameSync(`${file('ran')}.tmp`, file('ran'));
  }
}, 40);
process.stdout.write('\x1b[?2004h');
draw();
