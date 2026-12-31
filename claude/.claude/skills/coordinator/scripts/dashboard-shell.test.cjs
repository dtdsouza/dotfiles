const { test } = require('node:test');
const assert = require('node:assert/strict');
const { render } = require('./dashboard.cjs');

const served = { csrf: 'c', nonce: 'n', closable: new Set(), replyable: new Set(), remote: false, files: true, loops: [{ id: 'triage', name: 'CX/bug triage', icon: 'bug' }] };
const draft = { id: 'C03HWJV44CE-1791397356.866549', hash: 'a'.repeat(64), status: 'held', createdAt: '2026-11-17T15:50:00Z', channel: { id: 'C03HWJV44CE', name: '#cx-support' }, kind: 'data-request', title: '<b>Activate</b>', summary: 's', reply: 'r', jira: { action: 'none' }, evidence: [], heldReason: 'mentions mail_3', dryRun: false, mode: 'auto' };

test('the served page has the sidebar, the loop links, the phone tab bar and the loop view', () => {
  const html = render([], { served, profiles: [{ name: 'twism', label: 'Twism', stateDir: '/tmp', session: '', harness: 'claude' }] });
  assert.match(html, /<nav class="side"/);
  assert.match(html, /data-loop-link="triage"/);
  assert.match(html, /<nav class="tabbar"[^]*href="#loops"/);
  assert.match(html, /<section class="loopview" hidden>/);
  assert.doesNotMatch(html, /<a class="btn quiet" href="\/files">/);
});

test('each loop in the sidebar has an on/off switch next to its link, not inside it', () => {
  const { sideLoopsHtml } = require('./dashboard-shell-ui.cjs');
  const loops = [{ id: 'triage', name: 'CX/bug triage', icon: 'bug' }];
  assert.match(sideLoopsHtml(loops), /<\/a><button class="lswitch" type="button" role="switch" aria-checked="false" aria-label="CX\/bug triage" data-loop-switch="triage" disabled>/);
});

test('the switch picks the right action, and none where it is not allowed', () => {
  const { switchVerb } = require('./dashboard-loops-ui.cjs');
  const loop = (extra) => ({ state: 'running', dot: 'running', verbs: ['pause', 'resume', 'enable-timer'], phone: ['pause'], ...extra });
  assert.equal(switchVerb(loop(), false), 'pause');
  assert.equal(switchVerb(loop({ dot: 'needs' }), false), 'pause');
  assert.equal(switchVerb(loop({ state: 'paused', dot: 'paused' }), false), 'resume');
  assert.equal(switchVerb(loop({ state: 'killed', dot: 'paused' }), false), 'resume');
  assert.equal(switchVerb(loop({ dot: 'off' }), false), 'enable-timer');
  assert.equal(switchVerb(loop({ dot: 'off' }), true), '');
  assert.equal(switchVerb(loop({ state: 'paused' }), true), '');
  assert.equal(switchVerb(loop({ state: 'unknown', dot: 'error' }), false), '');
});

test('turning a loop off offers to stop its agents only when the loop can do it', () => {
  const { turnOffHtml } = require('./dashboard-loops-ui.cjs');
  const loop = { name: '<Triage>', verbs: ['pause', 'kill'], phone: ['pause'] };
  const work = [{ label: 'pass <1>', since: '' }];
  const html = turnOffHtml(loop, work, false);
  assert.match(html, /&lt;Triage&gt;[^]*pass &lt;1&gt;/);
  assert.match(html, /data-turn-off="pause"[^>]*>[^]*data-turn-off="kill"(?! disabled)[^>]*>/);
  assert.match(turnOffHtml(loop, work, true), /data-turn-off="kill" disabled/);
  assert.match(turnOffHtml({ ...loop, verbs: ['pause'] }, work, false), /data-turn-off="kill" disabled/);
});

test('waiting drafts are Needs-you cards, escaped, with the held reason', () => {
  const html = render([], { served, drafts: [{ loop: 'triage', draft }] });
  assert.match(html, /data-id="draft\/triage\/C03HWJV44CE-1791397356\.866549"/);
  assert.match(html, /&lt;b&gt;Activate&lt;\/b&gt;/);
  assert.match(html, /held: mentions mail_3/);
  assert.match(html, /<span class="count" data-total="1">1<\/span>/);
});

test('the file:// copy keeps the plain layout without loops', () => {
  const html = render([], { drafts: [{ loop: 'triage', draft }] });
  assert.doesNotMatch(html, /class="rail"|class="side"|class="tabbar"|data-loop-link|dfcard/);
});
