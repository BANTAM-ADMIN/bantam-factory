// A policy may change the order in which READY owners are considered. It
// cannot edit a task, select a new worker, or weaken a dependency or check.
import fs from "node:fs";

export const factors = ["work", "verify", "chain", "depth", "fan", "unlock", "subtree"];

export function validateWeights(weights) {
  if (!weights || typeof weights !== "object" || Array.isArray(weights) ||
      Object.keys(weights).length !== factors.length || factors.some(k =>
        !Number.isSafeInteger(weights[k]) || Math.abs(weights[k])>12))
    throw Error("dispatch weights must be one integer in -12..12 for each scheduling factor");
  return weights;
}

export function readPolicy(file) {
  const payload = JSON.parse(fs.readFileSync(file,"utf8"));
  if (payload?.schema !== 1 || Object.keys(payload).some(k=>!["schema","weights","costs"].includes(k)))
    throw Error("unsupported dispatch policy");
  validateWeights(payload.weights);
  if (payload.costs !== undefined && (!payload.costs || typeof payload.costs !== "object"
      || Array.isArray(payload.costs) || Object.values(payload.costs).some(row =>
        ![row?.work,row?.verify].every(v=>Number.isFinite(v)&&v>0&&v<=1e8))))
    throw Error("invalid per-owner cost estimates");
  return payload;
}

export function schedulingInputs(modules, costs = {}) {
  return modules.map(m => {
    const prior = Object.hasOwn(costs, m.id) ? costs[m.id] : null;
    const steps = 1 + (m.followUps?.length ?? 0);
    // Use only public input sizes and the number of scheduled checkpoints.
    // No check outcome, future request text, or candidate source is needed.
    const chars = (m.brief?.length ?? 0) + (m.requirements?.length ?? 0) + (m.check?.length ?? 0);
    const work = prior?.work ?? (steps * (1400 + Math.min(8000,chars) * 0.8) + 900*m.deps.length);
    const verify = prior?.verify ?? (600 + steps * 470);
    return {id:m.id, deps:m.deps, work, verify};
  });
}

export function schedulingFeatures(jobs) {
  const children = new Map(jobs.map(m=>[m.id, []]));
  for (const job of jobs) for (const id of job.deps) children.get(id).push(job);
  const memo = new Map();
  function row(job) {
    if (memo.has(job.id)) return memo.get(job.id);
    const downstream = children.get(job.id);
    let chain = 0, depth = 0, unlock = 0, subtree = 0;
    for (const child of downstream) {
      const next = row(child);
      chain = Math.max(chain,next.chain);
      depth = Math.max(depth,next.depth);
      unlock += 1 / child.deps.length;
      // Split downstream mass across direct parents to avoid counting an
      // entire shared subtree once for every route through a diamond.
      subtree += (child.work+child.verify+next.subtree)/child.deps.length;
    }
    const r = {work: job.work, verify: job.verify, chain: job.work+job.verify+chain,
      depth:depth+1, fan:downstream.length, unlock:unlock/job.work, subtree};
    memo.set(job.id,r);
    return r;
  }
  const rows = jobs.map(row);
  for (const name of factors) {
    const peak = rows.reduce((v,r)=>Math.max(v,r[name]),0);
    if (peak) for (const r of rows) r[name] /= peak;
  }
  return rows;
}

export function rankedIndices(features,weights) {
  const scores = features.map(r => factors.reduce((s,k)=>s + r[k]*weights[k], 0));
  return features.map((_,i)=>i).sort((a,b)=>scores[b] - scores[a]);
}

export function policyOrder(modules, policy) {
  const jobs = schedulingInputs(modules,policy.costs);
  const rows = schedulingFeatures(jobs);
  return rankedIndices(rows,validateWeights(policy.weights)).map(i=>jobs[i].id);
}
