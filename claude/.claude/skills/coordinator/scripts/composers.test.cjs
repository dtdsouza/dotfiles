// Screen shapes below were copied from Claude Code 2.1.358 (`tmux capture-pane -e`).
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { composerFor } = require('./composers.cjs');

const claude = composerFor('claude');
const RULE = '─'.repeat(60);
const GREY = '\x1b[38;5;244m';
const FOOTER = '  user:~/x ctx 12%\n  ⏵⏵ auto mode on (shift+tab to cycle)';
const screen = (inside, { above = '● Done.', footer = FOOTER, title = '' } = {}) => `${above}\n${GREY}${RULE}${title}\n${inside}\n${GREY}${RULE}\n${footer}`;

describe('Claude composer', () => {
  const kind = (raw) => claude.classify(raw).kind;

  test('an empty prompt is idle, also with a session title in the rule', () => {
    assert.equal(kind(screen('\x1b[39m❯\u00a0')), 'idle');
    assert.equal(kind(screen('\x1b[39m❯\u00a0', { title: ' my-task ──' })), 'idle');
  });

  test('a dim suggestion is idle, the same words typed by a person are a draft', () => {
    assert.equal(kind(screen('\x1b[39m❯\u00a0\x1b[2myes, open the MR\x1b[0m')), 'idle');
    assert.equal(kind(screen('\x1b[39m❯\u00a0yes, open the MR')), 'draft');
    assert.equal(kind(screen('\x1b[39m❯\u00a0y\x1b[2mes, open the MR\x1b[0m')), 'draft');
  });

  test('the 2 inside a colour code is not read as dim', () => {
    assert.equal(kind(screen('\x1b[39m❯\u00a0\x1b[38;5;2mgreen words\x1b[39m')), 'draft');
    assert.equal(kind(screen('\x1b[39m❯\u00a0\x1b[38;2;2;2;2mwords\x1b[39m')), 'draft');
  });

  test('a collapsed paste or image is a draft even when drawn dim', () => {
    assert.equal(kind(screen('\x1b[39m❯\u00a0\x1b[2m[Pasted text #1 +3 lines]\x1b[0m')), 'draft');
    assert.equal(kind(screen('\x1b[39m❯\u00a0\x1b[2m[Image #1]\x1b[0m')), 'draft');
  });

  test('a multi-line draft is a draft, also when its first line is empty', () => {
    assert.equal(kind(screen('\x1b[39m❯\u00a0\n  second line')), 'draft');
  });

  test('a working session is busy', () => {
    assert.equal(kind(screen('\x1b[38;5;248m❯\u00a0', { footer: '  ⏵⏵ auto mode on · esc to interrupt' })), 'busy');
  });

  test('dialogs block, numbered or not', () => {
    const trust = `${RULE}\n Trust this repository?\n ❯ No, exit\n   Yes, I trust this repository\n enter to confirm · esc to cancel`;
    const permission = `${RULE}\n Bash command\n Do you want to proceed?\n ❯ 1. Yes\n   2. No`;
    for (const raw of [trust, permission]) assert.equal(kind(raw), 'blocked');
    assert.equal(kind(`${screen('❯\u00a0')}\n${permission}`), 'blocked');
    assert.equal(kind(`${screen('❯\u00a0', { footer: '' })}\n ❯ 1. Yes\n   2. No`), 'blocked');
  });

  test('a shell, bash mode and an empty screen block', () => {
    assert.equal(kind('$ whoami'), 'blocked');
    assert.equal(kind(''), 'blocked');
    assert.equal(kind(screen('!\u00a0ls')), 'blocked');
  });

  test('owns its own paste: verbatim, wrapped, or collapsed', () => {
    const owns = (inside, text) => claude.owns(claude.classify(screen(inside)), text);
    assert.ok(owns('❯\u00a0[via agentctl] longwo\n  rdboundary', '[via agentctl] longwordboundary'));
    assert.ok(owns('❯\u00a0[Pasted text #4]', 'x'.repeat(900)));
    assert.ok(owns('❯\u00a0[Pasted text #4 +2 lines]', 'a\nb\nc'));
    assert.ok(!owns('❯\u00a0[Pasted text #4 +9 lines]', 'a\nb\nc'));
    assert.ok(!owns('❯\u00a0[Pasted text #4] and a human line', 'x'.repeat(900)));
    assert.ok(!owns('❯\u00a0human words [via agentctl] hi', '[via agentctl] hi'));
  });

  test('always submits with Enter: Claude queues a message typed while it works', () => {
    assert.equal(claude.submitKey({ busy: true }), 'Enter');
    assert.equal(composerFor('codex').submitKey({ busy: true }), 'Tab');
  });
});

test('an unknown program has no composer', () => {
  assert.equal(composerFor('bash'), null);
});
