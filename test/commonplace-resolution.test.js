import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {snapshotCommonplaceWorkspace,captureCommonplaceDiff} from '../src/commonplace-resolution.js';
import {buildCommonplaceExperience} from '../src/commonplace-experience.js';
import {checkWorkspace,snapshotTree} from '../src/scope-guard.js';
import {createCommonplaceTool} from '../src/commonplace.js';
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const temp=t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-resolution-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
const result=()=>({done:true,summary:'Guarded queued callbacks after disposal.',verification:{status:'pass',detail:'Five checks passed.'},integrity:{clean:true},
 turns:[{action:{a:'write_file',p:'adapter.mjs'},editApplied:true,observation:'Applied.'}]});

test('net patch reconstructs creates, deletes, multiple edits, shell changes and executable mode without touching the workspace index',t=>{
 const dir=temp(t),replay=temp(t);
 for(const root of [dir,replay]){fs.writeFileSync(path.join(root,'adapter.mjs'),'old\r\n');fs.writeFileSync(path.join(root,'gone.txt'),'delete me');}
 execFileSync('git',['init','-q'],{cwd:dir});execFileSync('git',['add','.'],{cwd:dir});
 const index=fs.readFileSync(path.join(dir,'.git/index')),before=snapshotCommonplaceWorkspace(dir);
 fs.writeFileSync(path.join(dir,'adapter.mjs'),'intermediate\n');fs.writeFileSync(path.join(dir,'adapter.mjs'),'final\r\n');
 fs.rmSync(path.join(dir,'gone.txt'));execFileSync('sh',['-c',"printf 'created\\n' > new.txt"],{cwd:dir});fs.chmodSync(path.join(dir,'new.txt'),0o755);
 const patch=captureCommonplaceDiff(before,dir);assert.equal(patch.status,'complete');assert.equal(patch.truncated,false);
 assert.deepEqual(fs.readFileSync(path.join(dir,'.git/index')),index);assert.equal(patch.sha256,sha(patch.text));
 execFileSync('git',['apply','--unsafe-paths','-'],{cwd:replay,input:patch.text});
 for(const file of ['adapter.mjs','new.txt'])assert.deepEqual(fs.readFileSync(path.join(replay,file)),fs.readFileSync(path.join(dir,file)));
 assert.equal(fs.existsSync(path.join(replay,'gone.txt')),false);assert.ok(fs.statSync(path.join(replay,'new.txt')).mode&0o111);
 assert.equal(patch.files.find(f=>f.path==='adapter.mjs').before_sha256,sha('old\r\n'));
});

test('reverted edits have no net patch; an existing dirty change is baseline, not credited to this run',t=>{
 const dir=temp(t);fs.writeFileSync(path.join(dir,'adapter.mjs'),'already dirty\n');const before=snapshotCommonplaceWorkspace(dir);
 fs.writeFileSync(path.join(dir,'adapter.mjs'),'temporary\n');fs.writeFileSync(path.join(dir,'adapter.mjs'),'already dirty\n');
 const patch=captureCommonplaceDiff(before,dir);assert.equal(patch.text,'');assert.equal(patch.changed_files,0);assert.equal(patch.status,'complete');
});

test('limits, binary files and symlinks are explicit partial evidence; missing baseline is unavailable',t=>{
 const dir=temp(t),outside=temp(t);fs.writeFileSync(path.join(outside,'secret'),'must not copy');fs.symlinkSync(outside,path.join(dir,'link'));
 fs.mkdirSync(path.join(dir,'.commonplace'));fs.writeFileSync(path.join(dir,'.commonplace','memory'),'must not copy');
 fs.writeFileSync(path.join(dir,'binary'),Buffer.from([0,1,2]));fs.writeFileSync(path.join(dir,'adapter.mjs'),'old\n');
 const before=snapshotCommonplaceWorkspace(dir);fs.writeFileSync(path.join(dir,'adapter.mjs'),'新'.repeat(4000)+'\n');
 const patch=captureCommonplaceDiff(before,dir);assert.equal(patch.status,'partial');assert.equal(patch.truncated,true);
 assert.ok(Buffer.byteLength(patch.text)<=4000);assert.ok(patch.bytes>4000);assert.equal(patch.omitted_files,2);
 assert.ok(!patch.text.includes('must not copy'));assert.equal(captureCommonplaceDiff(null,dir).status,'unavailable');
});

test('outcome explanation and exact checker scope remain separate from verification and legacy unspecified scope',t=>{
 const dir=temp(t);fs.writeFileSync(path.join(dir,'adapter.mjs'),'old\n');fs.writeFileSync(path.join(dir,'queue.mjs'),'protected\n');
 const before=snapshotCommonplaceWorkspace(dir),guard=snapshotTree(dir);fs.writeFileSync(path.join(dir,'adapter.mjs'),'fixed\n');
 const r=result();r.integrity=checkWorkspace(guard,dir,{editable:['adapter.mjs']});
 const p=buildCommonplaceExperience({task:'Fix the adapter.',workspace:dir,result:r,baseline:before});
 assert.equal(p.schema,2);assert.equal(p.resolution.diff.status,'complete');assert.match(p.resolution.diff.text,/\+fixed/);
 assert.equal(p.resolution.outcome.text,r.summary);assert.equal(p.resolution.outcome.sha256,sha(r.summary));
 const scope=JSON.parse(p.resolution.integrity_scope.detail);assert.deepEqual(scope.editable,['adapter.mjs']);assert.match(scope.protected,/outside those prefixes/);
 r.integrity={clean:true};assert.equal(buildCommonplaceExperience({task:'Fix',result:r,workspace:dir}).resolution.integrity_scope.status,'unspecified');
});

test('lookup-only configurations do no snapshot IO',()=>{
 for(const config of [{captureJobs:false},{}]){
  let reads=0;const tool=createCommonplaceTool({config,readFile(){reads++;return '{"captureJobs":false}';},fetchImpl(){throw Error('No request');}});
  assert.equal(tool.prepareRun('/nonexistent-workspace'),null);assert.equal(reads,config.captureJobs===false?0:1);
 }
});
