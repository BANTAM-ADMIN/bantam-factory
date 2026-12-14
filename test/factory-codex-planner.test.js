import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CodexAppServer } from '../src/codex-transport.js';
import { runFactoryCommand } from '../src/factory-cli.js';

const fixture = fileURLToPath(new URL('./fixtures/fake-codex-app-server.js',import.meta.url));

test('Codex plans up to 48 supplied interfaces through the actual transport without seeing check contents',async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-private-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const ids=Array.from({length:48},(_,i)=>'owner-'+i);
  for (const id of ids.concat('release')) fs.writeFileSync(path.join(root,id+'.check.mjs'),"// private-sentinel\n");
  let out='',err='',dir,closed=0,received=[],started;
  const invoke = (...extra)=>runFactoryCommand(['factory','swarm','plan','Build reading helpers','--checks-dir',root,
    '--codex','--model','gpt-swarm-test','--effort','high',...extra],{
    cwd:root,stdout:{write:text=>{out+=text}},stderr:{write:text=>{err+=text}},
    connectPlanner:options=>{
      dir=options.cwd;
      assert.notEqual(dir,root);
      assert.deepEqual(fs.readdirSync(dir),[]);
      const server=new CodexAppServer({...options,command:process.execPath,commandArgs:[fixture]});
      const request=server.request.bind(server);
      server.request=(method,params)=>{
        if(method==='thread/start') started=params;
        if(method==='turn/start') received.push(params);
        return request(method,params);
      };
      return {complete:server.complete.bind(server),close:()=>{closed++;server.close()}};
    },
  });
  assert.equal(await invoke(),0,err);
  const plan=JSON.parse(out);
  assert.equal(plan.modules.length,48);
  assert.equal(plan.releaseTest,path.join(root,'release.check.mjs'));
  assert.equal(started.ephemeral,true);
  assert.equal(started.sandbox,'read-only');
  assert.equal(received.length,1);
  assert.equal(received[0].effort,'high');
  assert.match(JSON.stringify(received),/Build reading helpers/);
  assert.doesNotMatch(JSON.stringify(received),/private-sentinel|bantam-private-|\.check\.mjs/);
  assert.equal(closed,1);
  assert.equal(fs.existsSync(dir),false);
  assert.equal(await invoke('--endpoint','http://127.0.0.1:1'),2);
  assert.match(err,/choose --codex/);
  fs.writeFileSync(path.join(root,'excess.check.mjs'),'// no');
  assert.equal(await invoke(),2);
  assert.match(err,/at most 48/);
  assert.equal(received.length,1);
  assert.equal(closed,2);
  assert.equal(fs.existsSync(dir),false);
});
