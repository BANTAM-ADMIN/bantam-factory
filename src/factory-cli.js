import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseArgs } from "./cli-args.js";
import { ModelClient } from "./model.js";
import { fetchModelId } from "./artifact.js";
import { loadModelPreference } from "./model-preference.js";
import { readModelRegistry } from "./model-launcher.js";
import { normalizeThinkMode, THINK_MODES } from "./thinking.js";
import { formatWorkflowReport, workflowReport } from "./factory/workflow-report.js";
import { FactoryStore } from "./factory/store.js";
import { localSwarmStatus, localSwarmWorker, proposeSwarmPlan, runFactorySwarm } from "./factory/swarm-cell.js";
import { validateAgentMode } from "./factory/agent-mode.js";
import { withCodexPlanner } from "./factory/codex-planner.js";
import { runWithSwarmScreen, SwarmScreen, swarmLayout, useSwarmTui } from "./factory/swarm-tui.js";
import { readSwarmPlanning, startLocalSwarm } from "./factory/swarm-start.js";
import { MODEL_PROFILES } from "./profiles.js";
import { readSwarmAcceptanceTest, reconcileSwarmCandidates } from "./factory/swarm-reconcile.js";
import { runSwarmPair } from "./factory/swarm-pair.js";
import { auditFactoryTraveler, factoryFrameAt, projectFactorySupervisor } from "./factory/traveler.js";
import { formatFactoryFloor, formatFactoryLiveness, projectFactoryLiveness } from "./factory/supervisor.js";
import { collectFactoryReportEvidence, writeFactoryReport } from "./factory/html-report.js";
import { startFactoryFloorServer } from "./factory/floor-server.js";
import { startFactoryYardServer } from "./factory/yard-server.js";
import { formatFactoryDispatchBoard, projectFactoryDispatchBoard } from "./factory/dispatch-board.js";
import { formatFactoryShadowSchedule, projectFactoryShadowSchedule } from "./factory/shadow-schedule.js";
import {
  applyFactoryCodingCell,
  runFactoryCodingCell,
} from "./factory/coding-cell.js";
import { buildFactoryPerformanceReport, formatFactoryPerformance } from "./factory/performance.js";
import { runLifecycleFactoryCell } from "./factory/lifecycle-cell.js";
import { formatLifecycleCohort, loadLifecycleCohort, runLifecycleCohort } from "./factory/lifecycle-cohort.js";
import { formatStaffingRecommendation, formatWorkforce, WorkforceRegistry } from "./factory/workforce.js";
import { onboardLocalWorker } from "./factory/worker-onboarding.js";
import { certifyContractEdgeWorker, runContractEdgeFactoryCell, runContractTestPlanFactoryCell } from "./factory/contract-edge-cell.js";
import { certifyTestScenarioWorker, runTestScenarioFactoryCell } from "./factory/test-scenario-cell.js";
import { formatFactoryBlueprint, loadFactoryBlueprint, projectFactoryBlueprint, writeFactoryBlueprintReport } from "./factory/blueprint.js";
import { analyzeFactoryProcess, formatProcessChangeOrder } from "./factory/process-engineer.js";
import {
  buildClaimRunRecord,
  evaluateProofLadder,
  formatProofLedger,
  loadClaimRunRecord,
  loadProofLadder,
} from "./factory/claim-ledger.js";

const FACTORY_BOOLEAN_FLAGS = new Set(["help", "json", "tui", "no-tui", "yes", "once", "codex", "review-edits", "measure", "scope-brief", "independent", "reuse-check", "interleave-checks", "batch-public-checks", "compact-history", "full-brief", "agent-loop", "preserve-tests", "allow-error-channel-change"]);

export async function runFactoryCommand(argv, {
  cwd = process.cwd(),
  env = process.env,
  stdout = process.stdout,
  stdin = process.stdin,
  interrupt,
  stderr = process.stderr,
  model = undefined,
  runAgentFn = undefined,
  verifier,
  runLifecycleCohortFn = runLifecycleCohort,
  connectPlanner,
  startFloorServerFn = startFactoryFloorServer,
  startYardServerFn = startFactoryYardServer,
  onboardLocalWorkerFn = onboardLocalWorker,
  runContractEdgeFactoryCellFn = runContractEdgeFactoryCell,
  runContractTestPlanFactoryCellFn = runContractTestPlanFactoryCell,
  runTestScenarioFactoryCellFn = runTestScenarioFactoryCell,
  onSwarmJob,
  signal = null,
} = {}) {
  let args;
  try { args = parseArgs(argv, FACTORY_BOOLEAN_FLAGS); }
  catch (error) {
    stderr.write(`factory: ${error.message}\n`);
    return 2;
  }
  let subcommand = String(args._[1] ?? "list").toLowerCase();
  const swarm = subcommand === "swarm";
  if (args.help || (swarm && (args._[2] === "help" || (args._.length === 2 && Object.keys(args).length === 1)))) {
    stdout.write((swarm ? swarmUsage(args._[2]) : factoryUsage()) + "\n");
    return 0;
  }
  if (swarm && args._[2] === "demo") {
    const allowed = ["_", "json", "endpoint", "factory-home", "slots", "job-id", "tui", "no-tui"];
    if (args._.length !== 3 || Object.keys(args).some(k => !allowed.includes(k))) {
      stderr.write("factory swarm demo: use --help for the available options\n");
      return 2;
    }
    const dir = fileURLToPath(new URL("../examples/factory/swarm-metrics/", import.meta.url));
    args._[2] = "start";
    Object.assign(args, { "brief-file": path.join(dir, "brief.txt"), "checks-dir": dir,
      independent: true, "reuse-check": true });
  }
  if (swarm && args._.length === 2) {
    if (args.status === true) {
      args._.push("status");
      delete args.status;
    } else if (args.task !== undefined || args["brief-file"] !== undefined) {
      args._.push("start");
      if (typeof args.task === "string") {
        args._.push(args.task);
        delete args.task;
      }
    }
  }
  // Reuse Factory's job readers for the short swarm forms.
  if (swarm && ["watch", "workflow", "floor"].includes(args._[2])) {
    args._.splice(1, 1);
    subcommand = args._[1];
  }
  const unknown = Object.keys(args).find((key) => !new Set([
    "_", "help", "json", "tui", "no-tui", "yes", "once", "codex", "factory-home", "at", "timeline", "output",
    "workspace", "verify", "focused-verify", "handoff-file", "handoff-probe", "shared-example", "reference-module", "checks-dir", "review-file", "max-turns", "verify-timeout", "job-id", "think",
    "interval", "idle-after", "port",
    "cell", "public-verify", "editable", "preserve-tests", "allow-error-channel-change", "diagnosis-turns", "mutation-turns", "rework-cycles",
    "model", "effort", "endpoint", "profile", "id", "order", "timeout", "agent-mode", "measure", "scope-brief", "independent", "reuse-check", "interleave-checks", "batch-public-checks", "compact-history", "full-brief", "brief-file", "dispatch-policy", "in-flight", "dispatchers", "follow-ups",
    "station-ref", "task-family", "status", "evidence", "limits", "reason",
    "condition", "code", "ttl", "slots", "quota", "capabilities", "max-p95", "max-cost",
    "source-home", "catalog", "expected", "n-predict", "edge-id",
    "ladder", "require", "reuse-from", "review-owner", "review-edits", "agent-loop", "cui-root", "comfy-config", "root", "python", "image-worker", "modeling-worker", "history-mode", "acceptance-test",
  ]).has(key));
  if (unknown) {
    stderr.write(`factory: unknown option --${unknown}\n`);
    return 2;
  }
  const generalBuildFlag = ["preserve-tests", "allow-error-channel-change"].find(name => args[name]);
  if (generalBuildFlag && subcommand !== "build") {
    stderr.write(`factory: --${generalBuildFlag} requires a general build\n`);
    return 2;
  }
  const swarmAction = subcommand === "swarm" ? args._[2] : null;
  const watchSwarm = swarm && subcommand === "watch";
  if ((args.tui || args["no-tui"]) && (!watchSwarm && !["start", "run"].includes(swarmAction))) {
    stderr.write("factory: --tui and --no-tui apply to swarm start, run and watch\n");
    return 2;
  }
  if (args.tui && args["no-tui"]) {
    stderr.write("factory swarm: choose --tui or --no-tui\n");
    return 2;
  }
  if (swarmAction === "status") {
    try {
      if (args._.length !== 3 || Object.keys(args).some(key => !["_", "endpoint", "json"].includes(key)))
        throw Error("expected status [--endpoint URL] [--json]");
      if (args.endpoint !== undefined && (typeof args.endpoint !== "string" || !args.endpoint.trim()))
        throw Error("--endpoint requires a loopback URL");
      const info = await localSwarmStatus(args.endpoint, signal);
      stdout.write((args.json ? JSON.stringify(info, null, 2) : formatSwarmStatus(info)) + "\n");
      return 0;
    } catch (error) {
      stderr.write("factory swarm status: " + error.message + "\n");
      return 2;
    }
  }
  const agentMode = args["agent-mode"] ?? null;
  try {
    validateAgentMode(agentMode);
    if (args["dispatch-policy"] !== undefined && (typeof args["dispatch-policy"] !== "string"
        || !args["dispatch-policy"].trim() || (swarmAction !== "start"
        && !(swarmAction === "run" && args["agent-loop"] && agentMode === "adaptive"))))
      throw Error("--dispatch-policy FILE requires swarm start or an adaptive swarm run");
    if (args["interleave-checks"] && (args["follow-ups"] || (swarmAction !== "start"
        && !(swarmAction === "run" && args["agent-loop"] && agentMode === "adaptive"))))
      throw Error("--interleave-checks needs an adaptive swarm without follow-ups");
    if (args["compact-history"] && !args["follow-ups"])
      throw Error("--compact-history requires --follow-ups");
    if (args["batch-public-checks"] && !args["follow-ups"])
      throw Error("--batch-public-checks requires --follow-ups");
    if (args["reuse-check"] && swarmAction !== "start"
        && !(swarmAction === "run" && args["agent-loop"] && agentMode === "adaptive"))
      throw Error("--reuse-check requires swarm start or an adaptive swarm run");
    if ((args["full-brief"] || args["brief-file"] !== undefined) && swarmAction !== "start")
      throw Error("--full-brief and --brief-file require swarm start");
    if (args.independent && (swarmAction !== "start" || !args["checks-dir"] || args["full-brief"]))
      throw Error("--independent requires swarm start with --checks-dir and cannot use --full-brief");
    if (args["scope-brief"] && swarmAction !== "plan") throw Error("--scope-brief requires swarm plan");
    if (args.codex && swarmAction && swarmAction !== "plan" && swarmAction !== "studio")
      throw Error("--codex coordinates swarm plan. Run the approved plan on the local worker without --codex");
    if (args.measure && !(swarmAction === "run" || (subcommand === "build" && (!args.cell || args.cell === "general"))))
      throw Error("--measure requires a general build or swarm run");
    if (args["follow-ups"] !== undefined && swarmAction !== "start" && (swarmAction !== "run" || !args["agent-loop"] || agentMode !== "adaptive"
        || typeof args["follow-ups"] !== "string" || !args["follow-ups"].trim()))
      throw Error("--follow-ups FILE requires swarm run --agent-loop --agent-mode adaptive");
    if (args.dispatchers !== undefined && swarmAction !== "start" && (swarmAction !== "run" || !args["agent-loop"] || typeof args.dispatchers !== "string"))
      throw Error("--dispatchers N requires swarm run --agent-loop");
    if (args["in-flight"] !== undefined && swarmAction !== "start" && (swarmAction !== "run" || !args["agent-loop"] || typeof args["in-flight"] !== "string"))
      throw Error("--in-flight N requires swarm run --agent-loop");
    if (swarmAction === "run" && (args.slots === true || args["n-predict"] === true))
      throw Error("--slots and --n-predict require a positive integer");
    if (agentMode && subcommand !== "build" && !(swarmAction === "run" && args["agent-loop"]))
      throw Error("--agent-mode requires build or swarm run --agent-loop");
    if (agentMode && subcommand === "build" && (args.codex || (args.cell && args.cell !== "general")
        || (args.profile !== undefined && args.profile !== "qwen4-native")
        || (model === undefined && typeof args.endpoint !== "string")))
      throw Error("--agent-mode needs a general build and a local Qwen4 --endpoint");
  } catch (error) {
    stderr.write("factory: " + error.message + "\n");
    return 2;
  }
  if (args["agent-loop"] && swarmAction !== "run") {
    stderr.write("factory: --agent-loop requires swarm run\n");
    return 2;
  }
  if (swarmAction === "run" && args["max-turns"] !== undefined) {
    if (!args["agent-loop"] || typeof args["max-turns"] !== "string") {
      stderr.write("factory swarm: --max-turns N requires --agent-loop and a positive turn count\n");
      return 2;
    }
  }
  const acceptance = args["acceptance-test"];
  if (acceptance !== undefined) {
    if (!["pair", "reconcile", "start"].includes(swarmAction)) {
      stderr.write("factory: --acceptance-test applies to swarm start, pair and reconcile\n");
      return 2;
    }
    if (typeof acceptance !== "string" || !acceptance.trim()) {
      stderr.write("factory swarm: --acceptance-test requires a value\n");
      return 2;
    }
  }
  if (args["history-mode"] !== undefined && swarmAction !== "studio") {
    stderr.write("factory: --history-mode applies to swarm studio\n");
    return 2;
  }
  if (args["checks-dir"] !== undefined && !["start","plan"].includes(swarmAction)) {
    stderr.write("factory: --checks-dir applies to swarm start and plan\n");
    return 2;
  }
  if (args["review-owner"] !== undefined && swarmAction !== "run") {
    stderr.write("factory: --review-owner applies to swarm run\n");
    return 2;
  }
  if (args["review-edits"] && swarmAction !== "run") {
    stderr.write("factory: --review-edits applies to swarm run\n");
    return 2;
  }
  if (args["review-file"] !== undefined && !["plan", "run"].includes(swarmAction)) {
    stderr.write("factory: --review-file applies to swarm plan and swarm run\n");
    return 2;
  }
  if (args["factory-home"] === true) {
    stderr.write("factory: --factory-home requires a directory\n");
    return 2;
  }
  const root = resolveFactoryHome({ cwd, env, explicit: args["factory-home"] });
  const store = new FactoryStore(root);
  const screen = (watchSwarm || ["start", "run"].includes(swarmAction)) && useSwarmTui(args, stdout, env)
    ? new SwarmScreen({ stdout, stdin, env, store, interrupt, watch: watchSwarm }) : null;

  if (subcommand === "workflow") {
    try {
      if (args._.length !== 3) throw Error("expected a job id");
      const report = workflowReport(root, args._[2]);
      stdout.write((args.json ? JSON.stringify(report, null, 2) : formatWorkflowReport(report)) + "\n");
      return 0;
    } catch (error) { stderr.write("factory workflow: " + error.message + "\n"); return 2; }
  }

  if (subcommand === "settings" && args._[2] === "nedo") {
    try {
      const { saveUserSetting } = await import("./logic/user-settings.js");
      const { nedoPreference } = await import("./logic/modeling-worker-setting.js");
      let worker = nedoPreference(env);
      if (args._[3] === "off" && args._.length === 4 && !args.root && !args.python) worker = null;
      else if (args._.length !== 3) throw Error("Use factory settings nedo --root DIR --python EXECUTABLE, or nedo off");
      else if (args.root !== undefined || args.python !== undefined) {
        if (typeof args.root !== "string" || typeof args.python !== "string") throw Error("Supply both --root and --python");
        worker = { root: path.resolve(cwd, args.root), python: path.resolve(cwd, args.python) };
        for (const name of ["infer.py", "config.yaml", "checkpoints/2026-12-05.pt"])
          if (!fs.statSync(path.join(worker.root, name), { throwIfNoEntry: false })?.isFile()) throw Error("Missing NeDO file: " + name);
        fs.accessSync(worker.python, fs.constants.X_OK);
      } else { stdout.write(JSON.stringify(worker) + "\n"); return 0; }
      if (!saveUserSetting("studioNedo", worker)) throw Error("Could not save NeDO configuration");
      stdout.write(JSON.stringify(worker) + "\n");
      return 0;
    } catch (e) { stderr.write(e.message + "\n"); return 2; }
  }
  if (subcommand === "settings" && args._[2] === "modeling-worker") {
    try {
      const { saveModelingWorker, modelingWorkerPreference } = await import("./logic/modeling-worker-setting.js");
      if (args._.length > 4) throw Error("expected one modeling worker name");
      stdout.write((args._[3] === undefined ? modelingWorkerPreference() : saveModelingWorker(args._[3])) + "\n");
      return 0;
    } catch (e) { stderr.write(e.message + "\n"); return 2; }
  }
  if (subcommand === "settings" && args._[2] === "image-worker") {
    try {
      const { saveImageWorker, imageWorkerPreference } = await import("./logic/image-worker-setting.js");
      if (args._.length > 4) throw Error("expected one worker name");
      const worker = args._[3] ?? imageWorkerPreference();
      const options = {};
      if (args["cui-root"] !== undefined) {
        const dir = path.resolve(cwd, args["cui-root"]);
        if (!fs.existsSync(path.join(dir, "STUDIO_REFACTOR/backend/local_gpu.py"))) throw Error("Expected a CUI installation");
        options.cuiRoot = dir;
        options.comfyConfig = "";
      }
      if (args["comfy-config"] !== undefined) options.comfyConfig = path.resolve(cwd, args["comfy-config"]);
      if (args._[3] || Object.keys(options).length) saveImageWorker(worker, undefined, options);
      stdout.write(worker + "\n");
      return 0;
    } catch (e) { stderr.write(e.message + "\n"); return 2; }
  }
  if (swarmAction === "studio") {
    try {
      if (args._.length !== 4) throw Error("supply one quoted project goal");
      for (const name of ["workspace", "cui-root"]) {
        if (args[name] !== undefined && typeof args[name] !== "string") throw Error("--" + name + " requires a directory");
      }
      const { runStudio, studioConfig } = await import("./factory/studio/coordinator.js");
      const result = await runStudio({
        task: args._[3], root, endpoint: args.endpoint, jobId: args["job-id"], signal,
        contextMode: args["history-mode"],
        workspace: args.workspace && path.resolve(cwd, args.workspace),
        config: studioConfig(env, { modelingWorker: args["modeling-worker"], comfyConfig: args["comfy-config"] && path.resolve(cwd, args["comfy-config"]), cuiRoot: args["cui-root"] && path.resolve(cwd, args["cui-root"]), codex: args.codex, worker: args["image-worker"] }),
        maxTurns: args["max-turns"] === undefined ? 32 : Number(args["max-turns"]),
        onStep: step => stderr.write("studio " + step.turn + " " + step.tool + (step.observed.error ? " · " + step.observed.error : "") + "\n"),
      });
      stdout.write(JSON.stringify(result, null, 2) + "\n");
      return result.status === "reviewed" ? 0 : 1;
    } catch (error) { stderr.write("factory swarm studio: " + error.message + "\n"); return 2; }
  }
  if (subcommand === "swarm") {
    const review = args["review-file"];
    if (review !== undefined && (typeof review !== "string" || !review.trim())) {
      stderr.write("factory swarm: --review-file requires a file path\n");
      return 2;
    }
    const reviewFile = review === undefined ? null : path.resolve(cwd, review);
    if (swarmAction === "start") {
      try {
        const allowed = new Set(["_", "json", "tui", "no-tui", "factory-home", "job-id", "endpoint", "slots", "n-predict", "max-turns",
          "acceptance-test", "think", "checks-dir", "follow-ups", "in-flight", "dispatchers", "brief-file", "full-brief", "independent", "reuse-check", "interleave-checks", "batch-public-checks", "compact-history", "shared-example", "dispatch-policy"]);
        for (const [name, value] of Object.entries(args)) {
          if (!allowed.has(name)) throw Error("unsupported swarm start option --" + name);
          if (!["_","json","tui","no-tui","full-brief","independent","reuse-check","interleave-checks","batch-public-checks","compact-history"].includes(name) && (typeof value !== "string" || !value.trim()))
            throw Error("--" + name + " requires a value");
        }
        const file = key => args[key] && path.resolve(cwd, args[key]);
        const count = key => args[key] === undefined ? undefined : Number(args[key]);
        if (args._.length !== (args["brief-file"] ? 3 : 4)) throw Error("provide one project brief or --brief-file FILE");
        const result = await runWithSwarmScreen(screen, onProgress => startLocalSwarm({
          onProgress,
          root, signal, verifier, jobId: args["job-id"], endpoint: args.endpoint, reuseCheck: args["reuse-check"], batchPublicChecks: args["batch-public-checks"], compactHistory: args["compact-history"], interleaveChecks: args["interleave-checks"],
          task: args["brief-file"] ? fs.readFileSync(file("brief-file"),"utf8") : args._[3],
          dispatchPolicy: file("dispatch-policy"), checksDir: file("checks-dir"), acceptanceFile: file("acceptance-test"), followUps: file("follow-ups"),
          sharedExample: args["shared-example"], thinkMode: args.think, scopeBrief: !args["full-brief"], independent: args.independent,
          slots: count("slots"), maxTokens: count("n-predict"), maxTurns: count("max-turns"),
          dispatchers: count("dispatchers"), inFlight: count("in-flight"),
        }));
        const preview = result.status === "completed-unverified";
        onSwarmJob?.({ root, jobId: result.jobId, status: result.status });
        stdout.write(args.json ? JSON.stringify(result,null,2) + "\n" : [
          result.jobId + " " + result.status + " · " + (result.candidate ?? result.reason),
          "Plan  " + result.plan,
          result.planning.ms + "ms planning · " + result.totalMs + "ms total",
          ...(preview ? ["Preview passed model-generated checks only. Provide independent acceptance for release."] : []),
        ].join("\n") + "\n");
        return result.status === "released" || preview ? 0 : signal?.aborted ? 130 : 1;
      } catch (error) {
        if (signal?.aborted) { stderr.write("factory swarm start: interrupted\n"); return 130; }
        stderr.write("factory swarm start: " + error.message + "\n");
        return 2;
      }
    }
    if (swarmAction === "pair") {
      try {
        if (args._.length !== 4) throw Error("expected a swarm plan JSON file");
        const supported = ["_", "json", "factory-home", "job-id", "endpoint", "slots", "n-predict", "acceptance-test"];
        const unused = Object.keys(args).find(name => !supported.includes(name));
        if (unused) throw Error("unsupported pair option --" + unused);
        for (const name of supported.slice(2)) {
          if (args[name] !== undefined && (typeof args[name] !== "string" || !args[name].trim()))
            throw Error("--" + name + " requires a value");
        }
        const result = await runSwarmPair({
          file: path.resolve(cwd, args._[3]), root, signal, verifier, endpoint: args.endpoint, jobId: args["job-id"],
          slots: args.slots === undefined ? undefined : Number(args.slots),
          maxTokens: args["n-predict"] === undefined ? undefined : Number(args["n-predict"]),
          acceptanceFile: acceptance && path.resolve(cwd, acceptance),
        });
        if (args.json) stdout.write(JSON.stringify(result, null, 2) + "\n");
        else {
          stdout.write(result.jobId + " " + result.status + " · " + (result.candidate ?? result.reason) + "\n");
          if (result.candidate) {
            const { preferred, strategy, adopted } = result.handoff;
            const selection = strategy === "peer" ? "solo" : preferred;
            stdout.write("Selected " + selection + (strategy === "mixed" ? " with solo files " + adopted.map(id => id + ".mjs").join(", ") : "") + "\n");
          }
        }
        return result.status === "verified" ? 0 : 1;
      } catch (error) { stderr.write("factory swarm pair: " + error.message + "\n"); return 2; }
    }
    if (swarmAction === "reconcile") {
      try {
        if (args._.length !== 6 || typeof args.output !== "string" || !args.output.trim())
          throw Error("expected <plan.json> <base-dir> <peer-dir> --output <new-dir>");
        const [file, baseDir, peerDir] = args._.slice(3).map(p => path.resolve(cwd, p));
        const acceptanceTest = readSwarmAcceptanceTest(acceptance && path.resolve(cwd, acceptance));
        const result = await reconcileSwarmCandidates({ file, baseDir, peerDir, output: path.resolve(cwd, args.output), acceptanceTest, signal, verifier });
        const summary = result.candidate ? `verified ${result.strategy} · ${result.candidate}` : "held · see result.json in " + args.output;
        stdout.write((args.json ? JSON.stringify(result, null, 2) : summary) + "\n");
        return result.status === "verified" ? 0 : 1;
      } catch (error) { stderr.write("factory swarm reconcile: " + error.message + "\n"); return 2; }
    }
    if (args._[2] === "plan" && args._.length === 4) {
      try {
        const reference = args["reference-module"];
        if (reference !== undefined && (typeof reference !== "string" || !reference.trim()))
          throw Error("--reference-module requires a file path");
        const checks = args["checks-dir"];
        if (checks !== undefined && (typeof checks !== "string" || !checks.trim()))
          throw Error("--checks-dir requires a directory");
        if (args.codex && args.endpoint !== undefined) throw Error("choose --codex or a local --endpoint");
        if (args.codex && args.think !== undefined) throw Error("use --effort with --codex");
        if (args.think !== undefined && !["off","always","auto"].includes(args.think))
          throw Error("planner --think requires auto, always, or off");
        if (!args.codex && (args.model !== undefined || args.effort !== undefined))
          throw Error("swarm plan --model and --effort require --codex");
        for (const key of ["model", "effort"]) if (args[key] !== undefined && (typeof args[key] !== "string" || !args[key].trim()))
          throw Error("--" + key + " requires a value");
        const propose = worker => proposeSwarmPlan({ worker, thinkMode: args.think, scopeBrief: args["scope-brief"], task: args._[3], sharedExample: args["shared-example"],
          reviewFile,
          checksDir: checks ? path.resolve(cwd, checks) : null,
          referenceModule: reference ? path.resolve(cwd, reference) : null, endpoint: args.endpoint, signal, verifier });
        const plan = args.codex ? await withCodexPlanner(await factoryCodexOptions(args), propose, connectPlanner) : await propose();
        stdout.write(JSON.stringify(plan, null, 2) + "\n");
        return 0;
      } catch (error) { stderr.write("factory swarm plan: " + error.message + "\n"); return 2; }
    }
    if (swarmAction !== "run") {
      stderr.write("factory swarm: expected a command. See bantamfactory swarm --help\n");
      return 2;
    }
    if (args._.length !== 4) {
      stderr.write("factory swarm run requires a plan JSON file\n");
      return 2;
    }
    try {
      const result = await runWithSwarmScreen(screen, onProgress => runFactorySwarm({
        onProgress,
        shareDirectory: env.BANTAM_SWARM_SHARE_DIR,
        file: path.resolve(cwd, args._[3]), root, signal,
        agentLoop: args["agent-loop"] === true,
        agentMode, measure: args.measure, reuseCheck: args["reuse-check"], batchPublicChecks: args["batch-public-checks"], compactHistory: args["compact-history"], interleaveChecks: args["interleave-checks"],
        dispatchPolicy: args["dispatch-policy"] && path.resolve(cwd,args["dispatch-policy"]),
        inFlight: args["in-flight"] === undefined ? undefined : Number(args["in-flight"]),
        dispatchers: args.dispatchers === undefined ? undefined : Number(args.dispatchers),
        followUps: args["follow-ups"] ? path.resolve(cwd, args["follow-ups"]) : null,
        maxTurns: args["max-turns"] === undefined ? undefined : Number(args["max-turns"]),
        reviewOwner: args["review-owner"], reviewFile, reviewEdits: args["review-edits"] === true,
        endpoint: args.endpoint, jobId: args["job-id"], reuseFrom: args["reuse-from"],
        slots: args.slots === undefined ? undefined : Number(args.slots),
        maxTokens: args["n-predict"] === undefined ? undefined : Number(args["n-predict"]),
        verifier,
      }));
      onSwarmJob?.({ root, jobId: result.jobId, status: result.status });
      stdout.write(args.json ? JSON.stringify(result, null, 2) + "\n"
        : result.jobId + " " + result.status + " · " + (result.candidate ?? result.reason) + "\n");
      return result.status === "released" ? 0 : signal?.aborted ? 130 : 1;
    } catch (error) {
      if (signal?.aborted) { stderr.write("factory swarm: interrupted\n"); return 130; }
      stderr.write("factory swarm: " + error.message + "\n");
      return 2;
    }
  }

  if (subcommand === "engineer") {
    // Observe-only: proposes merges, never applies one.
    const jobId = args._[2];
    if (!jobId) { stderr.write("factory: engineer requires a job id\n"); return 2; }
    let events;
    try { events = store.load(String(jobId)); }
    catch (error) { stderr.write(`factory engineer: ${error.message}\n`); return 1; }
    const order = analyzeFactoryProcess(events, { articleCount: 1 });
    stdout.write(args.json ? `${JSON.stringify(order, null, 2)}\n` : `${formatProcessChangeOrder(order)}\n`);
    return 0;
  }

  if (subcommand === "claims") {
    // The ledger reads repository-relative evidence, so it is anchored to the
    // working tree rather than to the factory home.
    const ladderFile = typeof args.ladder === "string"
      ? path.resolve(cwd, args.ladder)
      : path.resolve(cwd, "src/factory/claims/proof-ladder.json");
    const recordFile = path.resolve(cwd, ".bantam/factory-claims/run-record.json");
    let ladder;
    try { ladder = loadProofLadder(ladderFile); }
    catch (error) { stderr.write(`factory claims: ${error.message}\n`); return 2; }
    if (args.verify === true) {
      let record;
      try { record = buildClaimRunRecord({ ladder, root: cwd }); }
      catch (error) { stderr.write(`factory claims: cannot run declared suites: ${error.message}\n`); return 1; }
      fs.mkdirSync(path.dirname(recordFile), { recursive: true });
      fs.writeFileSync(recordFile, `${JSON.stringify(record, null, 2)}\n`);
      stdout.write(`factory claims: recorded ${record.suites.length} suite runs to ${path.relative(cwd, recordFile)}\n`);
    }
    let record = null;
    try { record = loadClaimRunRecord(recordFile); }
    catch (error) { stderr.write(`factory claims: ${error.message}\n`); return 1; }
    const ledger = evaluateProofLadder({ ladder, root: cwd, runRecord: record });
    stdout.write(args.json ? `${JSON.stringify(ledger, null, 2)}\n` : `${formatProofLedger(ledger)}\n`);
    if (typeof args.require === "string") {
      const wanted = args.require.toUpperCase();
      if (!ladder.rungs.some((rung) => rung.id === wanted)) {
        stderr.write(`factory claims: --require names an unknown rung: ${wanted}\n`);
        return 2;
      }
      const earned = ledger.highestEarned;
      const satisfied = earned !== null && earned >= wanted;
      if (!satisfied) {
        stderr.write(`factory claims: required ${wanted}, highest earned is ${earned ?? "none"}\n`);
        return 1;
      }
    }
    return 0;
  }

  if (subcommand === "blueprint") {
    const action = String(args._[2] ?? "show").toLowerCase();
    const file = args._[3];
    if (!file || args._.length !== 4 || !new Set(["show", "report"]).has(action)) {
      stderr.write("factory: blueprint requires show|report and exactly one JSON file\n");
      return 2;
    }
    try {
      const compiled = loadFactoryBlueprint(path.resolve(cwd, file));
      const events = typeof args["job-id"] === "string" ? store.load(args["job-id"]) : null;
      const projection = projectFactoryBlueprint(compiled, { events });
      if (action === "show") {
        stdout.write(args.json ? `${JSON.stringify(projection, null, 2)}\n` : `${formatFactoryBlueprint(projection)}\n`);
      } else {
        if (typeof args.output !== "string") throw new Error("blueprint report requires --output FILE");
        const output = writeFactoryBlueprintReport(path.resolve(cwd, args.output), projection);
        stdout.write(args.json ? `${JSON.stringify({ schema: 1, kind: "bantam.factory-blueprint-report", blueprintRef: projection.blueprintRef, routeRef: projection.routeRef, jobId: projection.jobId, output }, null, 2)}\n` : `factory blueprint report ${output}\n`);
      }
      return 0;
    } catch (error) {
      stderr.write(`factory blueprint failed: ${error.message}\n`);
      return 1;
    }
  }

  if (subcommand === "workers") {
    const action = String(args._[2] ?? "list").toLowerCase();
    const workforce = new WorkforceRegistry(root);
    try {
      if (action === "list") {
        if (args._.length !== 3 && args._.length !== 2) throw new Error("workers list does not accept a target");
        const state = workforce.project();
        stdout.write(args.json ? `${JSON.stringify(state, null, 2)}\n` : `${formatWorkforce(state)}\n`);
        return 0;
      }
      if (action === "eligible") {
        if (args._.length !== 3) throw new Error("workers eligible does not accept a target");
        if (typeof args["station-ref"] !== "string" || typeof args["task-family"] !== "string") throw new Error("workers eligible requires --station-ref and --task-family");
        const report = workforce.eligible({
          stationRef: args["station-ref"],
          taskFamily: args["task-family"],
          requiredCapabilities: commaList(args.capabilities),
          maxP95Ms: optionalNonNegative(args["max-p95"], "--max-p95"),
          maxExpectedCostUsd: optionalNonNegative(args["max-cost"], "--max-cost"),
        });
        stdout.write(args.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatStaffingRecommendation(report)}\n`);
        return report.selected ? 0 : 1;
      }
      if (!args.yes) throw new Error(`workers ${action} changes the workforce ledger; repeat with --yes`);
      if (action === "onboard") {
        if (args._.length !== 3) throw new Error("workers onboard does not accept a target");
        if (typeof args.endpoint !== "string") throw new Error("workers onboard requires --endpoint");
        const ttl = positiveIntegerOption(args.ttl, 60_000, "--ttl");
        const slots = nonNegativeIntegerOption(args.slots, null, "--slots");
        if (ttl.error || slots.error) throw new Error(ttl.error ?? slots.error);
        if (slots.value === 0) throw new Error("workers onboard --slots must be positive");
        const result = await onboardLocalWorkerFn({
          root,
          endpoint: args.endpoint,
          profile: typeof args.profile === "string" ? args.profile : "qwen",
          slots: slots.value,
          ttlMs: ttl.value,
        });
        stdout.write(args.json ? `${JSON.stringify(result, null, 2)}\n` : `onboarded ${result.worker.ref}\ncontext ${result.contextTokens}  slots ${result.declaredSlots}/${result.observedSlots}  grammar pass\nqualification not granted\n`);
        return 0;
      }
      if (action === "ingest") {
        const jobId = args._[3];
        if (!jobId || args._.length !== 4) throw new Error("workers ingest requires exactly one factory job id");
        if (typeof args["task-family"] !== "string") throw new Error("workers ingest requires --task-family");
        const sourceRoot = typeof args["source-home"] === "string" ? path.resolve(cwd, args["source-home"]) : root;
        const imported = workforce.ingestFactoryPerformance({ events: new FactoryStore(sourceRoot).load(jobId), taskFamily: args["task-family"] });
        stdout.write(args.json ? `${JSON.stringify(imported, null, 2)}\n` : `imported ${imported.length} station qualification specimen(s)\n`);
        return 0;
      }
      if (action === "certify-contract-edge") {
        const workerRef = args._[3];
        if (!workerRef || args._.length !== 4) throw new Error("workers certify-contract-edge requires exactly one worker ref");
        const result = certifyContractEdgeWorker({ workforce, workerRef });
        stdout.write(args.json ? `${JSON.stringify(result, null, 2)}\n` : `${result.alreadyQualified ? "already certified" : "certified"} ${workerRef}\npolicy ${result.policy.ref}\nstation ${result.qualification.stationRef}\n`);
        return 0;
      }
      if (action === "certify-test-scenario") {
        const workerRef = args._[3];
        if (!workerRef || args._.length !== 4) throw new Error("workers certify-test-scenario requires exactly one worker ref");
        const result = certifyTestScenarioWorker({ workforce, workerRef });
        stdout.write(args.json ? `${JSON.stringify(result, null, 2)}\n` : `${result.alreadyQualified ? "already certified" : "certified"} ${workerRef}\npolicy ${result.policy.ref}\nstation ${result.qualification.stationRef}\n`);
        return 0;
      }
      if (action === "install") {
        const file = args._[3];
        if (!file || args._.length !== 4) throw new Error("workers install requires exactly one profile JSON file");
        const profile = workforce.install(readJsonFile(path.resolve(cwd, file), "worker profile"));
        stdout.write(args.json ? `${JSON.stringify(profile, null, 2)}\n` : `installed ${profile.ref}\n`);
        return 0;
      }
      if (action === "qualify") {
        const workerRef = args._[3];
        if (!workerRef || args._.length !== 4) throw new Error("workers qualify requires exactly one worker ref");
        if (typeof args["station-ref"] !== "string" || typeof args["task-family"] !== "string") throw new Error("workers qualify requires --station-ref and --task-family");
        const event = workforce.qualify({
          workerRef,
          stationRef: args["station-ref"],
          taskFamily: args["task-family"],
          status: typeof args.status === "string" ? args.status : "candidate",
          evidence: typeof args.evidence === "string" ? readJsonFile(path.resolve(cwd, args.evidence), "qualification evidence") : null,
          limits: typeof args.limits === "string" ? readJsonFile(path.resolve(cwd, args.limits), "qualification limits") : null,
          reason: typeof args.reason === "string" ? args.reason : "operator qualification",
        });
        stdout.write(args.json ? `${JSON.stringify(event, null, 2)}\n` : `qualification recorded ${event.id}\n`);
        return 0;
      }
      if (action === "health") {
        const workerRef = args._[3];
        if (!workerRef || args._.length !== 4) throw new Error("workers health requires exactly one worker ref");
        if (typeof args.condition !== "string" || typeof args.code !== "string") throw new Error("workers health requires --condition and --code");
        const ttl = positiveIntegerOption(args.ttl, 60_000, "--ttl");
        const slots = nonNegativeIntegerOption(args.slots, null, "--slots");
        if (ttl.error || slots.error) throw new Error(ttl.error ?? slots.error);
        const event = workforce.observeHealth({
          workerRef,
          condition: args.condition,
          code: args.code,
          ttlMs: ttl.value,
          slotsAvailable: slots.value,
          quotaRemaining: optionalNonNegative(args.quota, "--quota"),
          detail: typeof args.reason === "string" ? args.reason : null,
        });
        stdout.write(args.json ? `${JSON.stringify(event, null, 2)}\n` : `health recorded ${event.id}\n`);
        return 0;
      }
      throw new Error("workers action must be list, onboard, install, qualify, health, ingest, or eligible");
    } catch (error) {
      stderr.write(`factory workers: ${error.message}\n`);
      return 2;
    }
  }

  if (subcommand === "cohort") {
    const action = String(args._[2] ?? "show").toLowerCase();
    if (action === "show") {
      const cohortId = args._[3];
      if (!cohortId || args._.length !== 4) {
        stderr.write("factory: cohort show requires exactly one cohort id\n");
        return 2;
      }
      try {
        const manifest = loadLifecycleCohort(path.join(root, "cohorts", cohortId));
        stdout.write(args.json ? `${JSON.stringify(manifest, null, 2)}\n` : `${formatLifecycleCohort(manifest)}\n`);
        return 0;
      } catch (error) {
        stderr.write(`factory cohort show failed: ${error.message}\n`);
        return 1;
      }
    }
    if (action !== "run") {
      stderr.write("factory: cohort action must be run or show\n");
      return 2;
    }
    if (!args.yes) {
      stderr.write("factory: cohort run launches three model arms; repeat with --yes\n");
      return 2;
    }
    const fixture = args._[3];
    if (!fixture || args._.length !== 4) {
      stderr.write("factory: cohort run requires exactly one fixture directory\n");
      return 2;
    }
    const diagnosisTurns = positiveIntegerOption(args["diagnosis-turns"], 8, "--diagnosis-turns");
    const mutationTurns = positiveIntegerOption(args["mutation-turns"], 30, "--mutation-turns");
    const reworkCycles = nonNegativeIntegerOption(args["rework-cycles"], 1, "--rework-cycles");
    const timeout = positiveIntegerOption(args.timeout, 900_000, "--timeout");
    const verificationTimeout = positiveIntegerOption(args["verify-timeout"], 120_000, "--verify-timeout");
    const optionError = diagnosisTurns.error ?? mutationTurns.error ?? reworkCycles.error ?? timeout.error ?? verificationTimeout.error;
    if (optionError) {
      stderr.write(`factory: ${optionError}\n`);
      return 2;
    }
    try {
      const result = await runLifecycleCohortFn({
        fixtureDir: path.resolve(cwd, fixture),
        root,
        id: typeof args.id === "string" ? args.id : null,
        model: typeof args.model === "string" ? args.model : "sol",
        effort: typeof args.effort === "string" ? args.effort : "medium",
        order: typeof args.order === "string" ? args.order : undefined,
        diagnosisMaxTurns: diagnosisTurns.value,
        mutationMaxTurns: mutationTurns.value,
        maxReworkCycles: reworkCycles.value,
        timeoutMs: timeout.value,
        verificationTimeoutMs: verificationTimeout.value,
        signal,
      });
      stdout.write(args.json ? `${JSON.stringify(result.manifest, null, 2)}\n` : `${formatLifecycleCohort(result.manifest)}\n\nmanifest ${result.manifestPath}\n`);
      return result.manifest.comparability.valid ? 0 : 1;
    } catch (error) {
      stderr.write(`factory cohort run failed: ${error.message}\n`);
      return 1;
    }
  }

  if (subcommand === "stats") {
    if (args._.length !== 2) {
      stderr.write("factory: stats does not accept a job id\n");
      return 2;
    }
    const jobs = [];
    const errors = [];
    for (const jobId of store.list()) {
      try { jobs.push({ jobId, events: store.load(jobId) }); }
      catch (error) { errors.push({ jobId, error: error.message }); }
    }
    const report = buildFactoryPerformanceReport(jobs);
    if (args.json) stdout.write(`${JSON.stringify({ ...report, root, errors }, null, 2)}\n`);
    else {
      stdout.write(`${formatFactoryPerformance(report)}\n`);
      for (const error of errors) stderr.write(`factory stats: skipped ${error.jobId}: ${error.error}\n`);
    }
    return errors.length ? 1 : 0;
  }

  if (subcommand === "contract-edges" || subcommand === "contract-plan") {
    const planMode = subcommand === "contract-plan";
    if (args._.length !== 3) {
      stderr.write(`factory: ${subcommand} requires exactly one quoted contract\n`);
      return 2;
    }
    if (typeof args.catalog !== "string" || typeof args.expected !== "string") {
      stderr.write(`factory: ${subcommand} requires --catalog FILE and --expected ID[,ID...]\n`);
      return 2;
    }
    const nPredict = positiveIntegerOption(args["n-predict"], 512, "--n-predict");
    if (nPredict.error) {
      stderr.write(`factory: ${nPredict.error}\n`);
      return 2;
    }
    let selectedModel = model;
    let ownedModel = null;
    try {
      if (selectedModel === undefined) {
        ownedModel = new ModelClient(args.codex ? await factoryCodexOptions(args) : {
          endpoint: typeof args.endpoint === "string" ? args.endpoint : undefined,
          ...(typeof args.endpoint === "string" ? { apiUrl: null, apiDialect: "llamacpp" } : {}),
          profile: typeof args.profile === "string" ? args.profile : undefined,
          model: typeof args.model === "string" ? args.model : undefined,
        });
        selectedModel = ownedModel;
      }
      const result = await (planMode ? runContractTestPlanFactoryCellFn : runContractEdgeFactoryCellFn)({
        root,
        jobId: typeof args["job-id"] === "string" ? args["job-id"] : null,
        contract: args._[2],
        catalog: readJsonFile(path.resolve(cwd, args.catalog), "contract edge catalog"),
        expectedEdges: commaList(args.expected),
        model: selectedModel,
        nPredict: nPredict.value,
        signal,
      });
      const response = {
        schema: 1,
        kind: planMode ? "bantam.factory-contract-test-plan-command-result" : "bantam.factory-contract-edge-command-result",
        jobId: result.jobId,
        status: result.status,
        stationRef: result.stationRef,
        routeRef: result.routeRef,
        selection: result.selection,
        ...(planMode ? { testPlan: result.testPlan, planStationRef: result.planStationRef } : {}),
        expectedDigest: result.expectedDigest,
        travelerEvents: result.line.events.length,
      };
      stdout.write(args.json
        ? `${JSON.stringify(response, null, 2)}\n`
        : `factory ${planMode ? "contract-plan" : "contract-edge"} article ${response.jobId}\nstatus ${response.status}\nselected ${(response.selection?.edges ?? []).join(", ") || "(none)"}${planMode ? `\nobligations ${response.testPlan?.obligations?.length ?? 0}` : ""}\nworker evidence: bantam factory workers ingest ${response.jobId} --task-family contract-edge-enumeration --yes\n`);
      return response.status === "released" ? 0 : 1;
    } catch (error) {
      stderr.write(`factory ${subcommand} failed: ${error.message}\n`);
      return 1;
    } finally {
      ownedModel?.close?.();
    }
  }

  if (subcommand === "test-scenario") {
    if (args._.length !== 3) {
      stderr.write("factory: test-scenario requires exactly one quoted obligation\n");
      return 2;
    }
    if (typeof args["edge-id"] !== "string" || typeof args.catalog !== "string" || typeof args.expected !== "string" || args.expected.includes(",")) {
      stderr.write("factory: test-scenario requires --edge-id ID, --catalog FILE, and one --expected ID\n");
      return 2;
    }
    const nPredict = positiveIntegerOption(args["n-predict"], 256, "--n-predict");
    if (nPredict.error) { stderr.write(`factory: ${nPredict.error}\n`); return 2; }
    let selectedModel = model;
    let ownedModel = null;
    try {
      if (selectedModel === undefined) {
        ownedModel = new ModelClient(args.codex ? await factoryCodexOptions(args) : {
          endpoint: typeof args.endpoint === "string" ? args.endpoint : undefined,
          ...(typeof args.endpoint === "string" ? { apiUrl: null, apiDialect: "llamacpp" } : {}),
          profile: typeof args.profile === "string" ? args.profile : undefined,
          model: typeof args.model === "string" ? args.model : undefined,
        });
        selectedModel = ownedModel;
      }
      const result = await runTestScenarioFactoryCellFn({
        root,
        jobId: typeof args["job-id"] === "string" ? args["job-id"] : null,
        edgeId: args["edge-id"],
        obligation: args._[2],
        scenarios: readJsonFile(path.resolve(cwd, args.catalog), "test scenario catalog"),
        expectedScenario: args.expected,
        model: selectedModel,
        nPredict: nPredict.value,
        signal,
      });
      const response = { schema: 1, kind: "bantam.factory-test-scenario-command-result", jobId: result.jobId, status: result.status, stationRef: result.stationRef, routeRef: result.routeRef, edgeId: result.edgeId, selection: result.selection, expectedDigest: result.expectedDigest, travelerEvents: result.line.events.length };
      stdout.write(args.json ? `${JSON.stringify(response, null, 2)}\n` : `factory test-scenario article ${response.jobId}\nstatus ${response.status}\nscenario ${response.selection?.scenarioId ?? "(none)"}\nworker evidence: bantam factory workers ingest ${response.jobId} --task-family test-scenario-selection --yes\n`);
      return response.status === "released" ? 0 : 1;
    } catch (error) {
      stderr.write(`factory test-scenario failed: ${error.message}\n`);
      return 1;
    } finally {
      ownedModel?.close?.();
    }
  }

  if (subcommand === "build") {
    if (args._.length !== 3) {
      stderr.write("factory: build requires exactly one quoted task\n");
      return 2;
    }
    if (typeof args.verify !== "string" || !args.verify.trim()) {
      stderr.write("factory: build requires --verify COMMAND\n");
      return 2;
    }
    const requestedThink = args.think === undefined ? 'auto'
      : typeof args.think === 'string' ? args.think.toLowerCase() : null;
    if (!THINK_MODES.has(requestedThink)) {
      stderr.write('factory: --think requires auto, always, or off\n');
      return 2;
    }
    const thinkMode = normalizeThinkMode(requestedThink);
    const maxTurns = positiveIntegerOption(args["max-turns"], 30, "--max-turns");
    const verificationTimeoutMs = positiveIntegerOption(args["verify-timeout"], 120_000, "--verify-timeout");
    const diagnosisTurns = positiveIntegerOption(args["diagnosis-turns"], 12, "--diagnosis-turns");
    const mutationTurns = positiveIntegerOption(args["mutation-turns"], maxTurns.value, "--mutation-turns");
    const reworkCycles = nonNegativeIntegerOption(args["rework-cycles"], 1, "--rework-cycles");
    if (maxTurns.error || verificationTimeoutMs.error || diagnosisTurns.error || mutationTurns.error || reworkCycles.error) {
      stderr.write(`factory: ${maxTurns.error ?? verificationTimeoutMs.error ?? diagnosisTurns.error ?? mutationTurns.error ?? reworkCycles.error}\n`);
      return 2;
    }
    try {
      const selectedCell = typeof args.cell === "string" ? args.cell.toLowerCase() : "general";
      if (!new Set(["general", "keyed-lifecycle"]).has(selectedCell)) {
        stderr.write("factory: --cell must be general or keyed-lifecycle\n");
        return 2;
      }
      if (selectedCell !== "general" && generalBuildFlag) {
        stderr.write(`factory: --${generalBuildFlag} requires the general coding cell\n`);
        return 2;
      }
      if (selectedCell !== "general" && (args["handoff-file"] !== undefined || args["handoff-probe"] !== undefined)) {
        stderr.write("--handoff-file requires the general coding cell\n");
        return 2;
      }
      if (selectedCell !== 'general' && args.think !== undefined) {
        stderr.write('factory: --think is supported by the general coding cell\n');
        return 2;
      }
      if (selectedCell === "keyed-lifecycle" && (typeof args["public-verify"] !== "string" || !args["public-verify"].trim())) {
        stderr.write("factory: keyed-lifecycle cell requires --public-verify COMMAND\n");
        return 2;
      }
      if (selectedCell === "general" && args.editable !== undefined && (typeof args.editable !== "string" ||
          args.editable.split(",").some(value => !value.trim()))) {
        stderr.write("factory: --editable requires comma-separated workspace paths\n");
        return 2;
      }
      let selectedModel = model;
      let ownedModel = null;
      const explicitWorker = args.codex || args.endpoint || args.profile || args.model
        || env.BANTAM_ENDPOINT || env.BANTAM_PROFILE || env.BANTAM_MODEL || env.BANTAM_API_URL;
      if (selectedModel === undefined && !explicitWorker) {
        const preference = loadModelPreference(cwd);
        if (preference?.kind === "local") {
          const entry = readModelRegistry().find(worker => worker.name === preference.name);
          if (entry?.endpoint) args = { ...args, endpoint: entry.endpoint, profile: entry.profile };
        }
      }
      if (agentMode && selectedModel === undefined) {
        const worker = await localSwarmWorker(args.endpoint, signal);
        if (!MODEL_PROFILES.qwen4.match(worker.model)) throw Error("--agent-mode requires a local Qwen4 worker");
        const nPredict = positiveIntegerOption(args["n-predict"], Math.min(2048, Math.floor(worker.contextTokens / 4)), "--n-predict");
        if (nPredict.error || !Number.isSafeInteger(worker.contextTokens) ||
            nPredict.value < 1 || nPredict.value + 256 >= worker.contextTokens)
          throw Error(nPredict.error ?? "--n-predict must leave room for input within a worker slot");
        selectedModel = ownedModel = new ModelClient({
          endpoint: args.endpoint, apiUrl: null, profile: "qwen4-native", model: worker.model,
          contextWindow: worker.contextTokens, nPredict: nPredict.value, cachePrompt: true, contextPreflightTimeoutMs: 30_000,
        });
      }
      if (selectedModel === undefined && (args.codex || typeof args.endpoint === "string" || typeof args.profile === "string" || typeof args.model === "string")) {
        ownedModel = new ModelClient(args.codex ? await factoryCodexOptions(args) : {
          endpoint: typeof args.endpoint === "string" ? args.endpoint : undefined,
          ...(typeof args.endpoint === "string" ? { apiUrl: null, apiDialect: "llamacpp" } : {}),
          modelId: typeof args.endpoint === "string" && !args.profile && !process.env.BANTAM_PROFILE
            ? await fetchModelId(args.endpoint, 2500) : undefined,
          profile: typeof args.profile === "string" ? args.profile : undefined,
          model: typeof args.model === "string" ? args.model : undefined,
        });
        selectedModel = ownedModel;
      }
      const common = {
        workspace: path.resolve(cwd, typeof args.workspace === "string" ? args.workspace : "."),
        task: args._[2],
        verificationScript: args.verify,
        root,
        jobId: typeof args["job-id"] === "string" ? args["job-id"] : null,
        model: selectedModel,
        editablePaths: typeof args.editable === "string"
          ? args.editable.split(",").map(value => value.trim()).filter(Boolean) : undefined,
        verificationTimeoutMs: verificationTimeoutMs.value,
        ...(runAgentFn === undefined ? {} : { runAgentFn }),
        verifier,
      };
      let built;
      try {
        built = selectedCell === "keyed-lifecycle"
          ? await runLifecycleFactoryCell({
            ...common,
            focusedVerificationScript: typeof args["focused-verify"] === "string" ? args["focused-verify"] : null,
            publicVerificationScript: args["public-verify"],
            diagnosisMaxTurns: diagnosisTurns.value,
            mutationMaxTurns: mutationTurns.value,
            maxReworkCycles: reworkCycles.value,
            workforce: new WorkforceRegistry(root),
          })
          : await runFactoryCodingCell({
            ...common,
            agentMode, measure: args.measure, signal,
            preserveTests: args["preserve-tests"] === true,
            allowErrorChannelChange: args["allow-error-channel-change"] === true,
            handoffFile: args["handoff-file"] ?? null,
            handoffProbe: args["handoff-probe"] ?? null,
            thinkMode,
            focusedVerificationScript: typeof args["focused-verify"] === "string" ? args["focused-verify"] : null,
            maxTurns: maxTurns.value,
          });
      } finally {
        ownedModel?.close?.();
      }
      const response = {
        schema: 1,
        kind: "bantam.factory-build-result",
        jobId: built.manifest.id,
        status: built.manifest.status,
        cell: built.manifest.cell ?? "general",
        baseline: built.manifest.baseline.tree,
        candidate: built.manifest.candidate.tree,
        manifest: built.manifestPath,
        travelerEvents: built.line.events.length,
      };
      if (args.json) stdout.write(`${JSON.stringify(response, null, 2)}\n`);
      else {
        stdout.write(`factory job: ${response.jobId}\nstatus: ${response.status}\nbaseline: ${response.baseline}\ncandidate: ${response.candidate}\nmanifest: ${response.manifest}\n`);
        if (response.status === "released") stdout.write(`apply: bantam factory apply ${response.jobId} --yes\n`);
      }
      return response.status === "released" ? 0 : 1;
    } catch (error) {
      stderr.write(`factory build failed: ${error.message}\n`);
      return 1;
    }
  }

  if (subcommand === "apply") {
    if (!args.yes) {
      stderr.write("factory: apply changes the source workspace; repeat with --yes\n");
      return 2;
    }
    const jobId = args._[2];
    if (!jobId || args._.length !== 3) {
      stderr.write("factory: apply requires exactly one job id\n");
      return 2;
    }
    const verificationTimeoutMs = args["verify-timeout"] === undefined
      ? null
      : positiveIntegerOption(args["verify-timeout"], null, "--verify-timeout");
    if (verificationTimeoutMs?.error) {
      stderr.write(`factory: ${verificationTimeoutMs.error}\n`);
      return 2;
    }
    try {
      const applied = await applyFactoryCodingCell({
        manifestPath: path.join(root, "jobs", jobId, "manifest.json"),
        workspace: typeof args.workspace === "string" ? path.resolve(cwd, args.workspace) : null,
        verificationTimeoutMs: verificationTimeoutMs?.value ?? null,
        verifier,
      });
      const response = { schema: 1, kind: "bantam.factory-apply-result", jobId, status: "applied", workspace: applied.workspace, transaction: applied.transaction.id };
      stdout.write(args.json ? `${JSON.stringify(response, null, 2)}\n` : `factory job ${jobId}: APPLIED\nworkspace: ${applied.workspace}\ntransaction: ${applied.transaction.id}\n`);
      return 0;
    } catch (error) {
      stderr.write(`factory apply failed: ${error.message}\n`);
      return 1;
    }
  }

  if (subcommand === "watch") {
    const jobId = args._[2];
    if (!jobId || args._.length !== 3) {
      stderr.write("factory: watch requires exactly one job id\n");
      return 2;
    }
    const interval = positiveIntegerOption(args.interval, 1_000, "--interval");
    const idleAfter = positiveIntegerOption(args["idle-after"], 30_000, "--idle-after");
    if (interval.error || idleAfter.error) {
      stderr.write(`factory: ${interval.error ?? idleAfter.error}\n`);
      return 2;
    }
    let prior = null, awaitingRoute = watchSwarm;
    try {
      while (!signal?.aborted) {
        const planning = awaitingRoute && readSwarmPlanning(root, jobId);
        if (planning) {
          if (screen) {
            if (!args.once && !screen.active) screen.start();
            screen.update(planning);
            if (args.once) stdout.write(screen.frame() + "\n");
          } else if (prior !== planning.phase) {
            const status = planning.phase.toLowerCase().replaceAll(" ", "-");
            const live = { schema: 1, kind: "bantam.factory-liveness", jobId, condition: "active",
              terminal: false, status, sequence: 0, lastEventType: null, lastActivityAt: null,
              idleMs: null, idleAfterMs: idleAfter.value, activeStations: [], firstAbnormal: null };
            stdout.write(args.json ? JSON.stringify(live) + "\n" : jobId + "  " + planning.phase + "\n");
            prior = planning.phase;
          }
          if (args.once) return 0;
          await wait(interval.value, signal);
          continue;
        }
        const events = store.load(jobId);
        const live = projectFactoryLiveness(events, { idleAfterMs: idleAfter.value });
        const signature = `${live.sequence}:${live.condition}:${live.idleMs >= live.idleAfterMs}`;
        if (screen) {
          screen.idleAfterMs = idleAfter.value;
          if (awaitingRoute || !screen.info.model) Object.assign(screen.info, swarmLayout(root, jobId));
          if (args.once || live.terminal) {
            screen.stop();
            stdout.write(screen.frame(events) + "\n");
          } else {
            if (!screen.active) screen.start();
            screen.update({ readEvents: () => events });
          }
        } else if (signature !== prior) {
          stdout.write(args.json ? `${JSON.stringify(live)}\n` : `${formatFactoryLiveness(live)}\n`);
          prior = signature;
        }
        awaitingRoute = false;
        if (args.once || live.terminal) return live.condition === "released" ? 0 : (live.terminal ? 1 : 0);
        await wait(interval.value, signal);
      }
      return screen?.detached ? 0 : 130;
    } catch (error) {
      screen?.stop();
      stderr.write(`factory: cannot watch ${jobId}: ${error.message}\n`);
      return 1;
    } finally { screen?.stop(); }
  }

  if (subcommand === "list") {
    if (args._.length !== 2) {
      stderr.write("factory: list does not accept a job id\n");
      return 2;
    }
    const rows = store.list().map((jobId) => {
      try {
        const events = store.load(jobId);
        const supervisor = projectFactorySupervisor(events);
        return { jobId, status: supervisor.status, events: events.length, chassis: supervisor.chassis.active };
      } catch (error) {
        return { jobId, status: "corrupt", events: null, chassis: null, error: error.message };
      }
    });
    if (args.json) stdout.write(`${JSON.stringify({ schema: 1, kind: "bantam.factory-list", root, jobs: rows }, null, 2)}\n`);
    else {
      stdout.write(`BANTAM FACTORY JOBS\nroot  ${root}\n`);
      if (!rows.length) stdout.write("(no travelers)\n");
      for (const row of rows) stdout.write(`${row.jobId}  ${row.status}  ${row.events ?? "—"} events  ${row.chassis ?? row.error}\n`);
    }
    return rows.some((row) => row.status === "corrupt") ? 1 : 0;
  }

  if (subcommand === "dispatch") {
    if (args._.length !== 2) {
      stderr.write("factory: dispatch does not accept a job id\n");
      return 2;
    }
    const board = projectFactoryDispatchBoard({ root });
    stdout.write(args.json ? `${JSON.stringify(board, null, 2)}\n` : `${formatFactoryDispatchBoard(board)}\n`);
    return board.summary.unstaffedReady > 0 || board.workforceError ? 1 : 0;
  }

  if (subcommand === "schedule") {
    if (args._.length !== 2) {
      stderr.write("factory: schedule does not accept a job id\n");
      return 2;
    }
    const schedule = projectFactoryShadowSchedule({ root });
    stdout.write(args.json ? `${JSON.stringify(schedule, null, 2)}\n` : `${formatFactoryShadowSchedule(schedule)}\n`);
    return schedule.summary.deferred > 0 ? 1 : 0;
  }

  if (subcommand === "floor") {
    const jobId = args._[2];
    if (!jobId || args._.length !== 3) {
      stderr.write("factory: floor requires exactly one job id\n");
      return 2;
    }
    const port = nonNegativeIntegerOption(args.port, 4_317, "--port");
    const interval = positiveIntegerOption(args.interval, 1_000, "--interval");
    const rangeError = port.value > 65_535
      ? "--port must be from 0 to 65535"
      : (interval.value < 100 || interval.value > 60_000 ? "--interval must be from 100 to 60000ms" : null);
    if (port.error || interval.error || rangeError) {
      stderr.write(`factory: ${port.error ?? interval.error ?? rangeError}\n`);
      return 2;
    }
    try {
      const floor = await startFloorServerFn({ root, jobId, port: port.value, pollIntervalMs: interval.value, signal });
      const ready = { schema: 1, kind: "bantam.factory-floor-server", jobId, url: floor.url, root };
      stdout.write(args.json ? `${JSON.stringify(ready)}\n` : `BANTAMFACTORY chicken floor\n${floor.url}\njob ${jobId}\nCtrl-C stops the local viewer.\n`);
      await floor.closed;
      return signal?.aborted ? 130 : 0;
    } catch (error) {
      stderr.write(`factory: cannot start floor for ${jobId}: ${error.message}\n`);
      return 1;
    }
  }

  if (subcommand === "yard") {
    if (args._.length !== 2) {
      stderr.write("factory: yard does not accept a job id\n");
      return 2;
    }
    const port = nonNegativeIntegerOption(args.port, 4_318, "--port");
    const interval = positiveIntegerOption(args.interval, 1_000, "--interval");
    const idleAfter = positiveIntegerOption(args["idle-after"], 30_000, "--idle-after");
    const rangeError = port.value > 65_535
      ? "--port must be from 0 to 65535"
      : (interval.value < 100 || interval.value > 60_000
          ? "--interval must be from 100 to 60000ms"
          : (idleAfter.value > 86_400_000 ? "--idle-after must be at most 86400000ms" : null));
    if (port.error || interval.error || idleAfter.error || rangeError) {
      stderr.write(`factory: ${port.error ?? interval.error ?? idleAfter.error ?? rangeError}\n`);
      return 2;
    }
    try {
      const yard = await startYardServerFn({ root, port: port.value, pollIntervalMs: interval.value, idleAfterMs: idleAfter.value, signal });
      const ready = { schema: 1, kind: "bantam.factory-yard-server", url: yard.url, root };
      stdout.write(args.json ? `${JSON.stringify(ready)}\n` : `BANTAMFACTORY control tower\n${yard.url}\nCtrl-C closes the local factory yard.\n`);
      await yard.closed;
      return signal?.aborted ? 130 : 0;
    } catch (error) {
      stderr.write(`factory: cannot start yard: ${error.message}\n`);
      return 1;
    }
  }

  if (!new Set(["show", "audit", "report"]).has(subcommand)) {
    stderr.write(`factory: unknown command ${subcommand}\n${factoryUsage()}\n`);
    return 2;
  }
  const jobId = args._[2];
  if (!jobId || args._.length !== 3) {
    stderr.write(`factory: ${subcommand} requires exactly one job id\n`);
    return 2;
  }
  let events;
  try { events = store.load(jobId); }
  catch (error) {
    stderr.write(`factory: cannot load ${jobId}: ${error.message}\n`);
    return 1;
  }
  const at = args.at === undefined ? events.length : Number(args.at);
  if (!Number.isInteger(at) || at < 1 || at > events.length) {
    stderr.write(`factory: --at must be an event sequence from 1 to ${events.length}\n`);
    return 2;
  }
  if (subcommand === "report") {
    if (args.output === true) {
      stderr.write("factory: --output requires a file path\n");
      return 2;
    }
    const destination = path.resolve(cwd, typeof args.output === "string"
      ? args.output
      : path.join(".bantam", "factory-reports", `${jobId}.html`));
    try {
      const evidence = collectFactoryReportEvidence(store, events);
      let workforce = null;
      try { workforce = new WorkforceRegistry(root).project(); } catch { /* a corrupt workforce lane must not hide a valid job report */ }
      writeFactoryReport(destination, events, { sequence: at, evidence, workforce });
    }
    catch (error) {
      stderr.write(`factory: cannot write report: ${error.message}\n`);
      return 1;
    }
    if (args.json) stdout.write(`${JSON.stringify({ schema: 1, kind: "bantam.factory-report", jobId, sequence: at, output: destination }, null, 2)}\n`);
    else stdout.write(`factory report: ${destination}\n`);
    return 0;
  }
  if (subcommand === "audit") {
    try {
      const audit = auditFactoryTraveler(events);
      stdout.write(args.json ? `${JSON.stringify(audit, null, 2)}\n` : `factory traveler ${jobId}: OK (${audit.eventCount} events, terminal=${audit.terminal})\n`);
      return 0;
    } catch (error) {
      stderr.write(`factory traveler ${jobId}: INVALID: ${error.message}\n`);
      return 1;
    }
  }
  const timelineLimit = args.timeline === undefined ? 12 : Number(args.timeline);
  if (!Number.isInteger(timelineLimit) || timelineLimit < 1) {
    stderr.write("factory: --timeline must be a positive integer\n");
    return 2;
  }
  if (args.json) {
    stdout.write(`${JSON.stringify({
      schema: 1,
      kind: "bantam.factory-floor",
      root,
      audit: auditFactoryTraveler(events),
      frame: factoryFrameAt(events, at),
      supervisor: projectFactorySupervisor(events, at),
    }, null, 2)}\n`);
  } else {
    stdout.write(`${formatFactoryFloor(events, { sequence: at, timelineLimit })}\n`);
  }
  return 0;
}

export function resolveFactoryHome({ cwd = process.cwd(), env = process.env, explicit } = {}) {
  const configured = typeof explicit === "string" && explicit
    ? explicit
    : (env.BANTAM_FACTORY_HOME || path.join(cwd, ".bantam", "factory"));
  return path.resolve(cwd, configured);
}

function formatSwarmStatus(info) {
  const model = String(info.model ?? "No active model").replace(/[\x00-\x1f\x7f-\x9f]/g, "");
  const lines = [model + "  ·  " + info.state + "  ·  " + info.endpoint];
  if (info.slots) {
    const context = info.minTokens == null ? "unknown" : info.minTokens === info.maxTokens
      ? String(info.minTokens) : info.minTokens + "–" + info.maxTokens;
    lines.push(info.slots + " slots  ·  " + (info.busy ?? "?") + " busy  ·  " + context + " tokens per slot");
    if (!info.nativeTools) lines.push("swarm start requires a local Qwen4 worker with native tools.");
  }
  return lines.join("\n");
}

function swarmUsage(action) {
  if (action === "demo") return "bantamfactory swarm demo [--slots N] [--endpoint URL] [--job-id ID] [--factory-home DIR] [--tui | --no-tui] [--json]";
  const command = ["watch", "workflow", "floor"].includes(action) ? action : "swarm " + action;
  const usage = factoryUsage().split("\n").find(line => line.startsWith("bantam factory " + command + " "));
  if (usage) return usage.replace("bantam factory " + command, "bantamfactory swarm " + action)
    + (action === "watch" ? " [--tui | --no-tui]" : "");
  return `Bantam Factory  ·  Swarm mode

  bantamfactory swarm                         Chat with one lead and local workers
  bantamfactory swarm demo                    Build and test the eight-file example
  bantamfactory swarm status                  Show local model, slots and context
  bantamfactory swarm start "<brief>"         Plan, build and check a project
  bantamfactory swarm start --brief-file FILE [--checks-dir DIR] [--independent]
  bantamfactory swarm plan "<brief>"          Inspect a proposed module plan
  bantamfactory swarm run PLAN.json           Run an existing plan [--agent-loop]
  bantamfactory swarm pair PLAN.json          Compare a team with a solo build
  bantamfactory swarm reconcile PLAN BASE PEER --output DIR
  bantamfactory swarm studio "<goal>"         Delegate a web project
  bantamfactory swarm watch JOB [--once]     See live owner progress
  bantamfactory swarm workflow JOB           Inspect measured work and timings
  bantamfactory swarm floor JOB              Open the local Factory floor

Interactive terminals show the live board for start, run and watch.
Use --no-tui for text. Pipes and --json always keep their plain output.
Start uses a running local Qwen4 worker and Docker. Generated checks alone give
a preview. Supply --checks-dir DIR or --acceptance-test FILE for release.
--endpoint URL defaults to http://127.0.0.1:8080. --slots N caps concurrency.
For optional shared reading in file chat and structured runs, see
BANTAM_SWARM_SHARE_DIR in docs/FACTORY-SWARMS.md.
Use --job-id ID to name a run. Use --factory-home DIR to share its records.
Run bantamfactory swarm COMMAND --help for that command's options.`;
}

export function factoryUsage() {
  return `bantam factory engineer <job-id> [--json]
bantam factory workflow <job-id> [--factory-home DIR] [--json]
bantam factory claims [--verify] [--require C0..C6] [--ladder FILE] [--json]
bantam factory build "<task>" --verify "<command>" [--cell general|keyed-lifecycle] [--think auto|always|off (general cell; default auto)] [--focused-verify "<command>"] [--editable PATH[,PATH...]] [--preserve-tests] [--allow-error-channel-change] [--handoff-file PATH [--handoff-probe CHECK.mjs]] [--public-verify "<command>"] [--codex --model sol|terra|luna|astra|MODEL_ID --effort LEVEL] [--workspace DIR] [--max-turns N] [--job-id ID] [--factory-home DIR] [--json]
bantam factory settings modeling-worker [off|sculta|sculta-blender]
bantam factory settings nedo [--root DIR --python EXECUTABLE | off]
bantam factory settings image-worker [local|codex|off] [--cui-root CUI_DIR] [--comfy-config FILE]
bantam factory swarm status [--endpoint URL] [--json]
bantam factory swarm studio "<goal>" [--workspace PUBLIC_SITE] [--history-mode rolling|editable] [--modeling-worker off|sculta|sculta-blender] [--image-worker local|codex|off] [--cui-root CUI_DIR] [--comfy-config FILE] [--endpoint URL] [--max-turns N]
bantam factory swarm start "<brief>" | --brief-file FILE [--tui | --no-tui] [--shared-example TEXT] [--checks-dir DIR [--independent]] [--acceptance-test FILE] [--endpoint URL] [--think auto|always|off] [--full-brief] [--reuse-check] [--interleave-checks] [--dispatch-policy FILE] [--follow-ups FILE [--batch-public-checks] [--compact-history]] [--slots N] [--dispatchers N] [--in-flight N] [--n-predict N] [--max-turns N] [--factory-home DIR] [--job-id ID] [--json]
bantam factory swarm plan "<task>" [--scope-brief] [--shared-example TEXT] [--review-file FILE] [--reference-module FILE | --checks-dir DIR] [--endpoint URL --think auto|always|off | --codex --model astra --effort high]
bantam factory swarm reconcile <plan.json> <base-dir> <peer-dir> --output <new-dir> [--acceptance-test FILE] [--json]
bantam factory swarm pair <plan.json> [--slots TOTAL] [--acceptance-test FILE] [--n-predict N] [--endpoint URL] [--job-id ID] [--factory-home DIR] [--json]
bantam factory swarm run <plan.json> [--tui | --no-tui] [--slots N] [--measure] [--agent-loop [--max-turns N] [--in-flight N] [--dispatchers 1..8] [--reuse-check] [--interleave-checks] [--dispatch-policy FILE] [--follow-ups FILE [--batch-public-checks] [--compact-history]] [--agent-mode shared|focused|adaptive]] [--endpoint URL] [--n-predict N] [--review-owner ID --review-file FILE [--review-edits]] [--reuse-from JOB] [--job-id ID] [--factory-home DIR] [--json]
  General build also accepts --measure or --agent-mode shared|focused|adaptive --endpoint URL [--n-predict N] with a local Qwen4 worker.
bantam factory cohort run <fixture-dir> --yes [--id ID] [--model sol|luna] [--effort LEVEL] [--order native,bantam,factory] [--factory-home DIR] [--json]
bantam factory cohort show <cohort-id> [--factory-home DIR] [--json]
bantam factory workers list [--factory-home DIR] [--json]
bantam factory workers onboard --endpoint URL [--profile qwen] [--slots N] [--ttl MS] --yes [--factory-home DIR] [--json]
bantam factory workers install <profile.json> --yes [--factory-home DIR] [--json]
bantam factory workers qualify <worker-ref> --station-ref REF --task-family ID [--status candidate|qualified|suspended|removed] --yes
bantam factory workers health <worker-ref> --condition available|degraded|unavailable --code CODE [--ttl MS] [--slots N] --yes
bantam factory workers ingest <factory-job-id> --task-family ID [--source-home DIR] --yes [--json]
bantam factory workers certify-contract-edge <worker-ref> --yes [--factory-home DIR] [--json]
bantam factory workers certify-test-scenario <worker-ref> --yes [--factory-home DIR] [--json]
bantam factory workers eligible --station-ref REF --task-family ID [--capabilities a,b] [--max-p95 MS] [--max-cost USD] [--json]
bantam factory blueprint show <blueprint.json> [--job-id ID] [--factory-home DIR] [--json]
bantam factory blueprint report <blueprint.json> --output FILE [--job-id ID] [--factory-home DIR] [--json]
bantam factory apply <job-id> --yes [--workspace DIR] [--factory-home DIR] [--json]
bantam factory list [--factory-home DIR] [--json]
bantam factory dispatch [--factory-home DIR] [--json]
bantam factory schedule [--factory-home DIR] [--json]
bantam factory stats [--factory-home DIR] [--json]
bantam factory contract-edges "<contract>" --catalog FILE --expected ID[,ID...] [--endpoint URL] [--profile NAME] [--model ID] [--n-predict N] [--job-id ID] [--factory-home DIR] [--json]
bantam factory contract-plan "<contract>" --catalog FILE --expected ID[,ID...] [--endpoint URL] [--profile NAME] [--model ID] [--n-predict N] [--job-id ID] [--factory-home DIR] [--json]
bantam factory test-scenario "<obligation>" --edge-id ID --catalog FILE --expected ID [--endpoint URL] [--profile NAME] [--model ID] [--n-predict N] [--job-id ID] [--factory-home DIR] [--json]
bantam factory watch <job-id> [--interval MS] [--idle-after MS] [--once] [--factory-home DIR] [--json]
bantam factory show <job-id> [--at EVENT] [--timeline N] [--factory-home DIR] [--json]
bantam factory audit <job-id> [--factory-home DIR] [--json]
bantam factory report <job-id> [--at EVENT] [--output FILE] [--factory-home DIR] [--json]
bantam factory floor <job-id> [--port PORT] [--interval MS] [--factory-home DIR] [--json]
bantam factory yard [--port PORT] [--interval MS] [--idle-after MS] [--factory-home DIR] [--json]

Build in an isolated factory cell, explicitly promote a released candidate, or inspect its durable traveler.`;
}

function positiveIntegerOption(value, fallback, label) {
  if (value === undefined) return { value: fallback };
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) return { error: `${label} must be a positive integer` };
  return { value: number };
}

function nonNegativeIntegerOption(value, fallback, label) {
  if (value === undefined) return { value: fallback };
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) return { error: `${label} must be a non-negative integer` };
  return { value: number };
}

function optionalNonNegative(value, label) {
  if (value === undefined) return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new Error(`${label} must be non-negative`);
  return number;
}

function commaList(value) {
  if (value === undefined) return [];
  if (typeof value !== "string") throw new Error("--capabilities requires a comma-separated list");
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function readJsonFile(file, label) {
  let value;
  try { value = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) { throw new Error(`${label} JSON could not be read: ${error.message}`); }
  return value;
}

function wait(milliseconds, signal) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    if (signal?.aborted) done();
    else signal?.addEventListener("abort", done, { once: true });
  });
}

async function factoryCodexOptions(args) {
  const key = typeof args.model === "string" ? args.model.trim().toLowerCase() : "sol";
  const codexEffort = normalizeEffort(args.effort);
  if (/^gpt-[a-z0-9.-]+$/.test(key)) return { codex: true, model: key, codexEffort };

  const family = key.replace(/^codex-/, "");
  if (!["sol", "luna", "terra", "astra"].includes(family)) {
    throw new Error(`factory: invalid Codex model ${args.model}`);
  }
  return { codex: true, model: await ModelClient.resolveLiveCodexModel(family), codexEffort };
}

function normalizeEffort(value) {
  const effort = typeof value === "string" ? value.trim().toLowerCase() : "medium";
  if (!["low", "medium", "high", "xhigh", "max", "ultra"].includes(effort)) {
    throw new Error(`factory: invalid Codex effort ${value}`);
  }
  return effort;
}
