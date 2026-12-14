import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { runFactoryCommand } from "../src/factory-cli.js";
import { runFactorySwarm } from "../src/factory/swarm-cell.js";
import { FactoryStore } from "../src/factory/store.js";
import { workflowThroughput } from "../src/factory/workflow-report.js";
import { projectSwarm, renderSwarmFrame, SwarmScreen, runWithSwarmScreen, useSwarmTui } from "../src/factory/swarm-tui.js";

function terminal() {
  const stdout = Object.assign(new EventEmitter(), {
    isTTY: true, columns: 98, rows: 24, text: "", write(s) { this.text += s; },
  });
  const stdin = Object.assign(new EventEmitter(), {
    isTTY: true, isRaw: false, setRawMode(raw) { this.isRaw = raw; },
    pause() { this.readableFlowing = false; }, resume() { this.readableFlowing = true; },
  });
  return { stdout, stdin, env: { NO_COLOR: "1" } };
}

function fixture(t, preview = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-board-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "plan.json");
  const modules = ["a", "b", "join"].map(id => ({
    id, brief: "Produce " + id, test: id + ".check", dependsOn: id === "join" ? ["a", "b"] : [],
  }));
  for (const id of ["a", "b", "join", "release"]) fs.writeFileSync(path.join(root, id + ".check"), "check " + id);
  fs.writeFileSync(file, JSON.stringify({ schema: 1, modules, releaseTest: "release.check", generatedChecks: preview }));
  return {
    root, file, jobId: "board", agentLoop: true, slots: 2,
    worker: { model: "Qwen4-35B-A3B", slots: 8, contextTokens: 16384 },
    verifier: async () => ({ pass: true, status: "pass" }),
  };
}

test("live owner phases and saved progress come from one Factory job without leaking evidence", async t => {
  const opts = fixture(t), store = new FactoryStore(opts.root);
  let live;
  const snapshot = () => projectSwarm(live.readEvents(), {
    phases: live.phases, getEvidence: ref => store.getEvidence(ref),
  });
  const observed = [];
  const result = await runFactorySwarm({
    ...opts,
    onProgress: state => { live = state; },
    runAgentOwner: async ({ id, onAction, onAgentSettled }) => {
      onAction({ turn: 3, action: { a: "shell", c: "private shell command \x1b[2J" } });
      observed.push(snapshot());
      onAgentSettled();
      observed.push(snapshot());
      return { source: "export const value=1;", cell: { status: "released" } };
    },
  });
  assert.equal(result.status, "released");
  assert.equal(live.slots, 2);
  assert.equal(live.serverSlots, 8);
  const initial = observed[0];
  assert.equal(initial.owners.find(o => o.id === "join").state, "waiting");
  assert.match(initial.owners.find(o => o.id === "join").detail, /needs a, b/);
  assert.ok(initial.owners.some(o => o.detail === "shell" && o.turn === 3));
  assert.doesNotMatch(JSON.stringify(observed), /private shell command/);
  assert.equal(observed[1].counts.checking, 1);
  const recorded = projectSwarm(store.load(opts.jobId));
  assert.equal(recorded.phase, "Released");
  assert.equal(recorded.counts.passed, 3);
  assert.deepEqual(recorded, snapshot());
  const tty = terminal();
  const watch = ["factory", "swarm", "watch", "board", "--factory-home", opts.root, "--once"];
  assert.equal(await runFactoryCommand(watch, tty), 0);
  assert.match(tty.stdout.text, /3\/3 passed/);
  assert.match(tty.stdout.text, /2\/8 slots/);
  assert.doesNotMatch(tty.stdout.text, /\x1b/);
  for (const option of ["--json", "--no-tui"]) {
    tty.stdout.text = "";
    assert.equal(await runFactoryCommand([...watch, option], tty), 0);
    assert.doesNotMatch(tty.stdout.text, /\x1b|BANTAM FACTORY/);
    if (option === "--json") assert.equal(JSON.parse(tty.stdout.text).condition, "released");
  }
});

test("held owners, blocked dependencies and generated previews are distinguished from releases", async t => {
  for (const preview of [false, true]) {
    const opts = fixture(t, preview);
    await runFactorySwarm({
      ...opts, runAgentOwner: async ({ id }) => !preview && id === "a"
        ? { cell: { status: "held" }, source: null }
        : { cell: { status: "released" }, source: "export const value=1;" },
    });
    const view = projectSwarm(new FactoryStore(opts.root).load(opts.jobId));
    assert.equal(view.phase, preview ? "Preview" : "Held");
    assert.equal(view.counts.held, preview ? 0 : 1);
    assert.equal(view.counts.waiting, preview ? 0 : 1);
    assert.doesNotMatch(renderSwarmFrame(view), /RELEASED/);
    if (preview) assert.match(renderSwarmFrame(view), /Generated checks only/);
  }
});

test("48-owner boards fit narrow and wide terminals, support paging and sanitize model labels", () => {
  const owners = Array.from({ length: 48 }, (_, i) => ({
    id: "module-" + i, state: "working", detail: "write", tries: 1,
  }));
  const view = { phase: "Building", model: "Qwen4\r\n\x1b]8;;URL\x07", jobId: "job", owners,
    counts: { working: 8, checking: 4, passed: 30, held: 1, waiting: 5, queued: 0 } };
  for (const [columns, rows] of [[20, 4], [40, 12], [52, 19], [80, 24], [108, 36], [168, 53]]) {
    const text = renderSwarmFrame(view, { columns, rows, controls: "keys" });
    assert.doesNotMatch(text, /[\x00-\x09\x0b-\x1f\x7f]/);
    assert.ok(text.split("\n").every(s => s.length < columns));
    assert.ok(text.split("\n").length < rows);
  }
  const second = renderSwarmFrame(view, { columns: 96, rows: 20, page: 1, controls: "keys" });
  assert.match(second, /Page 2\//);
  assert.doesNotMatch(second, /module-0.mjs/);
  assert.match(second, /12 in flight \(4 checking\)/);
});

test("the foreground slot meter is cancellable, independent of owner counts and absent on watchers", async () => {
  let signal, samples = 0;
  const update = { model: "Qwen4", slots: 4, serverSlots: 8, phase: "Planning",
    busySlots: async s => { signal = s; samples++; return 6; } };
  for (const watch of [false, true]) {
    const tty = terminal();
    const board = new SwarmScreen({ ...tty, watch });
    try {
      board.start();
      board.update(update);
      await new Promise(resolve => setImmediate(resolve));
      if (watch) assert.doesNotMatch(tty.stdout.text, /server busy/);
      else {
        assert.match(tty.stdout.text, /4\/8 slots/);
        assert.match(tty.stdout.text, /●●●●●●○○  6\/8 server busy/);
      }
    } finally { board.stop(); }
    assert.equal(samples, 1);
    assert.equal(signal.aborted, true);
  }
});

test("the board shows measured wall rates from completed attempts and hides unknown input rates", () => {
  const view = { phase: "Building", started: 1000, calls: 2, output: 101, fresh: 1400,
    owners: [{ id: "alpha", state: "passed", detail: "checks passed" }],
    counts: { working: 0, checking: 0, queued: 0, waiting: 0, held: 0, passed: 1 } };
  const text = renderSwarmFrame(view, { now: 3000 });
  assert.match(text, /700\.0 fresh t\/s.*50\.5 out t\/s/);
  assert.doesNotMatch(renderSwarmFrame({ ...view, fresh: null }, { now: 3000 }), /fresh/);
});

test("a board never takes over pipes, JSON, opted-out or dumb terminals", () => {
  const tty = { isTTY: true };
  assert.equal(useSwarmTui({}, tty, {}), true);
  assert.equal(useSwarmTui({ "no-tui": true }, tty, {}), false);
  assert.equal(useSwarmTui({ json: true, tui: true }, tty, {}), false);
  assert.equal(useSwarmTui({ tui: true }, {}, {}), false);
  assert.equal(useSwarmTui({}, tty, { TERM: "dumb" }), false);
});

test("resize, interruption, hiding and failed startup restore the cursor and input mode", async () => {
  for (const key of ["d", "\x03", null]) {
    const tty = terminal();
    const before = process.listenerCount("exit");
    let interrupted = false;
    const screen = new SwarmScreen({ ...tty, interrupt() { interrupted = true; } });
    await assert.rejects(runWithSwarmScreen(screen, async update => {
      update({ jobId: "demo", phase: "Planning" });
      assert.equal(tty.stdin.isRaw, true);
      tty.stdout.columns = 40;
      tty.stdout.emit("resize");
      if (key) tty.stdin.emit("data", Buffer.from(key));
      throw Error("worker unavailable");
    }), /worker unavailable/);
    assert.equal(interrupted, key === "\x03");
    assert.equal(tty.stdout.text.split("\x1b[?1049l").length, 2);
    assert.ok(tty.stdout.text.includes("\x1b[?25h"));
    assert.equal(tty.stdin.isRaw, false);
    assert.equal(tty.stdin.readableFlowing, false);
    assert.equal(tty.stdin.listenerCount("data"), 0);
    assert.equal(tty.stdout.listenerCount("resize"), 0);
    assert.equal(process.listenerCount("exit"), before);
  }
});

test("detaching a second terminal leaves the actual job and reader intact", async t => {
  const opts = fixture(t);
  let detached;
  const result = await runFactorySwarm({
    ...opts, runAgentOwner: async ({ id }) => {
      if (id === "a") {
        const tty = terminal();
        const ctl = new AbortController();
        const reader = runFactoryCommand(["factory", "swarm", "watch", opts.jobId, "--factory-home", opts.root],
          { ...tty, signal: ctl.signal, interrupt: () => ctl.abort() });
        tty.stdin.emit("data", Buffer.from("q"));
        detached = await reader;
        assert.equal(tty.stdin.isRaw, false);
      }
      return { source: "export const value=1;", cell: { status: "released" } };
    },
  });
  assert.equal(detached, 0);
  assert.equal(result.status, "released");
});

test("throughput uses wall time, rejects partial samples and preserves unknown cache counts", () => {
  const summary = { wallMs: 2000, slots: 8, dropped: 0, requests: { count: 2, output: 101, fresh: 1400 } };
  const records = [{ fresh: 800, output: 60 }, { fresh: 600, output: 41 }];
  assert.deepEqual(workflowThroughput(summary, records), { freshPerSecond: 700, outputPerSecond: 50.5 });
  assert.equal(workflowThroughput({ ...summary, dropped: 1 }, records).outputPerSecond, null);
  assert.equal(workflowThroughput({ ...summary, wallMs: 0 }, records).freshPerSecond, null);
  records[0].fresh = null;
  assert.deepEqual(workflowThroughput(summary, records), { freshPerSecond: null, outputPerSecond: 50.5 });
});
