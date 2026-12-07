import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {COMMONPLACE_SOURCE,commonplaceAddonDir,commonplaceInstalled,findCommonplaceRoot,
  installCommonplace,startCommonplace,commonplaceInstallMessage,runCommonplaceProcess} from '../src/commonplace-addon.js';
import {createCommonplaceTool,commonplaceEnabled} from '../src/commonplace.js';
import {ADDONS} from '../src/addons.js';

const supportedRuntime = {platform:'linux', nodeVersion:'22.0.0'};

function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-commonplace-addon-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const env={BANTAM_ADDONS_DIR:path.join(dir,'addons'),COMMONPLACE_CONFIG:path.join(dir,'connection.json')};
  return {dir,env};
}
function write(file,value=''){
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,value);
}
function source(root){
  write(path.join(root,'package.json'),JSON.stringify({name:'commonplace-research',version:'0.2.1'}));
  write(path.join(root,'scripts/commonplace.mjs'),'// fixture');
}
function ready(root){
  source(root);write(path.join(root,'.venv/bin/python'));
  fs.mkdirSync(path.join(root,'node_modules'),{recursive:true});
  write(path.join(root,'.commonplace/config.json'),'{}');
  write(path.join(root,'.commonplace/store/memory.sqlite'),'PRIVATE-NOTE-PRESERVE');
}
function runner(calls,{commit=COMMONPLACE_SOURCE.commit,fail}={}){
  return async(file,args,opts={})=>{
    const call={file,args,...opts};calls.push(call);
    if(fail?.(call))throw new Error('Fixture step failed');
    if(file==='git'&&args[0]==='clone')source(args.at(-1));
    if(file==='git'&&args[0]==='rev-parse')return commit;
    if(file==='npm')fs.mkdirSync(path.join(opts.cwd,'node_modules'),{recursive:true});
    if(args[0]==='-m'&&args[1]==='venv')write(path.join(args[2],'bin/python'));
    if(args[0]==='scripts/download_pack.py')write(path.join(args[2],'manifest.json'),'{}');
    if(args[0]==='scripts/prepare_store.py'&&!args.includes('--verify-only'))ready(opts.cwd);
    return '';
  };
}

test('Commonplace is an optional add-on with a discoverable explicit installer',()=>{
  const addon=ADDONS.find(a=>a.name==='commonplace');
  assert.equal(addon.installHint,'bantam addons install commonplace');
  assert.match(addon.what,/3.52 GB/);assert.equal(typeof addon.install,'function');
  assert.equal(commonplaceEnabled(undefined,{}),false);
});

test('the process runner captures command output and propagates failure',async()=>{
  assert.equal(await runCommonplaceProcess(process.execPath,['-e','process.stdout.write("pinned-commit\\n")'],{capture:true}),'pinned-commit');
  await assert.rejects(runCommonplaceProcess(process.execPath,['-e','process.exit(7)'],{capture:true}),/exited with 7/);
});

test('fresh install pins code, installs CPU dependencies, verifies the pack and configures access without enabling it',async t=>{
  const {env}=fixture(t),calls=[],logs=[];
  const result=await installCommonplace({...supportedRuntime,env,run:runner(calls),log:s=>logs.push(s)});
  assert.equal(result.reused,false);assert.equal(commonplaceInstalled(env).installed,true);
  assert.equal(commonplaceEnabled(undefined,env),false);
  const settings=JSON.parse(fs.readFileSync(env.COMMONPLACE_CONFIG));
  assert.equal(settings.root,result.root);assert.equal(settings.tokenFile,path.join(result.root,'.commonplace/token'));
  assert.equal(fs.statSync(env.COMMONPLACE_CONFIG).mode&0o777,0o600);
  assert.equal(calls.find(c=>c.args[0]==='clone').args[4],COMMONPLACE_SOURCE.tag);
  const firstNpm=calls.findIndex(c=>c.file==='npm');
  assert.ok(calls.slice(0,firstNpm).some(c=>c.args[0]==='rev-parse'));
  assert.ok(calls.some(c=>c.args.includes('https://download.pytorch.org/whl/cpu')));
  assert.equal(calls.filter(c=>c.args[0]==='scripts/download_pack.py').length,1);
  assert.ok(calls.some(c=>c.args[0]==='scripts/prepare_store.py'&&!c.args.includes('--verify-only')));
  assert.ok(calls.every(c=>c.env.CUDA_VISIBLE_DEVICES===''));
  assert.ok(!calls.some(c=>c.args.includes('serve')||c.file.includes('llama')));
  assert.ok(logs.join('\n').includes('3.52 GB'));
  assert.match(commonplaceInstallMessage(result),/bantam commonplace start/);
  assert.equal(fs.existsSync(path.join(commonplaceAddonDir(env),'.install.lock')),false);
});

test('existing configured checkout is reused with zero subprocesses, credential changes or memory changes',async t=>{
  const {dir,env}=fixture(t),root=path.join(dir,'existing/Commonplace');ready(root);
  const saved=JSON.stringify({url:'http://127.0.0.1:18486',tokenFile:path.join(root,'.commonplace/token'),captureJobs:false});
  write(env.COMMONPLACE_CONFIG,saved);
  const result=await installCommonplace({...supportedRuntime,env,run:()=>assert.fail('No download or installation allowed')});
  assert.equal(result.root,root);assert.equal(result.reused,true);
  assert.equal(fs.readFileSync(env.COMMONPLACE_CONFIG,'utf8'),saved);
  assert.equal(fs.readFileSync(path.join(root,'.commonplace/store/memory.sqlite'),'utf8'),'PRIVATE-NOTE-PRESERVE');
});

test('a source-identity mismatch stops before npm/pip or connection writes',async t=>{
  const {env}=fixture(t),calls=[];
  await assert.rejects(installCommonplace({...supportedRuntime,env,run:runner(calls,{commit:'0'.repeat(40)}),log(){}}),/pinned identity/);
  assert.ok(!calls.some(c=>c.file==='npm'||c.args.includes('pip')));
  assert.equal(fs.existsSync(env.COMMONPLACE_CONFIG),false);
  assert.equal(fs.existsSync(path.join(commonplaceAddonDir(env),'.install.lock')),false);
  assert.equal(fs.existsSync(path.join(commonplaceAddonDir(env),'Commonplace')),false);
});

test('dependency failure leaves a retryable pinned checkout and no new connection settings',async t=>{
  const {env}=fixture(t),calls=[];
  await assert.rejects(installCommonplace({...supportedRuntime,env,run:runner(calls,{fail:c=>c.file==='npm'}),log(){}}),/Fixture step failed/);
  assert.equal(fs.existsSync(env.COMMONPLACE_CONFIG),false);
  assert.equal(fs.existsSync(path.join(commonplaceAddonDir(env),'.install.lock')),false);
  const resumed=[];
  const result=await installCommonplace({...supportedRuntime,env,run:runner(resumed),log(){}});
  assert.equal(result.reused,false);assert.ok(!resumed.some(c=>c.args[0]==='clone'));
  assert.equal(commonplaceInstalled(env).installed,true);
});

test('a verified existing pack and existing writable store are not downloaded or initialized again',async t=>{
  const {env}=fixture(t),root=path.join(commonplaceAddonDir(env),'Commonplace');source(root);
  write(path.join(root,'.commonplace/config.json'),'{}');
  write(path.join(root,'.commonplace/store/memory.sqlite'),'PRIVATE-NOTE-PRESERVE');
  const pack=path.join(commonplaceAddonDir(env),'Commonplace-Knowledge');write(path.join(pack,'manifest.json'),'{}');
  const calls=[];await installCommonplace({...supportedRuntime,env,run:runner(calls),log(){}});
  assert.ok(calls.some(c=>c.args.includes('--verify-only')));
  assert.ok(!calls.some(c=>c.args[0]==='scripts/download_pack.py'));
  assert.ok(!calls.some(c=>c.args[0]==='scripts/prepare_store.py'&&!c.args.includes('--verify-only')));
  assert.equal(fs.readFileSync(path.join(root,'.commonplace/store/memory.sqlite'),'utf8'),'PRIVATE-NOTE-PRESERVE');
});

test('an interrupted managed pack download resumes; an invalid supplied pack is left alone',async t=>{
  const {dir,env}=fixture(t),pack=path.join(commonplaceAddonDir(env),'Commonplace-Knowledge');
  write(path.join(pack,'manifest.json'),'{}');const calls=[];
  await installCommonplace({...supportedRuntime,env,run:runner(calls,{fail:c=>c.args.includes('--verify-only')}),log(){}});
  assert.ok(calls.some(c=>c.args[0]==='scripts/download_pack.py'));
  const other={...env,COMMONPLACE_CONFIG:path.join(dir,'other.json'),BANTAM_ADDONS_DIR:path.join(dir,'other-addons'),BANTAM_COMMONPLACE_PACK:pack};
  const invalid=[];
  await assert.rejects(installCommonplace({...supportedRuntime,env:other,run:runner(invalid,{fail:c=>c.args.includes('--verify-only')}),log(){}}),/supplied knowledge pack/);
  assert.ok(!invalid.some(c=>c.args[0]==='scripts/download_pack.py'));
});

test('platform, Python and concurrent-install errors do not enable or configure the add-on',async t=>{
  const {env}=fixture(t);
  await assert.rejects(installCommonplace({...supportedRuntime,env,platform:'win32'}),/supports Linux/);
  await assert.rejects(installCommonplace({...supportedRuntime,env,nodeVersion:'20.0.0'}),/Node.js 22/);
  await assert.rejects(installCommonplace({...supportedRuntime,env,run:async()=>{throw new Error('Missing executable');}}),/Python 3.12/);
  write(path.join(commonplaceAddonDir(env),'.install.lock'),'999999\n');
  await assert.rejects(installCommonplace({...supportedRuntime,env,run:async()=>''}),/Another Commonplace installation/);
  assert.equal(fs.existsSync(env.COMMONPLACE_CONFIG),false);
  assert.equal(commonplaceEnabled(undefined,env),false);
});

test('service start uses the existing root, private token path and CPU environment without installing anything',async t=>{
  const {dir,env}=fixture(t),root=path.join(dir,'existing');ready(root);
  write(env.COMMONPLACE_CONFIG,JSON.stringify({root,url:'http://127.0.0.1:18500',tokenFile:path.join(root,'.commonplace/token')}));
  assert.equal(findCommonplaceRoot(env),root);
  const calls=[];await startCommonplace({env,run:async(...args)=>calls.push(args)});
  assert.equal(calls.length,1);assert.equal(calls[0][0],process.execPath);
  assert.deepEqual(calls[0][1],[path.join(root,'scripts/commonplace.mjs'),'serve','--port','18500','--token-file',path.join(root,'.commonplace/token')]);
  assert.equal(calls[0][2].env.COMMONPLACE_PYTHON,path.join(root,'.venv/bin/python'));
  assert.equal(calls[0][2].env.CUDA_VISIBLE_DEVICES,'');
  assert.equal(commonplaceEnabled(undefined,env),false);
});

test('operator installation is not reachable through a model memory query; recent browsing is read-only',async()=>{
  const calls=[],env={COMMONPLACE_CONFIG:'/missing/config'};
  const tool=createCommonplaceTool({env,config:{url:'http://127.0.0.1:18486',token:'fixture-token-not-a-real-secret'},
    fetchImpl:async(url,options)=>{calls.push(JSON.parse(options.body));return {ok:true,json:async()=>({session_id:'fixture',model_requests:0,result:{kind:'recent',records:[]}})};}});
  await assert.rejects(tool.answer('install'),/Use commonplace/);
  await tool.answer('recent');await tool.answer('recent 20');
  await assert.rejects(tool.answer('recent 21'),/1 to 20/);
  assert.deepEqual(calls.map(c=>[c.op,c.limit]),[['recent',10],['recent',20]]);
  await assert.rejects(tool.answer('note '+JSON.stringify({kind:'finding',text:'Unopened preview [P1].'})),/delivered/);
  await tool.close();
});
