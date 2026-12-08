import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runFactoryCodingCell, applyFactoryCodingCell } from "../src/factory/coding-cell.js";
import { runFactoryCommand } from "../src/factory-cli.js";

const dependency = `export function measure(config) {
  if (config === null) throw new TypeError("config must be an object");
  const { scale = 10 } = config;
  if (!(scale > 0)) throw new RangeError("invalid scale");
  return scale;
}`;
const sync = `import { measure } from "./meter.mjs";
export function reading(settings = {}) { return Promise.resolve(measure(settings)); }`;
const asyncVersion = sync.replace("export function reading", "export async function reading");

function fixture(t, initial = sync) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-caller-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, "input");
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, "meter.mjs"), dependency);
  fs.writeFileSync(path.join(workspace, "reading.mjs"), initial);
  fs.writeFileSync(path.join(workspace, "check.mjs"), `import assert from "node:assert/strict";
    import { reading } from "./reading.mjs"; assert.equal(await reading(), 10);`);
  return { root: path.join(root, "factory"), workspace, shellSandbox: "host",
    task: "Repair the conversion and preserve other public behavior.", verificationScript: "node check.mjs" };
}
function worker(source, inspect) {
  return async options => {
    fs.writeFileSync(path.join(options.workspace, "reading.mjs"), source);
    if (inspect) await inspect(options);
    return { reachedDone: true, turns: [], metrics: {} };
  };
}

test("a passing project command cannot release a change to the caller's error channel", async t => {
  const job = fixture(t);
  const built = await runFactoryCodingCell({ ...job, runAgentFn: worker(asyncVersion, async opts => {
    const check = await opts.factoryCallerCheck(["reading.mjs"]);
    assert.deepEqual(check.findings.map(r => r.value), [null, { scale: 0 }, { scale: null }]);
  }) });
  assert.equal(built.manifest.status, "blocked");
  assert.equal(built.manifest.finalInspection.status, "caller-compatibility");
  const findings = built.manifest.finalInspection.callerCompatibility.findings;
  assert.ok(findings.every(f => f.before === "throw" && f.after === "reject"));
  assert.deepEqual([...new Set(findings.map(f => f.error))], ["TypeError", "RangeError"]);
  await assert.rejects(applyFactoryCodingCell({ manifestPath: built.manifestPath }), /not released/);
});

test("an invalid object is still compared when null alone would pass", async t => {
  const job = fixture(t);
  const partial = `import {measure} from "./meter.mjs";
export function reading(settings = {}) {
  if (settings === null) return measure(settings);
  return Promise.resolve().then(() => measure(settings));
}`;
  const { manifest } = await runFactoryCodingCell({ ...job, runAgentFn: worker(partial) });
  assert.equal(manifest.finalInspection.status, "caller-compatibility");
  assert.deepEqual(manifest.finalInspection.callerCompatibility.findings.map(f => f.value), [{ scale: 0 }, { scale: null }]);
});

test("the worker can repair a measured objection before release and install", async t => {
  const job = fixture(t);
  const built = await runFactoryCodingCell({ ...job, runAgentFn: worker(asyncVersion, async opts => {
    assert.equal((await opts.factoryCallerCheck(["reading.mjs"])).pass, false);
    fs.writeFileSync(path.join(opts.workspace, "reading.mjs"), sync.replace("return Promise", "/* unit conversion */ return Promise"));
    assert.equal((await opts.factoryCallerCheck(["reading.mjs"])).pass, true);
  }) });
  assert.equal(built.manifest.status, "released");
  await applyFactoryCodingCell({ manifestPath: built.manifestPath, shellSandbox: "host" });
  assert.match(fs.readFileSync(path.join(job.workspace, "reading.mjs"), "utf8"), /unit conversion/);
});

test("intentional migrations are configurable at build time and older releases are rechecked at apply", async t => {
  const opts = fixture(t, asyncVersion);
  const old = await runFactoryCodingCell({ ...opts, allowErrorChannelChange: true, runAgentFn: worker(sync) });
  assert.equal(old.manifest.status, "released");
  const legacy = { ...old.manifest };
  delete legacy.allowErrorChannelChange;
  fs.writeFileSync(old.manifestPath, JSON.stringify(legacy));
  await assert.rejects(applyFactoryCodingCell({manifestPath:old.manifestPath,shellSandbox:"host"}), /baseline reject, candidate throw/);
  assert.equal(fs.readFileSync(path.join(opts.workspace,"reading.mjs"), "utf8"), asyncVersion);
  fs.writeFileSync(old.manifestPath, JSON.stringify(old.manifest));
  await applyFactoryCodingCell({manifestPath:old.manifestPath,shellSandbox:"host"});
  assert.equal(fs.readFileSync(path.join(opts.workspace, "reading.mjs"), "utf8"), sync);
});

test("the CLI records the override only on general builds", async t => {
  const opts = fixture(t), errors = [], output = [];
  const io = { cwd: opts.workspace, stderr: { write: s => errors.push(s) }, stdout: { write: s => output.push(s) },
    runAgentFn: worker(asyncVersion), verifier: async () => ({pass:true,status:"pass"}) };
  const command = ["factory","build","Change the error channel","--verify","node check.mjs","--allow-error-channel-change"];
  assert.equal(await runFactoryCommand([...command,"--cell","keyed-lifecycle"], io), 2);
  assert.equal(await runFactoryCommand(["factory","apply","anything","--allow-error-channel-change"], io), 2);
  assert.equal(await runFactoryCommand([...command,"--factory-home",opts.root,"--json"], io), 0);
  const {manifest} = JSON.parse(output.join(""));
  assert.equal(JSON.parse(fs.readFileSync(manifest, "utf8")).allowErrorChannelChange, true);
});

test("an exported arrow and runtime-only dependencies survive verification and apply", async t => {
  const initial = `import { measure } from "./meter.mjs";
export const reading = (settings = {}) => Promise.resolve(measure(settings));`;
  const job = fixture(t, initial);
  fs.writeFileSync(path.join(job.workspace, ".gitignore"), "node_modules/\n");
  const bin = path.join(job.workspace, "node_modules", ".bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "tool.cjs"), "// runtime dependency");
  fs.symlinkSync("tool.cjs", path.join(bin, "tool"));
  const bad = initial.replace("(settings = {}) =>", "async (settings = {}) =>");
  const rejected = await runFactoryCodingCell({ ...job, runAgentFn: worker(bad) });
  assert.equal(rejected.manifest.finalInspection.status, "caller-compatibility");
  const fixed = await runFactoryCodingCell({ ...job, runAgentFn: worker(initial + "\n// repaired") });
  await applyFactoryCodingCell({ manifestPath: fixed.manifestPath, shellSandbox: "host" });
  assert.equal(fs.readlinkSync(path.join(bin, "tool")), "tool.cjs");
});

test("a wrapper's own intentional validation change does not create a dependency obligation", async t => {
  const wrapper = `import { measure } from "./meter.mjs";
export function reading(settings = {}) {
  if (settings === null) throw new TypeError("bad wrapper input");
  return measure({});
}`;
  const job = fixture(t, wrapper);
  const { manifest } = await runFactoryCodingCell({ ...job,
    runAgentFn: worker(wrapper.replace("export function", "export async function")) });
  assert.equal(manifest.status, "released");
  assert.equal(manifest.finalInspection.callerCompatibility, undefined);
});
