// Bounded, fail-closed Personal Codex tmux delivery. A receipt means composer acceptance,
// not that the model finished the request. Ambiguous submissions are never replayed.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {spawn, execFileSync} = require('child_process');
const {tmuxStrict} = require('./tmux.cjs');
function personalPanes(session='personal') {
  return tmuxStrict(['list-panes','-s','-t','='+session,'-F','#{pane_id}|#{window_id}|#{session_name}|#{pane_pid}|#{pane_current_command}|#{@agentctl-role}|#{@agentctl-profile}|#{@agentctl-task}|#{pane_tty}']).trim().split('\n').filter(Boolean).map(line=>{
    const [id,windowId,session,pid,command,role,profile,task,tty]=line.split('|');
    let processToken='', observationError=false;
    if(['codex','bash','zsh','sh'].includes(command) && tty) {
      try {
        const foreground=execFileSync('ps',['-t',tty,'-o','pid=,pgid=,tpgid=,comm='],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim().split('\n').map(l=>l.trim().split(/\s+/)).filter(([,pgid,tpgid,cmd])=>pgid===tpgid&&cmd==='codex');
        if(foreground.length===1){const processId=foreground[0][0];const stat=fs.readFileSync('/proc/'+processId+'/stat','utf8').split(') ').at(-1).split(' ');processToken=processId+':'+stat[19];}
      }catch{observationError=true;}
    }
    return {id,windowId,session,pid,command:processToken?'codex':command,rawCommand:command,role,profile,task,processToken,observationError};
  });
}
const strip = s => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const terminal = new Set(['accepted','queued','failed']);
function classify(raw) {
  const all = raw.split('\n');
  const plain = all.map(strip);
  const isFooter = line => /^  (?:GPT-|gpt-)/.test(line);
  // Codex puts the active prompt at column zero; continuation text starts two
  // columns later. Never interpret a quoted prompt marker as a new composer.
  let footer = -1;
  for (let i = 0; i < plain.length; i++) if (isFooter(plain[i])) footer = i;
  let index = -1;
  const end = footer < 0 ? plain.length : footer;
  for (let i = 0; i < end; i++) if (/^›(?:\s|$)/.test(plain[i])) index = i;
  const outside = plain.filter((_, i) => index < 0 || i < index || i >= end).slice(-30);
  const dialog = outside.some(line => /^\s*(?:Would you like to|Do you trust|Do you want to|Press enter to continue|enter\/esc confirm|approval required)/i.test(line)) ||
    (index >= 0 && /^›\s*\d+\./.test(plain[index]));
  if (dialog) return {kind: 'blocked', reason: 'dialog'};
  if (index < 0 || footer < 0) return {kind: 'blocked', reason: 'unrecognized'};
  const content = plain[index].replace(/^›\s?/, '').trimEnd();
  const continuation = plain.slice(index + 1, footer).map(line => line.trim()).filter(Boolean);
  const body = [content, ...continuation].filter(Boolean).join(' ');
  const after = all[index].slice(all[index].indexOf('›') + 1);
  const ghost = /\x1b\[(?:[0-9;]*;)?2m/.test(after) &&
    /^(Ask Codex to do anything|Find and fix a bug in @filename|Explain this codebase|Implement \{feature\}|Write tests for @filename)$/.test(content);
  const busy = /esc to interrupt|tab to queue/i.test(plain.slice(Math.max(0, index - 12)).join('\n'));
  return {kind: (!content || ghost) && !continuation.length ? (busy ? 'busy' : 'idle') : 'draft', content, body, index, busy};
}
const fingerprint=p=>JSON.stringify([p.id,p.windowId,p.session,p.pid,p.command,p.profile,p.task,p.role,p.processToken,p.rawCommand]);
const targetKey=p=>hash(JSON.stringify([p.profile,p.session,p.role||p.task||p.id]));
const folder=(stateDir,pane)=>path.join(stateDir,'delivery','personal',targetKey(pane));
function atomic(file,value) {
  const temp=file+'.'+crypto.randomUUID()+'.tmp';
  const fd=fs.openSync(temp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(temp,file);
}
async function lock(dir) {
  // flock releases on process death; stdin EOF releases the holder if this process crashes.
  const child=spawn('flock',['-x','-w','2',path.join(dir,'lock'),'sh','-c','printf locked; cat >/dev/null'],{stdio:['pipe','pipe','pipe']});
  return await new Promise((resolve,reject)=>{
    child.once('error',reject);child.stdout.once('data',()=>resolve(()=>child.stdin.end()));
    child.once('exit',code=>{if(code)reject(Error('target lock busy'));});
  });
}
function defaultIO(pane) {
  return {
    identity:()=>{const current=personalPanes(pane.session).find(p=>p.id===pane.id);if(current?.observationError)throw Error('Foreground observation unavailable');return current;},
    capture:()=>tmuxStrict(['capture-pane','-p','-e','-t',pane.id]),sleep,
    paste:text=>{
      const name='agentctl-'+crypto.randomUUID();
      const args=process.env.COORDINATOR_TMUX_SOCKET?['-L',process.env.COORDINATOR_TMUX_SOCKET]:[];
      execFileSync('tmux',[...args,'load-buffer','-b',name,'-'],{input:text,stdio:['pipe','pipe','pipe']});
      try{tmuxStrict(['paste-buffer','-p','-d','-b',name,'-t',pane.id]);}finally{try{tmuxStrict(['delete-buffer','-b',name]);}catch{}}
    },
    key:key=>tmuxStrict(['send-keys','-t',pane.id,key]),
  };
}
function validate(entry,io) {
  const now=io.identity();
  return now && now.profile==='personal' && now.session===entry.pane.session && now.command==='codex' && now.processToken && fingerprint(now)===fingerprint(entry.pane);
}
function owned(view, entry) {
  if (view.kind !== 'draft') return false;
  if (/^\[Pasted Content \d+ chars\]$/.test(view.content)) {
    if (view.body !== view.content) return false;
    const count = Number(view.content.match(/\d+/)[0]);
    return count === Buffer.byteLength(entry.text, 'utf8') || count === Array.from(entry.text).length;
  }
  // Ratatui may split a word at a terminal column boundary. Ownership is only
  // checked during this uninterrupted paste transaction, never on a later retry.
  return view.body.replace(/\s+/g, '') === entry.text.replace(/\s+/g, '');
}
async function processEntry(entry,file,options) {
  const io=options.io||defaultIO(entry.pane);const wait=options.pollMs??75;const settle=options.settleMs??300;
  const save=()=>{entry.updatedAt=new Date().toISOString();atomic(file,entry);};
  const fail=reason=>{entry.status='failed';entry.reason=reason;save();return entry;};
  const uncertain=reason=>{entry.status='uncertain';entry.reason=reason;save();return entry;};
  if(!validate(entry,io))return fail('Target closed/replaced, changed command or profile; nothing sent.');
  if(['pasting','pasted','submitting'].includes(entry.status)){entry.status='uncertain';entry.reason='Interrupted around input; automatic replay disabled.';save();return entry;}
  if(entry.status==='uncertain')return entry;
  let raw=io.capture(),view=classify(raw);
  {
    if(!['idle','busy'].includes(view.kind)){entry.reason='Composer has a draft/dialog or is not recognized; safely pending.';save();return entry;}
    await io.sleep(wait);
    if(!validate(entry,io))return fail('Target identity changed before paste.');
    const check=classify(io.capture());if(!['idle','busy'].includes(check.kind)){entry.reason='Composer changed during readiness check; safely pending.';save();return entry;}
    entry.status='pasting';save();
    io.paste(entry.text);
    entry.status='pasted';save();
  }
  // Poll for the complete paste and a stable composer, separate from the actual submit key.
  const polls=Math.ceil((options.observeMs??3000)/wait);let previous='',stable=0;
  for(let i=0;i<Math.max(2,polls);i++) {
    await io.sleep(wait);
    if(!validate(entry,io))return fail('Target identity changed after paste; no submit key sent.');
    raw=io.capture();view=classify(raw);
    if (!owned(view, entry)) {
      if (view.reason === 'dialog') return uncertain('Dialog appeared after paste; no submit key sent, automatic replay disabled.');
      previous = ''; stable = 0;
      if (i === Math.max(2, polls) - 1) return uncertain('Paste could not be identified before timeout; no submit key sent.');
      continue;
    }
    // Compare composer only: busy progress timers can redraw while input stays stable.
    stable=view.body===previous?stable+wait:0;previous=view.body;
    if(stable>=settle)break;
    if(i===Math.max(2,polls)-1)return uncertain('Paste did not settle before timeout; no submit key sent.');
  }
  // Re-read immediately before sending, never Enter through a dialog or an edited draft.
  if(!validate(entry,io))return fail('Target identity changed before submit.');
  view=classify(io.capture());if(!owned(view,entry))return uncertain('Composer changed before submit; no submit key sent.');
  const key=view.busy?'Tab':'Enter';entry.status='submitting';entry.key=key;save();
  io.key(key);
  for(let i=0;i<Math.max(2,polls);i++) {
    await io.sleep(wait);
    if(!validate(entry,io))break;
    view=classify(io.capture());
    if(['idle','busy'].includes(view.kind)){entry.status=key==='Tab'?'queued':'accepted';entry.reason='Observed composer cleared after '+key;save();return entry;}
    if(view.kind==='blocked')break;
  }
  entry.status='uncertain';entry.reason='Submit key sent but acceptance unconfirmed; never automatically resubmitted.';save();return entry;
}
async function drain(options) {
  const dir=folder(options.stateDir,options.pane);fs.mkdirSync(dir,{recursive:true,mode:0o700});
  let release;try{release=await lock(dir);}catch{return [];}
  try{
    const entries=fs.readdirSync(dir).filter(f=>f.endsWith('.json')).map(f=>({file:path.join(dir,f),entry:JSON.parse(fs.readFileSync(path.join(dir,f)))})).sort((a,b)=>a.entry.order.localeCompare(b.entry.order));
    const results=[];let attempted=0;
    for(const {file,entry} of entries){if(terminal.has(entry.status))continue;if(attempted++>=8)break;
      let result;
      try {result=await processEntry(entry,file,options);}catch {
        entry.status=entry.status==='pending'?'pending':'uncertain';
        entry.reason=entry.status==='pending'?'Transport unavailable before input; safely pending.':'Transport failed around input; inspect terminal, automatic replay disabled.';
        atomic(file,entry);result=entry;
      }
      results.push(result);if(!terminal.has(result.status))break;}
    return results;
  } finally{release();}
}
async function deliver(options) {
  const {stateDir,pane,text}=options;const id=options.id||crypto.randomUUID();
  if(pane.profile!=='personal'||pane.command!=='codex'||!pane.processToken)throw Error('Personal Codex transport only');
  if(typeof text!=='string'||!text.trim()||text.length>16000||/[\x00-\x08\x0b-\x1f\x7f\x9b]/.test(text))throw Error('Invalid literal payload');
  const dir=folder(stateDir,pane);fs.mkdirSync(dir,{recursive:true,mode:0o700});const file=path.join(dir,hash(id)+'.json');
  const entry={id,pane,text,status:'pending',order:String(Date.now()).padStart(16,'0')+'-'+process.hrtime.bigint().toString().padStart(24,'0'),createdAt:new Date().toISOString()};
  // Atomic exclusive publication prevents two senders creating the same id or reading partial JSON.
  const temp=path.join(dir,crypto.randomUUID()+'.tmp');fs.writeFileSync(temp,JSON.stringify(entry),{mode:0o600});
  try{fs.linkSync(temp,file);}catch(e){if(e.code!=='EEXIST')throw e;}finally{fs.unlinkSync(temp);}
  const old=JSON.parse(fs.readFileSync(file));if(old.text!==text||fingerprint(old.pane)!==fingerprint(pane))throw Error('Idempotency id reused with different payload/target');
  await drain(options);
  const result=JSON.parse(fs.readFileSync(file));return {...result,phase:result.status,status:result.status==='pasted'?'pending':result.status,receipt:file};
}
async function resolveReceipt({stateDir, target, id, outcome}) {
  if (!['submitted', 'discarded'].includes(outcome)) throw Error('Outcome must be submitted or discarded');
  const base = path.join(stateDir, 'delivery', 'personal');
  const matches = [];
  if (fs.existsSync(base)) for (const name of fs.readdirSync(base)) {
    if (!/^[a-f0-9]{64}$/.test(name)) continue;
    const file = path.join(base, name, hash(id) + '.json');
    if (!fs.existsSync(file)) continue;
    const entry = JSON.parse(fs.readFileSync(file));
    if ((entry.pane.role || entry.pane.task) === target && entry.id === id) matches.push(file);
  }
  if (matches.length !== 1) throw Error('Receipt missing or ambiguous; no change made');
  const file = matches[0];
  const release = await lock(path.dirname(file));
  try {
    const entry = JSON.parse(fs.readFileSync(file));
    if (entry.resolution === outcome) return {...entry, receipt: file};
    if (entry.status !== 'uncertain') throw Error('Only uncertain receipts can be explicitly resolved');
    entry.history = [...(entry.history || []), {status: entry.status, reason: entry.reason, at: entry.updatedAt}];
    entry.status = outcome === 'submitted' ? 'accepted' : 'failed';
    entry.resolution = outcome;
    entry.updatedAt = new Date().toISOString();
    entry.reason = outcome === 'submitted' ? 'Operator confirmed exact existing input submitted after inspection; no replay.' : 'Operator discarded uncertain input after inspection; no replay.';
    atomic(file, entry);
    return {...entry, receipt: file};
  } finally { release(); }
}
module.exports={classify,deliver,drain,folder,defaultIO,personalPanes,resolveReceipt};
