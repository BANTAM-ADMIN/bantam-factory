import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Executor } from '../src/executor.js';

test('an absolute directory mistake can suggest a real project folder without running anything', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-root-'));
  t.after(() => fs.rmSync(home, {recursive:true, force:true}));
  const work = path.join(home,'project');
  fs.mkdirSync(path.join(work,'units'), {recursive:true});
  fs.writeFileSync(path.join(work,'config'),'not a directory');
  fs.symlinkSync(home, path.join(work,'external'), 'dir');
  const invocations=[];
  const exec = new Executor(work, {shellSandbox:'host', processRunner:async (file,argv)=>{
    invocations.push({file,argv});
    return {code:0,signal:null,stdout:'done',stderr:'',timedOut:false,bufferExceeded:false,aborted:false};
  }});
  const rejected = await exec.shell({c:'cd /units && python3 -c "import calc"'});
  assert.match(rejected,/^ERROR: shell already runs in workspace:/);
  assert.match(rejected,/relative directory.*cd units &&/);
  assert.match(rejected,/did not run/);
  for (const dir of ['/missing','/config','/external','/units/missing','/units/../external']) {
    const response = await exec.shell({c:'cd '+dir+' && echo run'});
    assert.match(response,/^ERROR: shell already runs in workspace:/);
    assert.doesNotMatch(response,/relative directory/);
  }
  assert.equal(invocations.length,0);
  assert.equal(exec.lastShellExecution,null);
  const valid = await exec.shell({c:'cd units && python3 -c "import calc"'});
  assert.equal(invocations.length,1);
  assert.ok(invocations[0].argv.includes('cd units && python3 -c "import calc"'));
  assert.match(valid.observation,/exit 0/);
});
