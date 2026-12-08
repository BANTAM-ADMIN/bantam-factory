import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  applyFactoryCodingCell,
  auditFactoryTraveler,
  runFactoryCodingCell,
} from "../src/factory.js";
import { runFactoryCommand } from "../src/factory-cli.js";

const temporary = new Set();

afterEach(() => {
  for (const directory of temporary) fs.rmSync(directory, { recursive: true, force: true });
  temporary.clear();
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-factory-cell-test-"));
  temporary.add(root);
  const workspace = path.join(root, "source");
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, "value.txt"), "old\n");
  fs.writeFileSync(path.join(workspace, "verify.js"), [
    "import fs from 'node:fs';",
    "if (fs.readFileSync('value.txt', 'utf8') !== 'new\\n') process.exit(1);",
  ].join("\n"));
  return { root, workspace, factoryRoot: path.join(workspace, ".bantam", "factory") };
}

function successfulAgent({ focused = null } = {}) {
  return async ({ workspace, onEvent }) => {
    assert.notEqual(path.basename(workspace), "source");
    fs.writeFileSync(path.join(workspace, "value.txt"), "new\n");
    onEvent({ type: "action", action: "write_file", path: "value.txt" });
    return {
      reachedDone: true,
      interrupted: false,
      blocked: false,
      modelFailure: null,
      summary: "updated candidate",
      verification: focused,
      metrics: { turns: 1, tokens: 123, modelRequests: 1 },
      turns: [{}],
      rejectedOutputs: [],
    };
  };
}

function sink() {
  let value = "";
  return { write(chunk) { value += chunk; }, text() { return value; } };
}

describe("BANTAMFACTORY isolated coding cell", () => {
  it("defaults worker reasoning to auto and honors explicit reasoning modes", async () => {
    for (const [thinkMode, expected] of [[undefined, 'auto'], ['off', 'off'], ['always', 'always'], ['AUTO', 'auto']]) {
      const { workspace, factoryRoot } = fixture();
      const worker = successfulAgent();
      let received;
      await runFactoryCodingCell({ workspace, root: factoryRoot, task: "change old to new",
        verificationScript: "node verify.js", ...(thinkMode === undefined ? {} : { thinkMode }),
        runAgentFn: async options => { received = options.thinkMode; return worker(options); },
        verifier: async () => ({ pass: true, status: "pass" }),
      });
      assert.equal(received, expected);
    }
  });
  it("gives the worker a verification command even without an explicit focused verifier", async () => {
    for (const focusedVerificationScript of [null, "node focused.js"]) {
      const { workspace, factoryRoot } = fixture();
      let received;
      const worker = successfulAgent();
      await runFactoryCodingCell({ workspace, root: factoryRoot, task: "change old to new",
        verificationScript: "node verify.js", focusedVerificationScript,
        runAgentFn: async options => { received = options.verificationScript; assert.equal(options.assertionGrounding, true); return worker(options); },
        verifier: async () => ({ pass: true, status: "pass" }),
      });
      assert.equal(received, focusedVerificationScript ?? "node verify.js");
    }
  });
  it("checks a general build's declared editable paths before running its final verifier", async () => {
    const { workspace, factoryRoot } = fixture();
    const output = sink(), errors = sink();
    fs.writeFileSync(path.join(workspace, "original.txt"), "keep");
    let inspections = 0;
    const exit = await runFactoryCommand(["factory", "build", "change old to new",
      "--editable", "value.txt", "--verify", "node verify.js", "--json",
      "--factory-home", factoryRoot], {
      cwd: workspace, stdout: output, stderr: errors,
      runAgentFn: async options => {
        const result = await successfulAgent()(options);
        fs.renameSync(path.join(options.workspace, "original.txt"), path.join(options.workspace, "notes.txt"));
        return result;
      },
      verifier: async () => { inspections++; return { pass: true, status: "pass" }; },
    });
    assert.equal(exit, 1, errors.text());
    const job = JSON.parse(output.text());
    const manifest = JSON.parse(fs.readFileSync(job.manifest, "utf8"));
    assert.deepEqual(manifest.editablePaths, ["value.txt"]);
    assert.deepEqual(manifest.finalInspection.paths, ["notes.txt", "original.txt"]);
    assert.equal(inspections, 0);
    await assert.rejects(applyFactoryCodingCell({ manifestPath: job.manifest }), /not released/);
  });

  it("allows declared files and subtrees, including new tests, and restores other shell writes", async () => {
    const { workspace, factoryRoot } = fixture();
    fs.mkdirSync(path.join(workspace, "checks"));
    fs.mkdirSync(path.join(workspace, "docs"));
    fs.writeFileSync(path.join(workspace, "docs", "keep"), "original");
    fs.symlinkSync("../docs", path.join(workspace, "checks", "linked"), "dir");
    const built = await runFactoryCodingCell({
      workspace, root: factoryRoot, task: "change old to new and add a check", editablePaths: ["value.txt", "checks/"],
      verificationScript: "node verify.js",
      runAgentFn: async options => {
        assert.equal(options.editGuard("value.txt"), null);
        assert.equal(options.editGuard("checks/new.test.js"), null);
        assert.equal(options.editGuard("/app/checks/new.test.js"), null);
        assert.equal(options.editGuard("checks-old/new.js"), "out-of-scope");
        assert.equal(options.editGuard("checks/linked/note"), "out-of-scope");
        fs.symlinkSync("../docs/missing", path.join(options.workspace, "checks", "missing"));
        assert.equal(options.editGuard("checks/missing"), "out-of-scope");
        fs.unlinkSync(path.join(options.workspace, "checks", "missing"));
        const before = options.shellScopeGuard.capture();
        fs.writeFileSync(path.join(options.workspace, "checks", "new.test.js"), "// check");
        fs.writeFileSync(path.join(options.workspace, "report"), "scratch");
        const rolled = options.shellScopeGuard.rollback(before);
        assert.deepEqual(rolled.violations.map(v => v.path), ["report"]);
        assert.equal(fs.existsSync(path.join(options.workspace, "report")), false);
        assert.equal(fs.existsSync(path.join(options.workspace, "checks", "new.test.js")), true);
        return successfulAgent()(options);
      },
    });
    assert.equal(built.manifest.status, "released");
  });

  it("preserves test paths inside an editable source tree across direct and shell edits", async () => {
    const { workspace, factoryRoot } = fixture();
    const src = path.join(workspace, "src");
    fs.mkdirSync(src);
    fs.mkdirSync(path.join(src, "cases"));
    fs.writeFileSync(path.join(src, "cases", "existing.js"), "// test fixture");
    fs.writeFileSync(path.join(src, "original.cjs"), "// original test");
    fs.symlinkSync("original.cjs", path.join(src, "kept.test.cjs"));
    fs.symlinkSync("cases", path.join(src, "tests"));
    const built = await runFactoryCodingCell({
      workspace, root: factoryRoot, task: "Repair the implementation", verificationScript: "node verify.js",
      editablePaths: ["src", "value.txt"], preserveTests: true,
      runAgentFn: async options => {
        assert.match(options.task, /Run extra assertions inline/);
        for (const name of ["src/new.test.js", "src/__tests__/order.js", "src/kept.test.cjs",
          "src/original.cjs", "src/cases/new.js", "src/tests"]) assert.equal(options.editGuard(name), "grader", name);
        assert.equal(options.editGuard("src/module.js"), null);
        assert.equal(options.editGuard("outside"), "out-of-scope");
        const before = options.shellScopeGuard.capture();
        const candidateSrc = path.join(options.workspace, "src");
        fs.writeFileSync(path.join(candidateSrc, "new.test.js"), "// accidental test");
        fs.writeFileSync(path.join(candidateSrc, "original.cjs"), "// changed");
        fs.writeFileSync(path.join(candidateSrc, "module.js"), "// requested implementation");
        const rollback = options.shellScopeGuard.rollback(before);
        assert.deepEqual(rollback.restored.sort(), ["src/new.test.js", "src/original.cjs"]);
        assert.equal(fs.readFileSync(path.join(candidateSrc, "original.cjs"), "utf8"), "// original test");
        assert.ok(fs.existsSync(path.join(candidateSrc, "module.js")));
        return successfulAgent()(options);
      },
    });
    assert.equal(built.manifest.preserveTests, true);
    assert.equal(built.manifest.status, "released", JSON.stringify(built.manifest.agent));
  });

  it("rejects an independently supplied candidate with new tests when only --preserve-tests is set", async () => {
    const { workspace, factoryRoot } = fixture(), output = sink();
    let inspections = 0;
    const code = await runFactoryCommand(["factory", "build", "Repair the implementation",
      "--verify", "node verify.js", "--preserve-tests", "--factory-home", factoryRoot, "--json"], {
      cwd: workspace, stdout: output, stderr: sink(),
      runAgentFn: async options => {
        assert.equal(options.editGuard("value.txt"), null);
        const result = await successfulAgent()(options);
        fs.writeFileSync(path.join(options.workspace, "regression.test.js"), "// model output");
        return result;
      },
      verifier: async () => { inspections++; return { pass: true }; },
    });
    assert.equal(code, 1);
    const { manifest: filename } = JSON.parse(output.text());
    const manifest = JSON.parse(fs.readFileSync(filename, "utf8"));
    assert.equal(manifest.finalInspection.status, "out-of-scope");
    assert.deepEqual(manifest.finalInspection.paths, ["regression.test.js"]);
    assert.equal(inspections, 0);
    await assert.rejects(applyFactoryCodingCell({ manifestPath: filename }), /not released/);
  });

  it("rejects an empty or non-relative editable declaration before starting the worker", async () => {
    const { workspace, factoryRoot } = fixture();
    for (const value of [[], [""], ["../outside"], ["/outside"], ["C:/elsewhere"]]) {
      await assert.rejects(runFactoryCodingCell({
        workspace, root: factoryRoot, task: "change old to new", editablePaths: value, verificationScript: "node verify.js",
      }), /editable/);
    }
    for (const value of ["", "src,,docs"]) {
      const errors = sink();
      assert.equal(await runFactoryCommand(["factory", "build", "change old to new", "--verify", "node verify.js",
        "--editable", value], { cwd: workspace, stdout: sink(), stderr: errors }), 2);
      assert.match(errors.text(), /--editable/);
    }
  });

  it("contains typed and legacy controller stops even when completion and verification claim success", async () => {
    const cases = [
      { controllerStop: { kind: "progress-gate", turn: 12 } },
      { metrics: { artifactVerificationGateTerminations: 1 } },
      { summary: "Stopped: I kept investigating after being asked to wrap up." },
    ];
    for (const [index, stop] of cases.entries()) {
      const { workspace, factoryRoot } = fixture();
      let verifierCalls = 0;
      const originalVerification = { status: "pass", exitCode: 0, detail: "candidate checks passed" };
      const worker = successfulAgent({ focused: originalVerification });
      const built = await runFactoryCodingCell({
        workspace, root: factoryRoot, jobId: `cell-controller-stop-${index}`, task: "change old to new",
        focusedVerificationScript: "focused-check", verificationScript: "final-check",
        runAgentFn: async options => ({ ...await worker(options), ...stop }),
        verifier: async () => { verifierCalls++; return { pass: true, status: "pass" }; },
      });
      assert.equal(built.line.supervisor.status, "blocked");
      assert.equal(built.line.events.some(event => event.type === "job.released"), false);
      assert.equal(built.line.supervisor.stations.find(station => station.stationAttempt === "implementation-1").gaugeStatus, "fail");
      assert.equal(verifierCalls, 0, "a controller stop cannot be laundered through a downstream green gauge");
      assert.equal(built.manifest.agent.reachedDone, true);
      assert.deepEqual(built.manifest.agent.verification, originalVerification);
      assert.deepEqual(built.manifest.agent.controllerStop, stop.controllerStop ?? null);
      assert.equal(fs.readFileSync(path.join(workspace, "value.txt"), "utf8"), "old\n");
      await assert.rejects(applyFactoryCodingCell({ manifestPath: built.manifestPath }), /not released/);
    }
  });

  it("manufactures and verifies a durable candidate without touching the source", async () => {
    const { workspace, factoryRoot } = fixture();
    const built = await runFactoryCodingCell({
      workspace,
      root: factoryRoot,
      jobId: "cell-release",
      task: "change old to new",
      verificationScript: "node verify.js",
      runAgentFn: successfulAgent(),
    });

    assert.equal(fs.readFileSync(path.join(workspace, "value.txt"), "utf8"), "old\n");
    assert.equal(built.line.supervisor.status, "released");
    assert.notEqual(built.manifest.candidate.tree, built.manifest.baseline.tree);
    assert.equal(built.manifest.finalInspection.pass, true);
    assert.equal(fs.existsSync(built.manifestPath), true);
    assert.equal(auditFactoryTraveler(built.line.events).terminal, true);
    assert.deepEqual(
      built.line.supervisor.stations.map((station) => station.stationAttempt),
      ["intake-1", "implementation-1", "inspection-1"],
    );
    const implementation = built.line.supervisor.stations.find((station) => station.stationAttempt === "implementation-1");
    assert.equal(implementation.performance.turns, 1);
    assert.equal(implementation.performance.modelRequests, 1);
    assert.equal(implementation.performance.outputTokens, 123);
    assert.equal(implementation.performance.totalTokens, 123);
    assert.equal(implementation.performance.operationMs >= 0, true);
  });

  it("applies only a released candidate and verifies the live transaction", async () => {
    const { workspace, factoryRoot } = fixture();
    const built = await runFactoryCodingCell({
      workspace,
      root: factoryRoot,
      jobId: "cell-apply",
      task: "change old to new",
      verificationScript: "node verify.js",
      runAgentFn: successfulAgent(),
    });
    const applied = await applyFactoryCodingCell({ manifestPath: built.manifestPath });

    assert.equal(fs.readFileSync(path.join(workspace, "value.txt"), "utf8"), "new\n");
    assert.equal(applied.verification.pass, true);
    assert.equal(applied.transaction.state, "committed");
    const persisted = JSON.parse(fs.readFileSync(built.manifestPath, "utf8"));
    assert.equal(persisted.status, "applied");
    assert.equal(persisted.apply.transaction.state, "committed");
  });

  it("contains a candidate rejected by final inspection and refuses promotion", async () => {
    const { workspace, factoryRoot } = fixture();
    const built = await runFactoryCodingCell({
      workspace,
      root: factoryRoot,
      jobId: "cell-contained",
      task: "make a bad candidate",
      verificationScript: "node verify.js",
      runAgentFn: async ({ workspace: candidate }) => {
        fs.writeFileSync(path.join(candidate, "value.txt"), "wrong\n");
        return { reachedDone: true, turns: [], rejectedOutputs: [] };
      },
    });

    assert.equal(built.line.supervisor.status, "blocked");
    assert.deepEqual(built.line.supervisor.chassis.contained, [`tree:${built.manifest.candidate.tree}`]);
    assert.equal(fs.readFileSync(path.join(workspace, "value.txt"), "utf8"), "old\n");
    await assert.rejects(
      applyFactoryCodingCell({ manifestPath: built.manifestPath }),
      /job is blocked, not released/,
    );
  });

  it("stops at the model station when its focused gauge is red", async () => {
    const { workspace, factoryRoot } = fixture();
    let finalCalls = 0;
    const built = await runFactoryCodingCell({
      workspace,
      root: factoryRoot,
      jobId: "cell-focused-red",
      task: "change old to new",
      focusedVerificationScript: "node focused.js",
      verificationScript: "node verify.js",
      runAgentFn: successfulAgent({ focused: { status: "fail", detail: "focused red" } }),
      verifier: async () => {
        finalCalls++;
        return { pass: true, status: "pass" };
      },
    });

    assert.equal(built.line.supervisor.status, "blocked");
    assert.equal(finalCalls, 0);
    assert.equal(built.line.supervisor.stations.some((station) => station.stationAttempt === "inspection-1"), false);
  });

  it("classifies model transport or quota failure as factory infrastructure", async () => {
    const { workspace, factoryRoot } = fixture();
    const built = await runFactoryCodingCell({
      workspace,
      root: factoryRoot,
      jobId: "cell-worker-unavailable",
      task: "change old to new",
      verificationScript: "node verify.js",
      runAgentFn: async () => ({
        reachedDone: false,
        modelFailure: { code: "quota", message: "worker quota exhausted" },
        metrics: { turns: 0, tokens: 0, modelRequests: 1 },
        turns: [],
        rejectedOutputs: [],
      }),
    });

    assert.equal(built.line.supervisor.status, "blocked");
    assert.equal(built.line.supervisor.firstAbnormal.code, "gauge-infrastructure-implementation");
    assert.equal(built.line.supervisor.stations.find((station) => station.stationAttempt === "implementation-1").gaugeStatus, "infrastructure");
    assert.equal(fs.readFileSync(path.join(workspace, "value.txt"), "utf8"), "old\n");
  });

  it("rejects a verifier that changes authored chassis bytes", async () => {
    const { workspace, factoryRoot } = fixture();
    const built = await runFactoryCodingCell({
      workspace,
      root: factoryRoot,
      jobId: "cell-mutating-gauge",
      task: "change old to new",
      verificationScript: "node verify.js",
      runAgentFn: successfulAgent(),
      verifier: async (candidate) => {
        fs.writeFileSync(path.join(candidate, "gauge-output.txt"), "unrecorded\n");
        return { pass: true, status: "pass" };
      },
    });

    assert.equal(built.manifest.finalInspection.status, "mutated-workspace");
    assert.equal(built.line.supervisor.status, "blocked");
    assert.equal(fs.existsSync(path.join(workspace, "gauge-output.txt")), false);
  });

  it("refuses stale-baseline promotion and rolls back a red live verification", async () => {
    const first = fixture();
    const stale = await runFactoryCodingCell({
      workspace: first.workspace,
      root: first.factoryRoot,
      jobId: "cell-stale",
      task: "change old to new",
      verificationScript: "node verify.js",
      runAgentFn: successfulAgent(),
    });
    fs.writeFileSync(path.join(first.workspace, "value.txt"), "operator edit\n");
    await assert.rejects(applyFactoryCodingCell({ manifestPath: stale.manifestPath }), /live workspace changed/);
    assert.equal(fs.readFileSync(path.join(first.workspace, "value.txt"), "utf8"), "operator edit\n");

    const second = fixture();
    const releasable = await runFactoryCodingCell({
      workspace: second.workspace,
      root: second.factoryRoot,
      jobId: "cell-rollback",
      task: "change old to new",
      verificationScript: "node verify.js",
      runAgentFn: successfulAgent(),
    });
    let calls = 0;
    await assert.rejects(applyFactoryCodingCell({
      manifestPath: releasable.manifestPath,
      verifier: async () => {
        calls++;
        return calls === 1
          ? { pass: true, status: "pass" }
          : { pass: false, status: "fail" };
      },
    }), /apply rolled back/);
    assert.equal(fs.readFileSync(path.join(second.workspace, "value.txt"), "utf8"), "old\n");

    const third = fixture();
    const protectedBuild = await runFactoryCodingCell({
      workspace: third.workspace,
      root: third.factoryRoot,
      jobId: "cell-mutating-apply-gauge",
      task: "change old to new",
      verificationScript: "node verify.js",
      runAgentFn: successfulAgent(),
    });
    await assert.rejects(applyFactoryCodingCell({
      manifestPath: protectedBuild.manifestPath,
      verifier: async (candidate) => {
        fs.writeFileSync(path.join(candidate, "gauge-output.txt"), "unrecorded\n");
        return { pass: true, status: "pass" };
      },
    }), /mutated-workspace/);
    assert.equal(fs.readFileSync(path.join(third.workspace, "value.txt"), "utf8"), "old\n");
    assert.equal(fs.existsSync(path.join(third.workspace, "gauge-output.txt")), false);
  });

  it("exposes separated build and confirmed apply commands to operators", async () => {
    const { workspace, factoryRoot } = fixture();
    const output = sink();
    const errors = sink();
    assert.equal(await runFactoryCommand([
      "factory", "build", "change old to new",
      "--verify", "node verify.js",
      "--job-id", "cell-cli",
      "--factory-home", factoryRoot,
    ], {
      cwd: workspace,
      stdout: output,
      stderr: errors,
      runAgentFn: successfulAgent(),
    }), 0);
    assert.match(output.text(), /status: released/);
    assert.equal(fs.readFileSync(path.join(workspace, "value.txt"), "utf8"), "old\n");

    const statsOutput = sink();
    assert.equal(await runFactoryCommand([
      "factory", "stats", "--factory-home", factoryRoot, "--json",
    ], { cwd: workspace, stdout: statsOutput, stderr: errors }), 0);
    const stats = JSON.parse(statsOutput.text());
    const implementation = stats.stations.find((station) => station.workerRef === "bantam-agent:injected");
    assert.equal(implementation.samples, 1);
    assert.equal(implementation.turns.mean, 1);
    assert.equal(implementation.totalTokens.mean, 123);

    const watchOutput = sink();
    assert.equal(await runFactoryCommand([
      "factory", "watch", "cell-cli", "--once", "--factory-home", factoryRoot, "--json",
    ], { cwd: workspace, stdout: watchOutput, stderr: errors }), 0);
    assert.equal(JSON.parse(watchOutput.text()).condition, "released");

    assert.equal(await runFactoryCommand([
      "factory", "apply", "cell-cli", "--factory-home", factoryRoot,
    ], { cwd: workspace, stdout: output, stderr: errors }), 2);
    assert.match(errors.text(), /repeat with --yes/);
    assert.equal(fs.readFileSync(path.join(workspace, "value.txt"), "utf8"), "old\n");

    assert.equal(await runFactoryCommand([
      "factory", "apply", "cell-cli", "--yes", "--factory-home", factoryRoot,
    ], { cwd: workspace, stdout: output, stderr: errors }), 0);
    assert.equal(fs.readFileSync(path.join(workspace, "value.txt"), "utf8"), "new\n");
    assert.match(output.text(), /APPLIED/);
  });

  it("uses the workspace's saved local worker for an unqualified build", async () => {
    const { root, workspace, factoryRoot } = fixture();
    const registry = path.join(root, "workers.json");
    fs.writeFileSync(registry, JSON.stringify([{ name: "test-local", endpoint: "http://127.0.0.1:53217", profile: "qwen4-native" }]));
    fs.mkdirSync(path.join(workspace, ".bantam"));
    fs.writeFileSync(path.join(workspace, ".bantam", "model-preference.json"), JSON.stringify({ kind: "local", name: "test-local" }));
    const previous = process.env.BANTAM_MODELS;
    process.env.BANTAM_MODELS = registry;
    try {
      const worker = successfulAgent(), errors = sink();
      const status = await runFactoryCommand(["factory", "build", "change old to new", "--verify", "node verify.js", "--factory-home", factoryRoot], {
        cwd: workspace, env: {}, stdout: sink(), stderr: errors,
        runAgentFn: async options => {
          assert.equal(options.model.endpoint, "http://127.0.0.1:53217");
          assert.equal(options.model.profileName, "qwen4-native");
          return worker(options);
        },
        verifier: async () => ({ pass: true, status: "pass" }),
      });
      assert.equal(status, 0, errors.text());
    } finally {
      if (previous === undefined) delete process.env.BANTAM_MODELS;
      else process.env.BANTAM_MODELS = previous;
    }
  });

  it("uses the served model's native profile for an explicit local build endpoint", async () => {
    const server = http.createServer((request, response) => {
      assert.equal(request.url, "/v1/models");
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ data: [{ id: "Qwen4-35B-A3B" }] }));
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const { workspace, factoryRoot } = fixture();
      const worker = successfulAgent();
      const errors = sink();
      const status = await runFactoryCommand(["factory", "build", "change old to new",
        "--endpoint", `http://127.0.0.1:${server.address().port}`, "--verify", "node verify.js",
        "--factory-home", factoryRoot], {
        cwd: workspace, stdout: sink(), stderr: errors,
        runAgentFn: async options => {
          assert.equal(options.model.profileName, "qwen4-native");
          return worker(options);
        },
        verifier: async () => ({ pass: true, status: "pass" }),
      });
      assert.equal(status, 0, errors.text());
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  it("forwards explicit CLI reasoning modes and rejects missing or invalid values", async () => {
    for (const mode of ['off', 'auto', 'always']) {
      const { workspace, factoryRoot } = fixture();
      const output = sink(), errors = sink(), worker = successfulAgent();
      let received;
      const status = await runFactoryCommand(['factory', 'build', 'change old to new',
        '--verify', 'node verify.js', '--factory-home', factoryRoot, '--think', mode], {
        cwd: workspace, stdout: output, stderr: errors,
        runAgentFn: async options => { received = options.thinkMode; return worker(options); },
        verifier: async () => ({ pass: true, status: 'pass' }),
      });
      assert.equal(status, 0, errors.text());
      assert.equal(received, mode);
    }
    for (const argumentsAfterThink of [[], ['sometimes'], ['0'], ['--json']]) {
      const { workspace, factoryRoot } = fixture();
      const errors = sink();
      const status = await runFactoryCommand(['factory', 'build', 'change old to new',
        '--verify', 'node verify.js', '--factory-home', factoryRoot, '--think', ...argumentsAfterThink], {
        cwd: workspace, stdout: sink(), stderr: errors,
        runAgentFn: async () => { assert.fail('Invalid reasoning options must not launch a worker'); },
      });
      assert.equal(status, 2);
      assert.match(errors.text(), /--think requires auto, always, or off/);
    }
    const { workspace, factoryRoot } = fixture(), errors = sink();
    assert.equal(await runFactoryCommand(['factory', 'build', 'change old to new',
      '--verify', 'node verify.js', '--factory-home', factoryRoot,
      '--cell', 'keyed-lifecycle', '--think', 'off'], {
      cwd: workspace, stdout: sink(), stderr: errors,
      runAgentFn: async () => { assert.fail('An unsupported cell cannot silently ignore an explicit mode'); },
    }), 2);
    assert.match(errors.text(), /--think is supported by the general coding cell/);
    const help = sink();
    assert.equal(await runFactoryCommand(['factory', '--help'], { stdout: help, stderr: sink() }), 0);
    assert.match(help.text(), /--think auto\|always\|off \(general cell; default auto\)/);
  });
});

describe("bounded coding cell handoff", () => {
  it("requires different focused and final checks and a probe inside the supplied workspace", async () => {
    const { workspace, factoryRoot } = fixture();
    const options = { workspace, root: factoryRoot, task: "edit value.txt", handoffFile: "value.txt",
      verificationScript: "node verify.js", focusedVerificationScript: "node verify.js" };
    await assert.rejects(runFactoryCodingCell(options), /separate final verifier/);
    await assert.rejects(runFactoryCodingCell({ ...options, focusedVerificationScript: "node smoke.js", handoffProbe: "../check.mjs" }), /relative JavaScript/);
  });
});
