// The multi-slot era contract: a server with N slots admits N concurrent
// runs, the N+1th waits, and a dead holder's slot is stolen. Capacity is
// injectable so tests never depend on what happens to be serving locally.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { acquireModelLock, probeSlotCapacity } from "../src/model-lock.js";

function dir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "slotlock-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

test("two slots admit two holders; the third waits until one releases", async (t) => {
  const lockDir = dir(t);
  const a = await acquireModelLock({ endpoint: "http://localhost:9099", lockDir, pollMs: 20, slots: 2 });
  const b = await acquireModelLock({ endpoint: "http://localhost:9099", lockDir, pollMs: 20, slots: 2 });
  assert.ok(a && b, "both acquired");
  assert.notEqual(a.path, b.path, "distinct slot files");
  let third = null;
  const thirdP = acquireModelLock({ endpoint: "http://localhost:9099", lockDir, pollMs: 20, slots: 2 }).then((l) => (third = l));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(third, null, "third holder waits at capacity");
  a.release();
  await thirdP;
  assert.ok(third, "third proceeds after a release");
  b.release(); third.release();
});

test("a dead holder's slot is stolen even at capacity 2", async (t) => {
  const lockDir = dir(t);
  const a = await acquireModelLock({ endpoint: "http://localhost:9099", lockDir, pollMs: 20, slots: 2 });
  // fake a dead second holder
  const corpse = a.path.replace(/\.lock$/, "") + ".slot1.lock";
  fs.writeFileSync(a.path.includes(".slot") ? a.path : corpse, JSON.stringify({ pid: 999999999, startedAt: "x" }));
  const b = await acquireModelLock({ endpoint: "http://localhost:9099", lockDir, pollMs: 20, slots: 2 });
  assert.ok(b, "corpse slot stolen");
  a.release(); b.release();
});

test("workers prefer higher slots and can fill the whole pool after the lead yields", async t => {
  const opts = { endpoint: "http://localhost:9099", slots: 3, lockDir: dir(t), pollMs: 5 };
  const lead = await acquireModelLock(opts);
  assert.equal(lead.slot, 0);
  lead.release();
  const get = () => acquireModelLock({ ...opts, preferHighSlots: true });
  const workers = await Promise.all([get(), get(), get()]);
  assert.deepEqual(workers.map(w => w.slot), [2, 1, 0]);
  const pending = get();
  workers[1].release();
  const next = await pending;
  assert.equal(next.slot, 1);
  for (const w of [workers[0], workers[2], next]) w.release();
  const resumed = await acquireModelLock(opts);
  assert.equal(resumed.slot, 0);
  resumed.release();
});

test("probeSlotCapacity: live count when the server answers, 1 when it cannot", async () => {
  assert.equal(await probeSlotCapacity("http://x", { fetchImpl: async () => ({ ok: true, json: async () => [{}, {}, {}, {}] }) }), 4);
  assert.equal(await probeSlotCapacity("http://x", { fetchImpl: async () => { throw new Error("down"); } }), 1);
  assert.equal(await probeSlotCapacity("http://x", { fetchImpl: async () => ({ ok: false }) }), 1);
});

test("aborting a waiting owner ends its wait without releasing the active owner", async t => {
  const options = {endpoint: "http://localhost:9099", slots: 1, lockDir: dir(t)};
  const active = await acquireModelLock(options);
  t.after(() => active.release());
  const cancel = new AbortController();
  const waiting = acquireModelLock({...options, signal: cancel.signal, onWait: () => cancel.abort()});
  await assert.rejects(waiting, {name: "AbortError"});
  assert.ok(fs.existsSync(active.path));
});

test("spare leases take an idle high slot or return immediately even while a writer holds capacity", async t=>{
  const options={lockDir:dir(t),endpoint:'http://localhost:9099',slots:3};
  const writer=await acquireModelLock(options);
  const review=await acquireModelLock({...options,trySpare:true});
  const other=await acquireModelLock(options);
  try {
    assert.equal(writer.slot,0);
    assert.equal(review.slot,2);
    assert.equal(other.slot,1);
    const signal=AbortSignal.timeout(1000);
    assert.equal(await acquireModelLock({...options,trySpare:true,signal}),null);
    review.release();
    const loan=await acquireModelLock({...options,trySpare:true});
    assert.equal(loan.slot,2);
    loan.release();
  } finally {writer.release();other.release();}
});

import { ModelClient } from "../src/model.js";

test("a short owner releases its lease before diagnostics and must reacquire for a repair", async t=>{
  const endpoint="http://127.0.0.1:35219/test-"+process.pid;
  const client=new ModelClient({endpoint,model:'Qwen4-35B-A3B-Heretic',profile:'qwen4-native',apiUrl:null});
  t.after(()=>client.close());
  const spare=()=>acquireModelLock({endpoint,slots:1,trySpare:true});
  let notifications=0, count=0;
  client._completeTurn=async prompt=>{
    count++;
    assert.equal(await spare(),null);
    if(prompt==="throw") throw Error("failed call");
    return prompt;
  };
  await client.withTurnLeases(1,()=>notifications++,async()=>{
    assert.equal(await client.complete("write"),"write");
    assert.equal(notifications,1);
    const peer=await spare();
    assert.ok(peer);
    try {
      await assert.rejects(client.complete("blocked repair",{signal:AbortSignal.timeout(50)}),{name:'AbortError'});
      assert.equal(count,1);
    } finally {peer.release();}
    assert.equal(await client.complete("repair"),"repair");
    assert.equal(notifications,1);
    await assert.rejects(client.complete("throw"),/failed call/);
    const reclaimed=await spare();
    assert.ok(reclaimed);
    reclaimed.release();
  });
  assert.equal(count,3);
  assert.equal(notifications,1);
});
