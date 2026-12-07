// Optional local knowledge service. Installation is an operator command only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';

export const COMMONPLACE_SOURCE=Object.freeze({
  url:'https://github.com/BANTAM-ADMIN/commonplace.git',
  tag:'v0.2.1',commit:'fce64d78ef5694a6fde6964735df967c38df95d5',
});
export const COMMONPLACE_INSTALL_HINT='bantam addons install commonplace';

export function commonplaceAddonDir(env=process.env){
  return path.join(env.BANTAM_ADDONS_DIR||path.join(os.homedir(),'.bantam','addons'),'commonplace');
}
export function commonplaceConfigFile(env=process.env){
  return env.COMMONPLACE_CONFIG||path.join(os.homedir(),'.bantam','commonplace.json');
}
function readSettings(env){
  try{
    const value=JSON.parse(fs.readFileSync(commonplaceConfigFile(env),'utf8'));
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Expected an object');
    return value;
  }catch(error){
    if(error.code==='ENOENT')return {};
    throw new Error('Cannot read Commonplace connection settings: '+error.message);
  }
}
function isCommonplace(root){
  if(!root)return false;
  try{return JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).name==='commonplace-research'
    &&fs.existsSync(path.join(root,'scripts/commonplace.mjs'));}catch{return false;}
}
export function findCommonplaceRoot(env=process.env){
  const settings=readSettings(env),tokenFile=env.COMMONPLACE_TOKEN_FILE||settings.tokenFile;
  const candidates=[env.BANTAM_COMMONPLACE_ROOT,settings.root,
    tokenFile&&path.basename(path.dirname(tokenFile))==='.commonplace'?path.dirname(path.dirname(tokenFile)):null,
    path.join(commonplaceAddonDir(env),'Commonplace')];
  return candidates.filter(Boolean).map(p=>path.resolve(p)).find(isCommonplace)??null;
}
function pythonAt(root){return path.join(root,'.venv','bin','python');}
export function commonplaceInstalled(env=process.env){
  const root=findCommonplaceRoot(env);
  const ready=Boolean(root&&fs.existsSync(pythonAt(root))&&fs.existsSync(path.join(root,'node_modules'))
    &&fs.existsSync(path.join(root,'.commonplace/config.json')));
  return {installed:ready,root,detail:root?(ready?root:'Source present; setup incomplete at '+root):'not installed'};
}
function childEnvironment(env){
  const clean={...env,CUDA_VISIBLE_DEVICES:'',PIP_REQUIRE_VIRTUALENV:'true'};
  for(const key of ['PYTHONPATH','PYTHONHOME','PIP_TARGET','PIP_PREFIX','PIP_USER',
    'COMMONPLACE_RUNTIME_CONFIG','COMMONPLACE_STORE_DIR','COMMONPLACE_BANTAM_DIR'])delete clean[key];
  return clean;
}
export function runCommonplaceProcess(file,args,{cwd,env=process.env,capture=false}={}){
  return new Promise((resolve,reject)=>{
    const child=spawn(file,args,{cwd,env,stdio:capture?['ignore','pipe','inherit']:'inherit'});
    let stdout='';child.stdout?.on('data',part=>{stdout+=part;});
    const signals=['SIGINT','SIGTERM'];
    const forward=signal=>{if(child.exitCode===null)child.kill(signal);};
    const handlers=signals.map(signal=>{const handler=()=>forward(signal);process.once(signal,handler);return handler;});
    const cleanup=()=>signals.forEach((signal,i)=>process.off(signal,handlers[i]));
    child.once('error',error=>{cleanup();reject(error);});
    child.once('close',(code,signal)=>{
      cleanup();
      if(code===0)resolve(stdout.trim());
      else reject(new Error(`${path.basename(file)} exited with ${code??signal}`));
    });
  });
}
function connectSettings(root,env){
  const file=commonplaceConfigFile(env);
  if(fs.existsSync(file))return false; // Existing endpoints, tokens and capture policy belong to the user.
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  fs.writeFileSync(file,JSON.stringify({root,url:'http://127.0.0.1:18486',
    tokenFile:path.join(root,'.commonplace/token')},null,2)+'\n',{flag:'wx',mode:0o600});
  return true;
}

export async function installCommonplace({env=process.env,run=runCommonplaceProcess,log=console.log,
  platform=process.platform,nodeVersion=process.versions.node}={}){
  if(platform!=='linux')throw new Error('The Commonplace installer currently supports Linux. See the Commonplace quickstart for manual setup.');
  if(Number(nodeVersion.split('.')[0])<22)throw new Error('Commonplace requires Node.js 22 or newer.');
  const dir=path.resolve(commonplaceAddonDir(env)),root=path.join(dir,'Commonplace');
  const existing=commonplaceInstalled(env); // Explicit install only; no normal-startup discovery.
  if(existing.installed){
    const configured=connectSettings(existing.root,env);
    return {root:existing.root,reused:true,configured};
  }
  if(existing.root&&existing.root!==root)throw new Error('Existing Commonplace setup is incomplete at '+existing.root+'. Complete its quickstart; no files were changed.');
  const childEnv=childEnvironment(env),python=env.COMMONPLACE_INSTALL_PYTHON||'python3.12';
  try{await run(python,['-c','import sys; assert sys.version_info[:2] == (3,12), "Python 3.12 is required"'],{env:childEnv});}
  catch(error){throw new Error('Install Python 3.12 or set COMMONPLACE_INSTALL_PYTHON to its executable: '+error.message);}
  fs.mkdirSync(dir,{recursive:true});
  const lock=path.join(dir,'.install.lock');let handle;
  try{handle=fs.openSync(lock,'wx',0o600);fs.writeFileSync(handle,String(process.pid)+'\n');}
  catch(error){if(error.code==='EEXIST')throw new Error('Another Commonplace installation may be running. If it stopped unexpectedly, inspect and remove '+lock+' before retrying.');throw error;}
  let staging;
  try{
    log('Installing Commonplace '+COMMONPLACE_SOURCE.tag+' independently of Bantam.');
    log('Knowledge pack: about 3.52 GB, plus CPU Python dependencies. No generation model or GPU allocation.');
    if(!fs.existsSync(root)){
      staging=fs.mkdtempSync(path.join(dir,'.source-'));
      const checkout=path.join(staging,'Commonplace');
      await run('git',['clone','--depth','1','--branch',COMMONPLACE_SOURCE.tag,COMMONPLACE_SOURCE.url,checkout],{env:childEnv});
      const commit=await run('git',['rev-parse','HEAD'],{cwd:checkout,env:childEnv,capture:true});
      if(commit.trim()!==COMMONPLACE_SOURCE.commit)throw new Error('Commonplace release commit differs from its pinned identity; nothing will be installed.');
      fs.renameSync(checkout,root);
    }
    const commit=await run('git',['rev-parse','HEAD'],{cwd:root,env:childEnv,capture:true});
    if(commit.trim()!==COMMONPLACE_SOURCE.commit||!isCommonplace(root))throw new Error('Existing add-on checkout does not match the pinned Commonplace release; refusing to replace it.');
    try{await run('git',['diff','--quiet','HEAD','--'],{cwd:root,env:childEnv});}
    catch(error){throw new Error('The Commonplace add-on checkout contains local edits or cannot be checked. They were preserved; complete or review that setup before retrying. '+error.message);}
    // Failed dependency/download steps can be retried at the same pinned checkout.
    await run('npm',['ci','--ignore-scripts','--no-audit','--no-fund'],{cwd:root,env:childEnv});
    if(!fs.existsSync(pythonAt(root)))await run(python,['-m','venv',path.join(root,'.venv')],{env:childEnv});
    await run(pythonAt(root),['-m','pip','install','torch==2.13.0','torchvision==0.28.0','--index-url','https://download.pytorch.org/whl/cpu'],{cwd:root,env:childEnv});
    await run(pythonAt(root),['-m','pip','install','-r','requirements.txt'],{cwd:root,env:childEnv});
    const pack=path.resolve(env.BANTAM_COMMONPLACE_PACK||path.join(dir,'Commonplace-Knowledge'));
    let valid=false;
    if(fs.existsSync(path.join(pack,'manifest.json'))){
      try{await run(pythonAt(root),['scripts/prepare_store.py','--pack',pack,'--verify-only'],{cwd:root,env:childEnv});valid=true;}
      catch(error){if(env.BANTAM_COMMONPLACE_PACK)throw new Error('The supplied knowledge pack failed verification: '+error.message);}
    }
    if(!valid)await run(pythonAt(root),['scripts/download_pack.py','--dest',pack],{cwd:root,env:childEnv});
    if(!fs.existsSync(path.join(root,'.commonplace/config.json'))){
      await run(pythonAt(root),['scripts/prepare_store.py','--pack',pack],{cwd:root,env:childEnv});
    }
    if(!commonplaceInstalled({...env,BANTAM_COMMONPLACE_ROOT:root}).installed)throw new Error('Commonplace setup did not produce a ready local store; connection settings were not changed.');
    const configured=connectSettings(root,env);
    return {root,reused:false,configured};
  }finally{
    if(staging)fs.rmSync(staging,{recursive:true,force:true});
    fs.closeSync(handle);fs.unlinkSync(lock);
  }
}
export function commonplaceInstallMessage(result){
  return `Commonplace ${result.reused?'already installed':'installed'} at ${result.root}.\n`+
    `${result.configured?'Connection settings ready.':'Existing connection settings preserved.'}\n`+
    'Start the service in another terminal: bantam commonplace start\n'+
    'Then opt in with --commonplace or :commonplace on. Installation does not enable it or start a model.';
}
export async function startCommonplace({env=process.env,run=runCommonplaceProcess}={}){
  const status=commonplaceInstalled(env);
  if(!status.installed)throw new Error('Commonplace is not ready. Run: '+COMMONPLACE_INSTALL_HINT);
  const childEnv={...childEnvironment(env),COMMONPLACE_PYTHON:pythonAt(status.root)};
  // Match the caller's existing token-file override/connection settings.
  const saved=readSettings(env),tokenFile=env.COMMONPLACE_TOKEN_FILE||saved.tokenFile;
  const address=new URL(env.COMMONPLACE_URL||saved.url||'http://127.0.0.1:18486');
  if(address.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(address.hostname)||address.username||address.password||address.pathname!=='/'||address.search||address.hash)throw new Error('Commonplace requires a local HTTP origin.');
  const args=[path.join(status.root,'scripts/commonplace.mjs'),'serve','--port',address.port||'80'];
  if(tokenFile)args.push('--token-file',tokenFile);
  await run(process.execPath,args,{cwd:status.root,env:childEnv});
}
