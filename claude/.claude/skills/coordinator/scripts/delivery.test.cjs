const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
// Regression: treating every visible › as empty lets a report submit a human draft.
test('Codex composer separates draft, dialog, idle and busy', () => {
  const {classify} = require('./delivery.cjs');
  assert.equal(classify('› human draft\n\n  GPT-6.1-Sol low').kind, 'draft');
  assert.equal(classify('› 1. Yes\n  2. No\n enter confirm').kind, 'blocked');
  assert.equal(classify('Would you like to run the following command?\n›\n  GPT-6.1-Sol').kind, 'blocked');
  assert.equal(classify('› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  GPT-6.1-Sol').kind, 'idle');
  assert.equal(classify('• Working (3s • esc to interrupt)\n› \x1b[2mAsk Codex to do anything\x1b[0m\n  GPT-6.1-Sol').kind, 'busy');
  assert.equal(classify('$ whoami').kind,'blocked');
});
const pane = {id:'%925', windowId:'@925', session:'personal', pid:'925', command:'codex', profile:'personal', task:'synthetic', role:'',processToken:'925:1000'};
const empty = '› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  GPT-6.1-Sol low';
function fixture(options={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-state-'));
  let view=options.view || empty;
  let current={...pane}; let accepted=[]; let typed=[]; let keys=[];
  const io={
    identity:()=>current, capture:()=>view, now:()=>Date.now(), sleep:async()=>{},
    paste: text=>{typed.push(text);view=(options.view?.includes('esc to interrupt')?'• Working (3s • esc to interrupt)\n':'')+'› [Pasted Content '+Array.from(text).length+' chars]\n\n  GPT-6.1-Sol low';},
    key:key=>{keys.push(key);if(!options.stuck){accepted.push(typed.at(-1));view=empty;}},
  };
  const api=require('./delivery.cjs');
  return {dir,io,api,typed,keys,accepted,setView:s=>view=s,setPane:p=>current=p,send:(text='literal',id='one')=>api.deliver({stateDir:dir,pane,text,id,io,settleMs:1,pollMs:1,observeMs:3})};
}
test('long burst settles and submits exactly once, duplicate id does not retype',async()=>{
 const f=fixture(); const text='[via agentctl] '+ 'filler '.repeat(300);
 assert.equal((await f.send(text)).status,'accepted');
 assert.equal((await f.send(text)).status,'accepted');
 assert.deepEqual(f.accepted,[text]); assert.deepEqual(f.keys,['Enter']);
});
test('busy composer uses Tab queue without an interrupting Enter',async()=>{
 const f=fixture({view:'• Working (3s • esc to interrupt)\n'+empty});
 assert.equal((await f.send()).status,'queued'); assert.deepEqual(f.keys,['Tab']);
});
test('draft and dialogs persist pending without changing input, later retry drains FIFO',async()=>{
 const f=fixture({view:'› MY DRAFT\n  GPT-6.1-Sol'});
 assert.equal((await f.send('first','a')).status,'pending');
 assert.equal((await f.send('second','b')).status,'pending');
 assert.deepEqual(f.typed,[]);
 f.setView(empty); await f.api.drain({stateDir:f.dir,pane,io:f.io,settleMs:1,pollMs:1,observeMs:3});
 assert.deepEqual(f.accepted,['first','second']);
});
test('dialog appearing after paste does not receive any key',async()=>{
 const f=fixture();f.io.paste=t=>{f.typed.push(t);f.setView('Would you like to run?\n› 1. Yes\n 2. No');};
 assert.equal((await f.send()).status,'uncertain');assert.deepEqual(f.keys,[]);
});
test('identity and command changes reject before touching pane',async()=>{
 for(const change of [{command:'bash'},{profile:'other'},{pid:'926'},{task:'other'},{session:'other'}]){
 const f=fixture();f.setPane({...pane,...change});
 assert.equal((await f.send()).status,'failed');assert.deepEqual(f.typed,[]);}
});
test('ambiguous submit is never repeated automatically',async()=>{
 const f=fixture({stuck:true});assert.equal((await f.send()).status,'uncertain');
 await f.send();await f.api.drain({stateDir:f.dir,pane,io:f.io});assert.deepEqual(f.keys,['Enter']);
});
test('payload remains literal including newline Unicode and shell syntax',async()=>{
 const f=fixture();const t='São Paulo\n$HOME $(touch /tmp/NEVER) `id` ;;;';await f.send(t);assert.deepEqual(f.accepted,[t]);
});
test('concurrent delivery holds target lock, preserves order, and deduplicates',async()=>{
 const f=fixture(); await Promise.all([f.send('a','a'),f.send('b','b'),f.send('a','a')]);
 await f.api.drain({stateDir:f.dir,pane,io:f.io,settleMs:1,pollMs:1,observeMs:3});assert.deepEqual(f.accepted,['a','b']);
});

test('busy output redraw during empty readiness does not block delivery',async()=>{
 const f=fixture();let calls=0;const read=f.io.capture;f.io.capture=()=>{calls++;return (f.typed.length?'':String(calls)+' response tokens\n')+read();};
 assert.equal((await f.send()).status,'accepted');assert.equal(f.accepted.length,1);
});

test('a wrapped multiline composer is matched against the complete owned payload',async()=>{
 const f=fixture();f.io.paste=t=>{f.typed.push(t);f.setView('› [via agentctl] São Paulo\n  $HOME and `id` ;;;\n\n  GPT-6.1-Sol low');};
 assert.equal((await f.send('[via agentctl] São Paulo\n$HOME and `id` ;;;')).status,'accepted');
});
test('same id with changed payload is refused without a second model turn',async()=>{
 const f=fixture();await f.send('first','a');await assert.rejects(f.send('second','a'),/Idempotency/);assert.deepEqual(f.accepted,['first']);
});
test('a changed Codex process in the same pane cannot receive queued input',async()=>{
 const f=fixture();f.setPane({...pane,processToken:'926:1001'});assert.equal((await f.send()).status,'failed');assert.deepEqual(f.keys,[]);assert.deepEqual(f.typed,[]);
});
test('an interrupted paste cannot later submit a same-sized human draft',async()=>{
 const f=fixture();f.io.paste=t=>{f.typed.push(t);f.setView('Would you like to run?\n› 1. Yes\n 2. No');};
 await f.send();f.setView('› [Pasted Content 7 chars]\n  GPT-6.1-Sol');
 const result=await f.send();assert.equal(result.status,'uncertain');assert.deepEqual(f.keys,[]);
});
test('I/O failure around submit produces an uncertain receipt and never retries a key',async()=>{
 const f=fixture();f.io.key=k=>{f.keys.push(k);throw Error('synthetic I/O failure');};
 assert.equal((await f.send()).status,'uncertain');await f.send();assert.deepEqual(f.keys,['Enter']);
});
test('a contended process lock leaves durable pending input and later drains safely',async()=>{
 const {spawn}=require('child_process');const f=fixture();const dir=f.api.folder(f.dir,pane);fs.mkdirSync(dir,{recursive:true});
 const child=spawn('flock',['-x',path.join(dir,'lock'),'sh','-c','printf locked; cat >/dev/null'],{stdio:['pipe','pipe','pipe']});
 await new Promise((r,j)=>{child.stdout.once('data',r);child.once('error',j);});
 try {assert.equal((await f.send()).status,'pending');assert.deepEqual(f.typed,[]);}finally{child.stdin.end();}
 await new Promise(r=>child.once('exit',r));
 await f.api.drain({stateDir:f.dir,pane,io:f.io,settleMs:1,pollMs:1,observeMs:3});assert.deepEqual(f.accepted,['literal']);
});
test('a quoted prompt marker inside a multiline human draft receives no paste or key',async()=>{
 for(const view of ['› My unsent human draft\n  › \n\n  GPT-6.1-Sol low','› \n  GPT-6.1-Sol low\n  › \n\n  GPT-6.1-Sol low']){
  const f=fixture({view});assert.equal((await f.send()).status,'pending');assert.deepEqual(f.typed,[]);assert.deepEqual(f.keys,[]);
 }
});
test('a transient capture failure before paste returns pending and a safe retry succeeds',async()=>{
 const f=fixture();const capture=f.io.capture;f.io.capture=()=>{throw Error('synthetic capture unavailable');};
 const first=await f.send();assert.equal(first.status,'pending');assert.ok(fs.existsSync(first.receipt));assert.deepEqual(f.typed,[]);
 f.io.capture=capture;assert.equal((await f.send()).status,'accepted');assert.deepEqual(f.accepted,['literal']);
});
test('byte-counted Unicode paste settles before submit',async()=>{
 const f=fixture();f.io.paste=t=>{f.typed.push(t);f.setView('› [Pasted Content '+Buffer.byteLength(t)+' chars]\n  GPT-6.1-Sol low');};
 assert.equal((await f.send('[via agentctl] São Paulo → 😀')).status,'accepted');assert.equal(f.keys.length,1);
});
test('a paste redraw is observed until complete without duplicate typing',async()=>{
 const f=fixture();let reads=0;const capture=f.io.capture;
 f.io.capture=()=>f.typed.length&&reads++===0?'redrawing':capture();
 assert.equal((await f.send()).status,'accepted');assert.deepEqual(f.typed,['literal']);
});
test('a word split by terminal reflow still identifies the complete owned payload',async()=>{
 const f=fixture();f.io.paste=t=>{f.typed.push(t);f.setView('› [via agentctl] longwo\n  rdboundary →\n\n  GPT-6.1-Sol low');};
 assert.equal((await f.send('[via agentctl] longwordboundary →')).status,'accepted');
});
test('explicit confirmation resolves only uncertain input without replay and releases the next FIFO item',async()=>{
 const f=fixture({stuck:true});assert.equal((await f.send('first','a')).status,'uncertain');await f.send('second','b');
 const r=await f.api.resolveReceipt({stateDir:f.dir,target:'synthetic',id:'a',outcome:'submitted'});
 assert.equal(r.status,'accepted');assert.equal(r.resolution,'submitted');assert.deepEqual(f.typed,['first']);
 f.setView(empty);f.io.key=k=>{f.keys.push(k);f.accepted.push(f.typed.at(-1));f.setView(empty);};
 await f.api.drain({stateDir:f.dir,pane,io:f.io,settleMs:1,pollMs:1,observeMs:3});assert.deepEqual(f.accepted,['second']);
});
test('manual resolution refuses unsent pending input rather than manufacturing acceptance',async()=>{
 const f=fixture({view:'› HUMAN DRAFT\n  GPT-6.1-Sol low'});await f.send('pending','a');
 await assert.rejects(f.api.resolveReceipt({stateDir:f.dir,target:'synthetic',id:'a',outcome:'submitted'}),/uncertain/);assert.deepEqual(f.typed,[]);
});
test('extra human text after an owned collapsed paste never receives a submit key',async()=>{
 const f=fixture();f.io.paste=t=>{f.typed.push(t);f.setView('› [Pasted Content '+t.length+' chars]\n  HUMAN APPENDIX\n\n  GPT-6.1-Sol low');};
 assert.equal((await f.send()).status,'uncertain');assert.deepEqual(f.keys,[]);
});

const CLAUDE_RULE='─'.repeat(40);
const claudeScreen=(inside,footer='  ⏵⏵ auto mode on')=>`${CLAUDE_RULE}\n❯\u00a0${inside}\n${CLAUDE_RULE}\n${footer}`;
const claudePane={...pane,command:'claude',profile:'personal',role:'coordinator',task:''};
function claudeFixture({inside='',footer,target=claudePane}={}){
 const f=fixture();let current={...target};const s={inside,footer};
 f.io.identity=()=>current;f.io.capture=()=>claudeScreen(s.inside,s.footer);
 f.io.paste=t=>{f.typed.push(t);s.inside=t;};
 f.io.key=k=>{f.keys.push(k);f.accepted.push(f.typed.at(-1));s.inside='';};
 const opts={stateDir:f.dir,pane:target,io:f.io,settleMs:1,pollMs:1,observeMs:3};
 return {...f,s,setPane:p=>current=p,opts,send:(text='hello',id='one')=>f.api.deliver({...opts,text,id})};
}
test('Claude: idle is accepted, working is queued, both with Enter',async()=>{
 const idle=claudeFixture();assert.equal((await idle.send()).status,'accepted');assert.deepEqual(idle.keys,['Enter']);
 const busy=claudeFixture({footer:'  esc to interrupt'});assert.equal((await busy.send()).status,'queued');assert.deepEqual(busy.keys,['Enter']);
});
test('Claude: a human draft gets no paste and no key, and the message goes out once it is gone',async()=>{
 const f=claudeFixture({inside:'my unsent words'});assert.equal((await f.send()).status,'pending');
 assert.deepEqual(f.typed,[]);assert.deepEqual(f.keys,[]);assert.equal(f.s.inside,'my unsent words');
 f.s.inside='';await f.api.drain(f.opts);assert.deepEqual(f.accepted,['hello']);
});
test('Claude: words typed by a person during the paste stop the submit',async()=>{
 const f=claudeFixture();f.io.paste=t=>{f.typed.push(t);f.s.inside='human '+t;};
 assert.equal((await f.send()).status,'uncertain');assert.deepEqual(f.keys,[]);
});
test('Claude and Codex coordinators of one profile never share a queue',async()=>{
 const api=require('./delivery.cjs');const codex={...claudePane,command:'codex'};
 assert.notEqual(api.folder('/s',codex),api.folder('/s',claudePane));
 assert.match(api.folder('/s',codex),/^\/s\/delivery\/personal\//);
});
test('a pane of another profile keeps its own queue and identity',async()=>{
 const target={...claudePane,profile:'twism',session:'0'};const f=claudeFixture({target});
 assert.equal((await f.send()).status,'accepted');
 const g=claudeFixture({target});g.setPane({...target,profile:'personal'});
 assert.equal((await g.send()).status,'failed');assert.deepEqual(g.typed,[]);
});
test('an uncertain message to a coordinator that was replaced no longer blocks the queue',async()=>{
 const f=claudeFixture();const paste=f.io.paste;f.io.paste=t=>{f.typed.push(t);f.s.inside='human '+t;};
 assert.equal((await f.send('first','a')).status,'uncertain');
 const next={...claudePane,id:'%950',pid:'950',processToken:'950:1'};f.setPane(next);f.s.inside='';f.io.paste=paste;
 const io={...f.io,identity:()=>next};
 assert.equal((await f.api.deliver({...f.opts,io,pane:next,text:'second',id:'b'})).status,'accepted');
 assert.deepEqual(f.accepted,['second']);
});
test('an uncertain message holds back later ones only while its text is still in the prompt',async()=>{
 const f=claudeFixture();const key=f.io.key;f.io.key=k=>{f.keys.push(k);};
 assert.equal((await f.send('first','a')).status,'uncertain');
 f.io.key=key;assert.equal((await f.send('second','b')).status,'pending');assert.deepEqual(f.typed,['first']);
 f.s.inside='';await f.api.drain(f.opts);assert.deepEqual(f.accepted,['second']);
});
