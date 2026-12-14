import { modelUsageDelta } from "../model-usage-snapshot.js";
import { localBusySlots } from "./swarm-cell.js";

// Durations for concurrent requests overlap. Weight the reported per-request
// rates by their own phase times. Never add them up as a GPU throughput figure.
function timingTotals(model, from, total) {
  for (const record of model?.requestRecords ?? []) {
    if (record.index < from || record.status !== "ok") continue;
    const t = record.response?.normalized?.timings;
    if (!t || t.measured) continue;
    for (const name of ["prompt", "predicted"]) {
      const ms = t[name + "_ms"], rate = t[name + "_per_second"];
      if (!(Number.isFinite(ms) && ms > 0 && Number.isFinite(rate) && rate >= 0)) continue;
      total[name].ms += ms;
      total[name].weighted += ms * rate;
    }
  }
}

export function startChatProfile({ info, model, before, start, sample = localBusySlots, now = Date.now, interval = 300 }) {
  const from = model.requestCursor?.() ?? 0;
  const { slots, endpoint } = info;
  const clock = new AbortController();
  const server = { prompt: { ms: 0, weighted: 0 }, predicted: { ms: 0, weighted: 0 } };
  const busyMs = Array(slots + 1).fill(0);
  let last = now(), count = 0, peak = null, timer, current = null, workerMs = 0;
  const change = value => {
    const time = now();
    if (current !== null) busyMs[current] += Math.max(0, time - last);
    last = time;
    current = Number.isSafeInteger(value) && value >= 0 && value <= slots ? value : null;
    if (current !== null) { peak = Math.max(peak ?? 0, value); count++; }
  };
  const poll = async () => {
    let busy = null;
    try { busy = await sample(endpoint, slots, clock.signal); } catch { /* optional telemetry */ }
    if (clock.signal.aborted) return;
    change(busy);
    timer = setTimeout(poll, interval);
    timer.unref?.();
  };
  void poll();
  return {
    busy: () => current,
    worker: worker => timingTotals(worker, 0, server),
    round: elapsed => { workerMs += elapsed; },
    finish() {
      clearTimeout(timer);
      clock.abort();
      change(null);
      timingTotals(model, from, server);
      const elapsedMs = Math.max(1, last - start);
      const usage = modelUsageDelta(before, model.usageTotals);
      const fresh = usage.inputTokens && usage.cacheMissTokens + usage.cacheHitTokens === usage.inputTokens
        ? usage.cacheMissTokens : null;
      const span = busyMs.reduce((s, n) => s + n, 0);
      const slotTime = busyMs.reduce((s, ms, i) => s + ms * i, 0);
      const reported = v => v.ms ? Math.round(v.weighted / v.ms) : null;
      return {
        elapsedMs, workerMs, requests: usage.requests, output: usage.outputTokens, fresh,
        cached: fresh == null ? null : usage.cacheHitTokens,
        freshPerSecond: fresh == null ? null : Math.round(1000 * fresh / elapsedMs),
        outputPerSecond: Math.round(1000 * usage.outputTokens / elapsedMs),
        serverPrefill: reported(server.prompt), serverDecode: reported(server.predicted),
        slots, samples: count, busyMs, peak, average: span ? slotTime / span : null,
        fullPercent: span ? Math.round(100 * busyMs[slots] / span) : null,
      };
    },
  };
}

export function profileDetails(p) {
  const seconds = ms => (ms / 1000).toFixed(1) + "s";
  const lines = ["  Last request  " + seconds(p.elapsedMs) + (p.workerMs
    ? "  ·  workers " + seconds(p.workerMs) + "  ·  lead + tools " + seconds(Math.max(0, p.elapsedMs - p.workerMs)) : "  ·  lead only")];
  const row = (label, input, output, kind) => {
    const rates = [];
    if (input != null) rates.push(input + " " + kind + " t/s");
    if (output != null) rates.push(output + " out t/s");
    if (rates.length) lines.push("    " + label + "   " + rates.join(" · "));
  };
  row("End to end", p.freshPerSecond, p.outputPerSecond, "fresh");
  row("Per slot  ", p.serverPrefill, p.serverDecode, "prefill");
  if (p.average !== null) lines.push("    Server       " + p.peak + "/" + p.slots + " busy peak · "
    + p.average.toFixed(1) + " avg · " + p.fullPercent + "% full");
  return lines.join("\n");
}
