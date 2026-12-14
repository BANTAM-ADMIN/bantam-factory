// Local workers have independent workspaces, journals and model slot leases.
// Spread their synchronous Git, validation and fsync work across a few event
// loops. Only the coordinator may release owners into the shared candidate.
import { Worker } from "node:worker_threads";
import { AsyncResource } from "node:async_hooks";
import { mergeWorkerProfile, profiling } from "../workflow-profile.js";

export function ownerPool(size, signal) {
  if (!Number.isSafeInteger(size) || size < 2 || size > 8) throw Error("expected 2 to 8 owner threads");
  const threads = [];
  let sequence = 0;
  let closed = false;
  function create() {
    const thread = new Worker(new URL("./swarm-owner-thread.js", import.meta.url));
    const member = { thread, pending: new Map(), failed: false };
    const fail = error => {
      member.failed = true;
      for (const pending of member.pending.values()) pending.finish(error);
      member.pending.clear();
    };
    thread.on("error", fail);
    thread.on("exit", code => fail(Error("owner worker exited " + code)));
    thread.on("message", ({ ticket, type, data, profile }) => {
      const pending = member.pending.get(ticket);
      if (!pending) return;
      pending.receive(type, data, profile);
    });
    threads.push(member);
    return member;
  }
  function abort() {
    for (const m of threads) if (!m.failed) m.thread.postMessage({ type: "abort" });
  }
  signal?.addEventListener("abort", abort, { once: true });
  return {
    run({ signal: ignored, toolMenus, onAction, onAgentSettled, ...options }) {
      if (closed) throw Error("owner pool closed");
      signal?.throwIfAborted();
      const available = threads.filter(t => !t.failed);
      const member = threads.length < size ? create()
        : available.sort((a, b) => a.pending.size - b.pending.size)[0];
      if (!member) throw Error("no healthy owner workers");
      const { thread, pending } = member;
      const ticket = ++sequence;
      return new Promise((resolve, reject) => {
        let failure;
        const finish = (error, value) => {
          pending.delete(ticket);
          if (error || failure) reject(error ?? failure);
          else resolve(value);
        };
        const receive = AsyncResource.bind((type, value, profile) => {
          if (type === "action") {
            try { if (!failure) onAction(value); }
            catch (error) {
              failure = error;
              thread.postMessage({ type: "abort", ticket });
            }
          } else if (type === "settled") onAgentSettled?.();
          else {
            if (profile) mergeWorkerProfile(profile);
            finish(type === "error" ? Error(value) : null, value);
          }
        });
        pending.set(ticket, { finish, receive });
        try { thread.postMessage({ type: "start", ticket, options, measure: profiling() }); }
        catch (error) { finish(error); }
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      signal?.removeEventListener("abort", abort);
      await Promise.all(threads.map(m => m.thread.terminate()));
    },
  };
}
