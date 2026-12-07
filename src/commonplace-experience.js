// Bounded observations from a verified job. No extra model call or causal guess.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {captureCommonplaceDiff} from './commonplace-resolution.js';

const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const edits=new Set(['write_file','write_batch','replace','patch','edit_lines','delete_file','move_file']);
const actionOf=turn=>turn.action??turn.parsedAction??{};

export function buildCommonplaceExperience({task,result,workspace,producer='Bantam',baseline}={}) {
  if(!result?.done||result.responded||result.interrupted||result.blocked
      ||result.verification?.status!=='pass'||result.integrity?.clean!==true)return null;
  const turns=result.turns??[];
  const changed=turns.map((turn,i)=>({turn,i,action:actionOf(turn)}))
    .filter(({turn,action})=>(edits.has(action.a)&&turn.editApplied!==false)||turn.sourceEditedByShell===true);
  if(!changed.length)return null;
  const evidence=turns.map((turn,i)=>{
    const action=actionOf(turn),observation=String(turn.rawObservation??turn.observation??'');
    const execution=turn.shellExecution;
    const verdict=turn.scopedVerify?.verdict??turn.environmentVerification?.verdict;
    const failed=verdict==='fail'||(execution&&Number.isInteger(execution.exitCode)&&execution.exitCode!==0)
      ||turn.editApplied===false||/^ERROR:/m.test(observation);
    return {turn,i,action,observation,failed,check:verdict==='pass'||(execution?.exitCode===0)};
  });
  // Preserve actual failed observations and the next applied edit, then the final
  // edits/checks. Chronology is evidence of a sequence, not proof of root cause.
  const selected=new Set();
  for(const item of evidence.filter(e=>e.failed).slice(-2)){
    selected.add(item.i);const next=changed.find(c=>c.i>item.i);if(next)selected.add(next.i);
  }
  for(const item of changed.slice(-2))if(selected.size<6)selected.add(item.i);
  for(const item of evidence.filter(e=>e.check).slice(-2))if(selected.size<6)selected.add(item.i);
  const events=[...selected].sort((a,b)=>a-b).slice(0,6).map(i=>{
    const e=evidence[i],text=e.observation;
    return {turn:i,action:String(e.action.a??'shell').slice(0,32),
      detail:String(e.action.p??e.action.path??e.action.c??e.action.command??'').slice(0,240),
      outcome:e.failed?'failure':edits.has(e.action.a)||e.turn.sourceEditedByShell?'edit':'check',
      observation:text.slice(0,700),observation_sha256:hash(text),observation_truncated:text.length>700};
  });
  const root=path.resolve(workspace??process.cwd()),files=[];
  for(const candidate of [...new Set(changed.map(c=>c.action.p??c.action.path).filter(Boolean))].slice(-8)){
    try{
      const absolute=fs.realpathSync(path.resolve(root,candidate)),relative=path.relative(root,absolute);
      if(relative.startsWith('..')||path.isAbsolute(relative)||relative.length>240)continue;
      const stat=fs.statSync(absolute);if(!stat.isFile()||stat.size>256*1024)continue;
      files.push({path:relative,sha256:hash(fs.readFileSync(absolute))});
    }catch{/* Deleted or unavailable files have no current content fingerprint. */}
  }
  const skill=result.skillLearned;
  const summary=String(result.summary??'');
  const reportedScope=result.integrity.scope;
  const scopeText=reportedScope?JSON.stringify(reportedScope):'';
  return {schema:2,task:String(task??'').trim().slice(0,2000),producer:String(producer).slice(0,160),
    resolution:{outcome:{text:summary.slice(0,1200),sha256:hash(summary),truncated:summary.length>1200,authority:'model-authored; unreviewed'},
      integrity_scope:{status:scopeText?'reported':'unspecified',detail:scopeText.slice(0,1600),truncated:scopeText.length>1600},
      diff:captureCommonplaceDiff(baseline,root)},
    workspace_sha256:hash(root),files,verification:{status:'pass',detail:String(result.verification.detail??'').slice(-1200)},
    integrity_clean:true,events,skill:skill?{title:String(skill.title??'').slice(0,120),
      approach:String(skill.approach??'').slice(0,600),triggers:(skill.triggers??[]).slice(0,8).map(t=>String(t).slice(0,40))}:null};
}
