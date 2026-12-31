#!/usr/bin/env node
// Invoked only by agentctl's Personal/Codex path. No profile discovery or other ledger reads.
const fs=require('fs');
const path=require('path');
const crypto=require('crypto');
const {spawn}=require('child_process');
const transport=require('./codex-delivery.cjs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function resolve(stateDir,session,target) {
  const panes=transport.personalPanes(session).filter(p=>p.profile==='personal'&&p.session===session);
  let matches;
  if(target==='coordinator')matches=panes.filter(p=>p.role==='coordinator');
  else {
    if(!/^[A-Za-z0-9._-]{1,100}$/.test(target))throw Error('Invalid task id');
    const meta=JSON.parse(fs.readFileSync(path.join(stateDir,'tasks',target,'meta.json')));
    if(meta.profile!=='personal'||meta.harness!=='codex'||meta.id!==target)throw Error('Task is not a Personal Codex worker');
    matches=panes.filter(p=>p.task===target&&!p.role);
  }
  if(matches.length!==1)throw Error(`Target ${target} closed, untagged or ambiguous; nothing sent`);
  if(matches[0].command!=='codex')throw Error('Target is not running Codex; nothing sent');
  return matches[0];
}
function entries(stateDir) {
  const base=path.join(stateDir,'delivery','personal');
  if(!fs.existsSync(base))return [];
  return fs.readdirSync(base).flatMap(d=>{
    const dir=path.join(base,d);if(!fs.statSync(dir).isDirectory())return [];
    return fs.readdirSync(dir).filter(f=>f.endsWith('.json')).map(f=>JSON.parse(fs.readFileSync(path.join(dir,f))));
  });
}
function schedule(stateDir,session) {
  const base=path.join(stateDir,'delivery','personal');fs.mkdirSync(base,{recursive:true,mode:0o700});
  const child=spawn('flock',['-w','2',path.join(base,'retry.lock'),process.execPath,__filename,'retry',stateDir,session],{detached:true,stdio:'ignore'});
  child.unref();
}
async function main(args=process.argv.slice(2)) {
  const [mode,stateDir,session,target,...rest]=args;
  if(mode==='status') {
    console.log(JSON.stringify(entries(stateDir).map(({id,status,reason,createdAt,updatedAt,pane})=>({id,status,reason,createdAt,updatedAt,target:pane.role||pane.task||pane.id})),null,2));return;
  }
  if(mode==='resolve') {
    if(rest.length!==2)throw Error('Usage: delivery resolve <target> <id> submitted|discarded');
    const result=await transport.resolveReceipt({stateDir,target,id:rest[0],outcome:rest[1]});
    console.log(JSON.stringify({status:result.status,id:result.id,target,resolution:result.resolution,receipt:result.receipt}));
    schedule(stateDir,session);return;
  }
  if(mode==='retry') {
    // Keep blocked drafts/dialogs pending, including beyond the previous 600-second limit.
    // A new send or explicit `delivery retry` restarts this bounded one-day retry worker.
    for(let tick=0;tick<8640;tick++) {
      const pending=entries(stateDir).filter(e=>!['accepted','queued','failed','uncertain'].includes(e.status));
      if(!pending.length)return;
      const targets=[...new Map(pending.map(e=>[transport.folder(stateDir,e.pane),e.pane])).values()];
      for(const pane of targets) await transport.drain({stateDir,pane});
      await sleep(10000);
    }
    return;
  }
  if(mode!=='send')throw Error('Usage: send|status|retry <state-dir> <session> ...');
  let text,id;const input=[...rest];
  if(input[0]==='--file'){text=fs.readFileSync(input[1],'utf8');input.splice(0,2);}else{text=input.shift();}
  if(input.length){if(input[0]!=='--id'||!input[1]||input.length!==2)throw Error('Expected --id <id>');id=input[1];}
  if(typeof text!=='string')throw Error('Message text or --file is required');
  const pane=resolve(stateDir,session,target);
  const payload='[via agentctl] '+text;
  id=id||crypto.createHash('sha256').update(JSON.stringify([target,payload])).digest('hex');
  const result=await transport.deliver({stateDir,pane,text:payload,id});
  console.log(JSON.stringify({status:result.status,id:result.id,target,reason:result.reason,receipt:result.receipt}));
  if(entries(stateDir).some(entry=>['pending','pasted','pasting','submitting'].includes(entry.status)))schedule(stateDir,session);
  if(['failed','uncertain'].includes(result.status))process.exitCode=3;
}
if(require.main===module)main().catch(e=>{console.error('agentctl delivery: '+e.message);process.exitCode=1;});
module.exports={main,resolve,schedule,entries};
