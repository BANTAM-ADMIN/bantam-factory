import { stage } from "../workflow-profile.js";

// The outer scheduler counts an owner until its independent checks finish.
// Release a model permit only when the inner agent and its slot lease end.
// Injected runners may omit this signal. The finally path handles both cases.
export function agentAdmission(limit, signal) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error("invalid model admission limit");
  let free = limit;
  const waiters = [];
  const abort = () => {
    for (const w of waiters.splice(0)) w.reject(signal.reason);
  };
  const acquire = () => {
    signal?.throwIfAborted();
    if (free > 0) { free--; return; }
    if (!waiters.length) signal?.addEventListener("abort", abort, { once: true });
    return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
  };
  return async function admitted(run) {
    await stage("schedule.admission", acquire);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (waiters.length) {
        waiters.shift().resolve();
        if (!waiters.length) signal?.removeEventListener("abort", abort);
      } else free++;
    };
    try {
      signal?.throwIfAborted();
      return await run(release);
    } finally { release(); }
  };
}

// Longest remaining dependency chain first. A stable sort keeps the operator's
// plan order for ties. This is applied only to an already validated DAG.
export function priorityOrder(modules) {
  const consumers = new Map(modules.map(m => [m.id, []]));
  for (const m of modules) for (const id of m.deps) consumers.get(id).push(m.id);
  const depth = new Map();
  function rank(id) {
    if (depth.has(id)) return depth.get(id);
    let value = 0;
    for (const next of consumers.get(id)) value = Math.max(value, 1 + rank(next));
    depth.set(id, value);
    return value;
  }
  return [...consumers.keys()].sort((a, b) => rank(b) - rank(a));
}
