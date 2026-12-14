// Read-only terminal view for a running or recorded module swarm. A frame uses
// the same audited events as Factory floor. Never render prompts, tool arguments,
// file contents or command output from evidence blobs.
import fs from "node:fs";
import path from "node:path";
import { factoryFrameAt } from "./traveler.js";

const colors = {
  gold: "38;2;231;169;60", blue: "38;2;130;170;190", paper: "38;2;223;219;208",
  dim: "38;2;145;150;164", green: "38;2;63;185;132", red: "38;2;242;105;91",
};
const tint = { working: "gold", checking: "blue", held: "red", passed: "green", queued: "paper", waiting: "dim" };
const priority = Object.keys(tint);
const clean = text => String(text ?? "").replace(/[^\x20-\x7e]/g, "?");
const clip = (s, n) => n <= 0 ? "" : s.length <= n ? s : s.slice(0, n - 1) + "…";
const field = (s, n) => clip(s, n).padEnd(n);
const clock = ms => {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return Math.floor(s / 60).toString().padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
};
const number = n => n.toLocaleString("en-US");
const terminal = new Set(["released", "completed-unverified", "blocked"]);
const verbs = new Map([
  ["list_dir", "list files"], ["read_file", "read"], ["search", "search"], ["inspect", "inspect"],
  ["write_file", "write"], ["edit_file", "edit"], ["replace", "replace"], ["shell", "shell"],
  ["done", "submit"], ["write_batch", "write"], ["apply_patch", "patch"],
]);

function lastAction(station, getEvidence) {
  const t = station?.lastTelemetry;
  if (!t) return "";
  try { return verbs.get(getEvidence?.(t.artifactRef)?.action) ?? "tool"; }
  catch { return "tool"; } // An old job may have lost its optional evidence.
}

export function projectSwarm(events, { getEvidence, phases } = {}) {
  const frame = factoryFrameAt(events);
  const plan = events.find(e => e.type === "route.plan")?.payload;
  if (plan && plan.taskFamily !== "swarm-es-modules") throw Error("this job is not a module swarm");
  const latest = new Map(), dependencies = new Map(), attempts = new Map(), last = new Map();
  for (const { payload, time } of events) {
    if (payload.stationAttempt) last.set(payload.stationAttempt, Date.parse(time));
  }
  for (const { from, to } of plan?.edges ?? []) {
    if (!dependencies.has(to)) dependencies.set(to, []);
    dependencies.get(to).push(from);
  }
  for (const a of frame.attempts) {
    latest.set(a.routeStationId, a);
    attempts.set(a.routeStationId, 1 + (attempts.get(a.routeStationId) ?? 0));
  }
  const complete = terminal.has(frame.status);
  const owners = (plan?.stations ?? []).filter(s => s.id !== "release").map(({ id }) => {
    const a = latest.get(id);
    const pending = (dependencies.get(id) ?? []).filter(d => latest.get(d)?.state !== "released");
    let state = pending.length ? "waiting" : "queued";
    if (a?.state === "released") state = "passed";
    else if (a?.state === "running") state = phases?.get(a.stationAttempt) ?? (a.performance ? "checking" : "working");
    else if (a?.state === "awaiting-inspection" || a?.state === "awaiting-release") state = "checking";
    else if (a) state = "held";
    if (complete && !["passed", "held"].includes(state)) state = "waiting";
    const turn = a?.lastTelemetry?.turn ?? a?.performance?.turns;
    const action = lastAction(a, getEvidence);
    const detail = pending.length ? "needs " + pending.join(", ") :
      state === "checking" ? "owner checks" : state === "passed" ? "checks passed" :
      state === "held" ? "check " + clean(a.state) : state === "queued" ? "awaiting slot" :
      state === "waiting" ? "not dispatched" : action || "started";
    return { id: clean(id), state, turn, detail, tries: attempts.get(id) ?? 0,
      at: last.get(a?.stationAttempt) };
  });
  owners.sort((a, b) => priority.indexOf(a.state) - priority.indexOf(b.state) || (b.at ?? 0) - (a.at ?? 0));
  const counts = Object.fromEntries(priority.map(state => [state, owners.filter(o => o.state === state).length]));
  const perf = frame.attempts.flatMap(a => a.performance ? [a.performance] : []);
  const sum = key => perf.length && perf.every(p => Number.isFinite(p[key]))
    ? perf.reduce((n, p) => n + p[key], 0) : null;
  const phase = ({ released: "Released", "completed-unverified": "Preview", blocked: "Held" })[frame.status]
    ?? (latest.has("release") ? "Integration checks" : "Building");
  return { jobId: frame.jobId, phase, owners, counts, complete, sequence: frame.sequence,
    started: Date.parse(events[0].time), updated: Date.parse(frame.time),
    calls: sum("modelRequests"), output: sum("outputTokens"), fresh: sum("cacheMissTokens") };
}

// Job IDs must already have been validated by FactoryStore.load. The result
// file contributes layout only. A release always comes from the traveler.
export function swarmLayout(root, id) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id)) return {};
  try {
    const file = path.join(root, "swarm", id, "result.json");
    const { model, slots, serverSlots, contextTokens } = JSON.parse(fs.readFileSync(file, "utf8"));
    return { model, slots, serverSlots, contextTokens };
  } catch { return {}; }
}

export function renderSwarmFrame(view, {
  columns = 96, rows = 24, now = Date.now(), color = false, page = 0, controls = "", idleAfterMs = 30000,
} = {}) {
  // Leave the last cell empty so no terminal autowraps into a new row.
  const width = Math.min(132, Math.max(1, columns - 1)), height = Math.max(1, rows - 1);
  const paint = (name, text) => color ? "\x1b[" + colors[name] + "m" + text + "\x1b[0m" : text;
  const lines = [];
  const line = (s, name = "paper") => lines.push(paint(name, clip(s, width)));
  const split = (left, right) => right.length + 2 >= width ? clip(right, width)
    : field(left, width - right.length - 1) + " " + right;
  const { owners = [], counts, complete, updated, started = now } = view;
  const elapsed = Math.max(0, (complete ? updated : now) - started);
  const state = view.phase ?? "Connecting";
  const status = state.toUpperCase() + "  " + clock(elapsed);
  line(split(width < 48 ? "SWARM" : "BANTAM FACTORY   /   SWARM", status),
    state === "Released" ? "green" : state === "Held" ? "red" : "gold");
  const layout = Number.isSafeInteger(view.slots) ? view.slots
    + (Number.isSafeInteger(view.serverSlots) && view.serverSlots !== view.slots ? "/" + view.serverSlots : "")
    + " slots" : "";
  const context = Number.isSafeInteger(view.contextTokens) && width > 72 ? "   " + number(view.contextTokens) + " ctx/slot" : "";
  line(split(clean(view.jobId), layout + context));
  if (view.model && height >= 9) {
    const busy = view.busy, capacity = view.serverSlots;
    let meter = "";
    if (!complete && Number.isSafeInteger(busy) && busy >= 0 && Number.isSafeInteger(capacity) && busy <= capacity) {
      const bar = capacity <= 16 && width >= 60 ? "●".repeat(busy) + "○".repeat(capacity - busy) + "  " : "";
      meter = bar + busy + "/" + capacity + " server busy";
    }
    line(meter ? split(clean(view.model), meter) : clean(view.model), "dim");
  }
  if (!owners.length) {
    line("─".repeat(width), "dim");
    line(state + "…", "blue");
    if (controls && height >= 7) line(controls, "dim");
  } else {
    const inFlight = counts.working + counts.checking;
    const pending = counts.queued + counts.waiting;
    const n = counts.passed;
    const summary = n + "/" + owners.length + " passed   " + counts.held + " held   " + inFlight + " in flight"
      + (width >= 54 ? " (" + counts.checking + " checking)" : "") + (width >= 66 ? "   " + pending + " pending" : "");
    const size = Math.min(38, width - summary.length - 4);
    const full = Math.floor(n * size / owners.length);
    line((size >= 6 ? "[" + "━".repeat(full) + "─".repeat(size - full) + "]  " : "") + summary,
      counts.held ? "red" : "blue");
    if (height >= 12 && view.output != null) {
      const rate = n => (n * 1000 / elapsed).toFixed(1);
      const tokens = [view.fresh == null ? "" : number(view.fresh) + " fresh", number(view.output) + " out"];
      const rates = elapsed > 0 ? [view.fresh == null ? "" : rate(view.fresh) + " fresh t/s", rate(view.output) + " out t/s"] : [];
      const totals = [(view.calls ?? "?") + " calls", ...tokens].filter(Boolean).join("  ");
      const speed = rates.filter(Boolean).join("  ");
      const prefix = width < 58 ? "Done  " : "Finished attempts   ";
      const full = prefix + totals + (speed ? "   " + speed : "");
      line(full.length <= width ? full : prefix + (speed || totals), "dim");
    }
    const idle = !complete && Number.isFinite(updated) && now - updated >= idleAfterMs;
    const footer = controls || complete || idle ? 1 : 0;
    const showHeader = height - lines.length - footer >= 3;
    const available = Math.max(1, height - lines.length - footer - Number(showHeader));
    const pages = Math.ceil(owners.length / available), index = Math.max(0, Math.min(page, pages - 1));
    const turn = width >= 58, time = width >= 76, detail = width >= 44;
    const idSize = detail ? Math.min(34, Math.floor(width * 0.32)) : Math.max(8, width - 12);
    const detailSize = width - idSize - 12 - (turn ? 7 : 0) - (time ? 9 : 0);
    const row = (id, status, turns, action, age) =>
      field(id, idSize) + "  " + field(status, 10)
      + (turn ? field(turns, 7) : "") + (detail ? field(action, detailSize) : "") + (time ? age.padStart(9) : "");
    if (showHeader) line(row("OWNER", "STATE", "TURN", "ACTIVITY", "AGE"), "dim");
    for (const o of owners.slice(index * available, (index + 1) * available)) {
      const label = o.tries > 1 ? "#" + o.tries + " " + o.detail : o.detail;
      line(row(o.id + ".mjs", o.state, String(o.turn ?? "·"), label,
        o.at ? clock((complete ? updated : now) - o.at) : "·"), tint[o.state]);
    }
    if (footer) {
      const left = state === "Preview" ? "Generated checks only. No release." : complete ? "Final job record"
        : idle ? "No events for " + clock(now - updated) : controls;
      line(split(left, pages > 1 ? "Page " + (index + 1) + "/" + pages : ""), idle ? "gold" : "dim");
    }
  }
  return lines.slice(0, height).join("\n");
}

export function useSwarmTui(args, stdout, env) {
  return Boolean(stdout.isTTY && !args.json && !args["no-tui"] && (args.tui || env.TERM !== "dumb"));
}

// All terminal state belongs to the view. Leaving the view never changes the
// job. The caller owns cancellation and the final, plain-text result.
export class SwarmScreen {
  constructor({ stdout, stdin, env, store, interrupt, watch = false, idleAfterMs }) {
    this.out = stdout;
    this.input = stdin;
    this.color = env.NO_COLOR === undefined && env.TERM !== "dumb";
    this.watch = watch;
    this.idleAfterMs = idleAfterMs;
    this.interrupt = interrupt;
    this.page = 0;
    this.info = { started: Date.now() };
    this.actions = new Map();
    this.getEvidence = ref => {
      if (!this.actions.has(ref)) this.actions.set(ref, { action: store.getEvidence(ref)?.action });
      return this.actions.get(ref);
    };
    this.update = info => {
      Object.assign(this.info, info);
      if (this.active && !this.watch && info.busySlots && !this.sampler) {
        this.sampler = new AbortController();
        this.sample(info.busySlots, this.sampler.signal);
      }
      this.draw();
    };
    this.resize = () => { this.page = 0; this.last = null; this.draw(); };
    this.exit = () => this.stop();
    this.key = bytes => {
      const key = String(bytes);
      if (key === "\x03" || (this.watch && key === "q")) {
        this.detached = key === "q";
        return this.interrupt();
      }
      if (key === "d" && !this.watch) {
        this.stop();
        this.out.write("Swarm continues   " + clean(this.info.jobId) + "\n");
        return;
      }
      const prior = this.last, before = this.page;
      if (["\x1b[B", "\x1b[6~", "j"].includes(key)) this.page++;
      if (["\x1b[A", "\x1b[5~", "k"].includes(key)) this.page = Math.max(0, this.page - 1);
      if (key === "g" || key === "\x1b[H") this.page = 0;
      this.draw();
      if (this.last === prior) this.page = before;
    };
  }

  // Only a visible foreground build samples the worker. Watchers and replays
  // read the job store, and a slow or unavailable slot endpoint cannot block work.
  async sample(read, signal) {
    try { this.info.busy = await read(signal); }
    catch { this.info.busy = null; }
    if (signal.aborted) return;
    this.draw();
    this.poll = setTimeout(() => this.sample(read, signal), 1000);
  }

  start() {
    this.active = true;
    process.once("exit", this.exit);
    this.out.on("resize", this.resize);
    this.out.write("\x1b[?1049h\x1b[?25l");
    if (this.input?.isTTY && this.input.setRawMode && this.interrupt && !this.input.isRaw) {
      this.paused = this.input.readableFlowing !== true;
      this.input.setRawMode(true);
      this.keys = true;
      this.input.on("data", this.key);
      this.input.resume();
    }
    if (!this.watch) this.timer = setInterval(() => this.draw(), 350);
  }

  frame(events) {
    const phases = this.info.phases;
    if (events?.length) {
      const version = events.length + "/" + (phases ? [...phases.values()].join(",") : "");
      if (version !== this.version) {
        this.projection = projectSwarm(events, { phases, getEvidence: this.getEvidence });
        this.version = version;
      }
    }
    const pages = this.projection?.owners.length ? "↑↓ page   g first   " : "";
    const controls = !this.active ? "" : this.keys ? pages + (this.watch ? "q detach" : "d hide   Ctrl-C stop") : "Ctrl-C stop";
    return renderSwarmFrame({ ...this.info, ...this.projection }, {
      columns: this.out.columns, rows: this.out.rows, color: this.color, controls,
      page: this.page, idleAfterMs: this.idleAfterMs,
    });
  }

  draw() {
    if (!this.active) return;
    try {
      const frame = this.frame(this.info.readEvents?.());
      if (frame === this.last) return;
      // Paint in place without clearing the whole screen between frames.
      this.out.write("\x1b[H" + frame.replaceAll("\n", "\x1b[K\r\n") + "\x1b[K\x1b[J");
      this.last = frame;
    } catch {
      // Terminal failure is never a reason to hold or retry an owner's work.
      this.stop();
    }
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    clearInterval(this.timer);
    clearTimeout(this.poll);
    this.sampler?.abort();
    process.off("exit", this.exit);
    this.out.off("resize", this.resize);
    if (this.keys) {
      this.input.off("data", this.key);
      this.input.setRawMode(false);
      if (this.paused) this.input.pause();
    }
    this.out.write("\x1b[0m\x1b[?25h\x1b[?1049l");
  }
}

export async function runWithSwarmScreen(screen, run) {
  if (!screen) return run();
  try {
    screen.start();
    screen.update({ phase: "Connecting" });
    return await run(screen.update);
  } finally { screen.stop(); }
}
