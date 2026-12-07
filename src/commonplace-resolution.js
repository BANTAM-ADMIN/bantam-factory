// Per-run byte evidence. Never changes the user's Git index or follows symlinks.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {isGeneratedPath} from './scope-guard.js';

const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const policy='Authored regular UTF-8 files only; generated/dependency/VCS paths and symlinks excluded. Limits: 2000 entries, 256 KiB/file, 8 MiB/snapshot, 8 changed files, 4000 patch bytes. Captures net bytes, not authorship or intermediate edits.';

export function snapshotCommonplaceWorkspace(workspace) {
  const root=path.resolve(workspace??process.cwd()),files=new Map(),omitted=new Set();
  let bytes=0,entries=0;
  try { walk(root);return {files,omitted}; }
  catch { return {unavailable:true}; }
  function walk(dir) {
    for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
      const absolute=path.join(dir,entry.name),rel=path.relative(root,absolute).split(path.sep).join('/');
      if(isGeneratedPath(rel)||rel.split('/').includes('.commonplace'))continue;
      if(++entries>2000)throw Error('Snapshot entry limit');
      if(entry.isDirectory()){walk(absolute);continue;}
      if(!entry.isFile()||entry.isSymbolicLink()||rel.length>240){omitted.add(rel);continue;}
      const stat=fs.lstatSync(absolute);
      if(stat.size>256*1024||bytes+stat.size>8*1024*1024){omitted.add(rel);continue;}
      // O_NOFOLLOW also rejects a regular file swapped for a symlink since readdir.
      const fd=fs.openSync(absolute,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
      let content;try{
        const live=fs.fstatSync(fd);if(!live.isFile()||live.size>256*1024)throw Error('Snapshot file changed');
        content=fs.readFileSync(fd);
      }finally{fs.closeSync(fd);}
      const text=content.toString('utf8');
      if(content.includes(0)||!Buffer.from(text).equals(content)){omitted.add(rel);continue;}
      bytes+=content.length;files.set(rel,{content,sha256:sha(content),mode:stat.mode&0o777});
    }
  }
}

export function captureCommonplaceDiff(before,workspace) {
  const unavailable=()=>({status:'unavailable',policy,files:[],text:'',sha256:null,bytes:0,truncated:false,changed_files:null,omitted_files:null});
  if(!before||before.unavailable)return unavailable();
  const after=snapshotCommonplaceWorkspace(workspace);
  if(after.unavailable)return unavailable();
  const omitted=new Set([...before.omitted,...after.omitted]);
  const changed=[...new Set([...before.files.keys(),...after.files.keys()])].sort().filter(p=>!omitted.has(p)
    &&(before.files.get(p)?.sha256!==after.files.get(p)?.sha256||before.files.get(p)?.mode!==after.files.get(p)?.mode));
  const selected=changed.slice(0,8),files=selected.map(p=>({path:p,before_sha256:before.files.get(p)?.sha256??null,
    after_sha256:after.files.get(p)?.sha256??null,before_mode:before.files.get(p)?.mode??null,after_mode:after.files.get(p)?.mode??null}));
  let temp;
  try{
    temp=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-memory-diff-'));
    const git=args=>execFileSync('git',args,{cwd:temp,encoding:'utf8',timeout:10000,maxBuffer:20*1024*1024,
      env:{...process.env,GIT_DIR:path.join(temp,'.git'),GIT_WORK_TREE:temp,GIT_INDEX_FILE:path.join(temp,'.git/index'),GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null',GIT_CONFIG_COUNT:'0'}});
    const write=(p,entry)=>{const dest=path.join(temp,p);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,entry.content);fs.chmodSync(dest,entry.mode);};
    git(['init','-q']);
    for(const p of selected)if(before.files.has(p))write(p,before.files.get(p));
    git(['-c','core.autocrlf=false','add','--all','--force','.']);
    for(const p of selected)if(before.files.has(p))fs.rmSync(path.join(temp,p),{force:true});
    for(const p of selected)if(after.files.has(p))write(p,after.files.get(p));
    const present=selected.filter(p=>after.files.has(p));
    if(present.length)git(['-c','core.autocrlf=false','add','--intent-to-add','--force','--',...present]);
    const full=git(['-c','core.autocrlf=false','-c','core.quotePath=true','diff','--text','--no-ext-diff','--no-textconv','--no-renames','--src-prefix=a/','--dst-prefix=b/','--','.']);
    const bytes=Buffer.byteLength(full),truncated=bytes>4000;
    // Decode only complete UTF-8 characters. A clipped patch is never called complete.
    let text=full;if(truncated){const buffer=Buffer.from(full);let end=4000;while((buffer[end]&0xc0)===0x80)end--;text=buffer.subarray(0,end).toString('utf8');}
    return {status:truncated||omitted.size||changed.length>8?'partial':'complete',policy,files,text,sha256:sha(full),bytes,truncated,
      changed_files:changed.length,omitted_files:omitted.size+Math.max(0,changed.length-8)};
  }catch{return unavailable();}
  finally{if(temp)fs.rmSync(temp,{recursive:true,force:true});}
}
