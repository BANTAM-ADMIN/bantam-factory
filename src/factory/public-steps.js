// The outer owner check always runs again. This saves a second container at
// a feedback boundary, for a fresh owner's private, disposable checkout only.
// The glob always has the original public.check.mjs. Nothing supplied by a
// worker is ever inserted into a command, name or list of extra tests.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const groupCommand = "node --test --test-concurrency=1 public*.check.mjs";
const hash = value => crypto.createHash("sha256").update(value).digest("hex");

export function publicSteps({ workspace, file, original, followUps, delivered, emit }) {
  if (!Array.isArray(followUps) || followUps.length < 1 || followUps.length > 15
      || !followUps.every(r=>r.public===true && typeof r.check==="string" && r.check.trim())
      || !/^[a-z][a-z0-9-]*\.mjs$/.test(file) || typeof original!=="string" || !original.trim())
    throw Error("expected only public steps for a single new module");
  const root = fs.realpathSync(workspace);
  const source = path.join(root,file);
  const check = path.join(root,"public.check.mjs");
  const proofs = new WeakMap();
  const read = target => {
    const stat=fs.lstatSync(target);
    if (!stat.isFile() || stat.size>128*1024*1024) throw Error("expected a plain owner file");
    return fs.readFileSync(target);
  };
  function active() {
    const n=delivered();
    if (!Number.isSafeInteger(n) || n<0 || n>followUps.length) throw Error("invalid delivered step count");
    if (n===0) return [];
    return n===followUps.length ? followUps.slice() : [followUps[n-1]];
  }
  function snapshot() {
    const files=fs.readdirSync(root).filter(n=>/^public.*\.check\.mjs$/.test(n));
    if (files.length!==1 || files[0]!=="public.check.mjs" || !read(check).equals(Buffer.from(original)))
      throw Error("unexpected public test set");
    return hash(read(source));
  }
  return {
    async run(work, execute) {
      if(fs.realpathSync(work)!==root) throw Error("wrong owner workspace");
      const rows=active(), digest=snapshot(), names=[], sequence=crypto.randomUUID();
      let result;
      try {
        for (const [i,row] of rows.entries()) {
          const target=path.join(root,"public.step-"+String(i+1).padStart(2,"0")+"-"+sequence+".check.mjs");
          const fd=fs.openSync(target,"wx",0o600);
          names.push(target);
          try { fs.writeFileSync(fd,row.check); } finally { fs.closeSync(fd); }
        }
        result=await execute();
        if (names.some((name,i)=>!read(name).equals(Buffer.from(rows[i].check))))
          throw Error("the public suite changed during verification");
      } finally {
        for(const name of names) fs.unlinkSync(name);
      }
      if(snapshot()!==digest) throw Error("the owner file changed during verification");
      const receipt=Object.freeze({source:digest, tests:Object.freeze([original,...rows.map(r=>r.check)].map(hash))});
      proofs.set(receipt,{rows,digest});
      emit({type:"factory_public_suite", ...receipt});
      return {result,receipt};
    },
    // Consume only a live, exact receipt. No model action or serialized
    // history can claim one. An ordinary check is the fallback for misses.
    consume(receipt,checks) {
      const record=proofs.get(receipt);
      if(!record)return false;
      proofs.delete(receipt);
      const expected=active();
      return record.rows.length===checks.length && expected.length===checks.length
        && checks.every((row,i)=>record.rows[i]===row && row===expected[i]
          && row.public===true && receipt.tests[i+1]===hash(row.check))
        && record.digest===snapshot();
    },
  };
}
