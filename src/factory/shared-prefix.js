// Optional acceleration for independent, already leased llama-server requests.
// Every reader still sends its entire prompt. No answer, private suffix, or
// reference file is ever loaded from a previous job by this module.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { loopbackEndpoint } from "./worker-onboarding.js";
import { recordNativeRequest, stage } from "../workflow-profile.js";
import { addModelUsage, emptyModelUsage, usageFromResponse } from "../model-usage.js";

const minTokens = 512;
const digest = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const tokensOK = ids => Array.isArray(ids) && ids.length && ids.every(id => Number.isSafeInteger(id) && id >= 0);

function privateDirectory(directory) {
  if (!path.isAbsolute(directory) || !process.getuid) return false;
  const stat = fs.lstatSync(directory);
  return stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o777) === 0o700
    && fs.realpathSync(directory) === path.resolve(directory);
}

// A tokenizer can merge the last public bytes with the first private bytes.
// Stop before that token, even if all assignments happen to start alike.
export function exactPrefix(header, inputs) {
  if (!tokensOK(header) || inputs.length < 2) return [];
  let n = header.length;
  for (const ids of inputs) {
    if (!tokensOK(ids)) return [];
    n = Math.min(n, ids.length - 1);
    for (let i = 0; i < n; i++) if (ids[i] !== header[i]) { n = i; break; }
  }
  return header.slice(0, n);
}

// Accept only a single literal public section in a complete rendered prompt.
// Templates that rewrite the content keep the server's normal prompt cache.
function publicHeader(prompt, text, messages) {
  if (typeof prompt !== "string" || !text) return;
  const start = prompt.indexOf(text);
  if (start < 0 || start !== prompt.lastIndexOf(text)) return;
  if (messages) {
    const [system, user] = messages;
    if (messages.length !== 2 || system.role !== "system" || user.role !== "user"
        || !user.content.startsWith(text) || !prompt.startsWith(user.content, start)) return;
  }
  return prompt.slice(0, start + text.length);
}

export function createSlotSharing({ directory, endpoint, contextTokens, signal, hints = new Map() }) {
  if (!directory || process.env.BANTAM_MODEL_LOCK === "0" || !Number.isSafeInteger(contextTokens)
      || contextTokens <= minTokens) return null;
  const base = loopbackEndpoint(endpoint);
  const stats = { groups: 0, copies: 0, warm: 0, prefixTokens: 0, confirmed: 0,
    setupMs: 0, setupTokens: 0, setupCalls: 0, discarded: 0, bytes: 0,
    tokenizeMs: 0, prefillMs: 0, saveMs: 0, restoreMs: 0 };
  let usage = emptyModelUsage(), verified = false;
  const pending = new Map();
  let serial = Promise.resolve();
  try {
    if (!privateDirectory(directory)) stats.disabled = "private directory required";
  } catch { stats.disabled = "private directory unavailable"; }

  async function measure(key, work) {
    const start = performance.now();
    try { return await work(); }
    finally { stats[key] += Math.round(performance.now() - start); }
  }

  async function json(route, body, finish = false) {
    // A cancelled save can otherwise finish *after* cleanup. Drain started
    // file operations under a deadline before unlinking or releasing leases.
    const timeout = AbortSignal.timeout(finish ? 15000 : 30000);
    const r = await fetch(base + route, {
      redirect: "error", signal: !signal || finish ? timeout : AbortSignal.any([signal, timeout]),
      ...(body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!r.ok) {
      await r.body?.cancel();
      throw Error("Slot sharing unavailable");
    }
    return r.json();
  }
  const tokenize = async content => (await json("/tokenize", { content, add_special: true, parse_special: true })).tokens;

  async function copy(first, others, prompt) {
    signal?.throwIfAborted();
    const seed = await measure("prefillMs", () => json("/completion", { id_slot: first, prompt,
      cache_prompt: false, n_predict: 0, stream: false, temperature: 0 }));
    // Some server versions sample one token at zero budget. It never enters
    // a proposal or the snapshot. Account for it even if a later copy fails.
    const entry = usageFromResponse(seed);
    usage = addModelUsage(usage, entry);
    stats.setupTokens += entry.inputTokens;
    stats.setupCalls++;
    stats.discarded += entry.outputTokens;
    recordNativeRequest({ kind: "prefill", result: { usage: entry, timings: seed.timings, tokens: entry.outputTokens } });
    const count = seed.tokens_evaluated;
    if (seed.truncated || seed.id_slot !== first || !Number.isSafeInteger(count) || count < 1
        || (Array.isArray(prompt) && count !== prompt.length) || ![0, 1].includes(seed.tokens_predicted)
        || seed.timings?.cache_n !== 0 || seed.timings.prompt_n !== count) throw Error("Invalid prefill");
    signal?.throwIfAborted();
    const filename = "bantam-" + randomUUID() + ".bin";
    const file = path.join(directory, filename);
    const action = (id, name) => json("/slots/" + id + "?action=" + name, { filename }, true);
    try {
      const saved = await measure("saveMs", () => action(first, "save"));
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat && !verified) stats.disabled = "server probe missing, check --slot-save-path";
      if (!stat || saved.id_slot !== first || saved.filename !== filename || saved.n_saved !== count
          || !stat.isFile() || stat.uid !== process.getuid() || stat.size <= 0 || stat.size !== saved.n_written)
        throw Error("Invalid slot save");
      stats.bytes += stat.size;
      signal?.throwIfAborted();
      if (!others.length) return;
      const results = await measure("restoreMs", () => Promise.allSettled(others.map(async id => {
        const read = await action(id, "restore");
        if (read.id_slot !== id || read.filename !== filename || read.n_restored !== count
            || read.n_read !== stat.size) throw Error("Invalid slot restore");
      })));
      if (results.some(r => r.status === "rejected")) throw Error("Incomplete slot copy");
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  async function prepare(rows) {
    const slots = rows.map(r => r.slot);
    if (new Set(slots).size !== rows.length || !privateDirectory(directory)) throw Error("Invalid slot group");
    const [header, ...inputs] = await measure("tokenizeMs", () => Promise.all([tokenize(rows[0].header),
      ...rows.map(row => row.tokens ?? tokenize(row.prompt))]));
    const prefix = exactPrefix(header, inputs);
    if (prefix.length < minTokens) return;
    const eligible = [];
    for (const [i, row] of rows.entries()) {
      const ids = inputs[i];
      if (!Number.isSafeInteger(row.limit) || row.limit < 1 || ids.length + row.limit + 256 > contextTokens) continue;
      row.total = ids.length;
      // Hints can only skip an optimization. A previously occupied or
      // evicted slot is harmless because the server gets the full request.
      const key = base + "/" + row.slot;
      const old = hints.get(key);
      const n = Math.max(prefix.length, ids.length - 64);
      row.remember = () => hints.set(key, { n, hash: digest(ids.slice(0, n)) });
      if (old && old.n >= prefix.length && old.n <= ids.length && old.hash === digest(ids.slice(0, old.n))) {
        stats.warm++;
      } else eligible.push(row);
    }
    if (eligible.length < 2) return;
    const state = await json("/slots");
    if (!Array.isArray(state) || eligible.some(row => !state.some(s =>
      s.id === row.slot && s.is_processing === false && s.n_ctx >= contextTokens))) return;
    const [first, ...others] = eligible.map(row => row.slot);
    // Check the server's --slot-save-path with non-project text first.
    // A mistaken directory must never export a user's prompt there.
    if (!verified) {
      await copy(first, [], "Bantam");
      verified = true;
    }
    await copy(first, others, prefix);
    stats.groups++;
    stats.prefixTokens += prefix.length;
    stats.copies += others.length;
    for (const row of eligible) row.expected = prefix.length;
  }

  // A short rendezvous, never a barrier for the entire queue. A slow
  // preflight, failed worker or occupied slot must not block the others.
  function join(row) {
    let group = pending.get(row.header);
    if (!group) {
      group = [];
      pending.set(row.header, group);
      setTimeout(() => {
        pending.delete(row.header);
        const done = () => group.forEach(r => r.resolve());
        if (group.length < 2 || stats.disabled || signal?.aborted) return done();
        // Bound temporary storage to one snapshot at a time.
        serial = serial.then(async () => {
          if (stats.disabled || signal?.aborted) return;
          try { await measure("setupMs", () => stage("prompt.share", () => prepare(group))); }
          catch {
            if (!signal?.aborted) stats.disabled ??= "server or slot check failed";
            // A malformed receipt must not turn a partial restore into
            // a cache hit. Recompute each affected request in full.
            for (const r of group) r.cold = true;
          }
        }).finally(done);
      }, 12);
    }
    return new Promise(resolve => { row.resolve = resolve; group.push(row); });
  }

  return {
    stats, get usage() { return usage; },
    // Called under the reader's ordinary slot lease, after any native
    // context fitting. The caller supplies only its authorized public text.
    async before(text, body, rendered) {
      const slot = body.id_slot;
      if (stats.disabled || !body.cache_prompt || !Number.isSafeInteger(slot) || slot < 0
          || !text || Buffer.byteLength(text) < minTokens) return;
      if (body.messages && !rendered) {
        const { messages, chat_template_kwargs, reasoning_effort } = body;
        try {
          rendered = await json("/apply-template", { messages, chat_template_kwargs, reasoning_effort, add_generation_prompt: true });
        } catch { signal?.throwIfAborted(); return; }
      }
      const prompt = rendered?.prompt ?? body.prompt;
      const header = publicHeader(prompt, text, body.messages);
      if (!header) return;
      if (rendered?.tokens && rendered.tokens.length !== rendered.inputTokens) return;
      const row = { slot, header, prompt, tokens: rendered?.tokens, limit: body.max_tokens ?? body.n_predict };
      await join(row);
      signal?.throwIfAborted();
      if (row.cold) return { cold: true };
      return { observe(hit) {
        row.remember?.();
        if (row.expected && Number.isSafeInteger(hit) && hit >= row.expected && hit <= row.total) stats.confirmed++;
      } };
    },
  };
}
