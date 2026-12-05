import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { designBehaviorCheck, executeBehaviorCheck, formatBehaviorCheck } from "../src/behavior-check.js";
import { limitedVerificationCheck } from "../src/progress-awareness.js";
import { runAgent } from "../src/agent.js";

test("the same requirement-based check path measures a JavaScript API and a data export", async t => {
  for (const c of [
    { p: "quote.cjs", requirement: "Double the input amount.", smoke: "node --check quote.cjs",
      language: "javascript", program: "console.log(JSON.stringify({checks:[{name:'quoted amount',expected:22,observed:require('./quote.cjs')(11)}]}))",
      bad: "module.exports = x => x", good: "module.exports = x => x * 2" },
    { p: "report.json", requirement: "Report the largest value from sample.tsv.", smoke: "test -s report.json",
      language: "python", program: "import json; print(json.dumps({'checks':[{'name':'maximum','expected':max(map(int,open('sample.tsv'))),'observed':json.load(open('report.json'))}]}))",
      bad: "5", good: "19" },
  ]) {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-behavior-"));
    t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
    fs.writeFileSync(path.join(workspace, "sample.tsv"), "5\n19\n");
    const task = c.requirement + " Save the deliverable in " + c.p + ".";
    assert.ok(limitedVerificationCheck(c.smoke, task, [c.p]));
    const supplier = { async complete(prompt) {
      assert.ok(prompt.includes(c.requirement));
      assert.ok(!prompt.includes(c.bad));
      return { content: JSON.stringify({ reference: 0, language: c.language, program: c.program }) };
    } };
    const plan = await designBehaviorCheck({ model: supplier, task, verificationScript: c.smoke });
    assert.equal(plan.status, "proposed");
    for (const [bytes, status] of [[c.bad, "failed"], [c.good, "passed"]]) {
      fs.writeFileSync(path.join(workspace, c.p), bytes);
      const r = await executeBehaviorCheck(plan, workspace, {
        processRunner: async (file, args) => {
          assert.equal(file, "docker");
          assert.ok(args.includes(workspace + ":" + workspace + ":ro"));
          const res = spawnSync("bash", ["-c", args.at(-1)], { cwd: workspace, encoding: "utf8" });
          return { code: res.status, stdout: res.stdout, stderr: res.stderr };
        },
      });
      assert.equal(r.status, status);
      assert.ok(formatBehaviorCheck(plan, r).includes(c.program));
    }
  }
});

test("unquoted requirements, skipped executions, timeouts and failed infrastructure do not certify behavior", async () => {
  const absent = await designBehaviorCheck({ model: { async complete() {
    return { content: JSON.stringify({ reference: 2000, command: "exit 0" }) };
  } }, task: "Return its length.", verificationScript: "test -s out" });
  assert.equal(absent.status, "unavailable");
  for (const reply of [{code:77}, {code:125}, {code:0, timedOut:true}, {code:0, bufferExceeded:true}]) {
    const r = await executeBehaviorCheck({ command: "true" }, process.cwd(), {processRunner: async () => reply});
    assert.equal(r.status, "unverified");
  }
});

test("an executed example reaches worker context and gets rechecked after a production edit", async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-generic-check-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const task = "Export the square function from square.cjs. It returns its input multiplied by itself.";
  const smoke = "node --check square.cjs";
  const done = { a: "done", summary: "Implemented and checked the square function." };
  const actions = [{a:"write_file",p:"square.cjs",content:"module.exports = x => x;\n"}, {a:"shell",c:smoke}, done,
    {a:"replace",p:"square.cjs",old:"x => x;",new:"x => x * x;"}, {a:"shell",c:smoke}, done];
  const seen = [], events = [];
  const model = { assistantPrefill:"", actTemperature:null, async complete(prompt) {
    if (String(prompt).includes("Design one small, discriminating black-box check")) {
      return {content:JSON.stringify({reference:1,
        language:"javascript", program:"console.log(JSON.stringify({checks:[{name:'square',expected:9,observed:require('./square.cjs')(3)}]}))"}), tokens:20};
    }
    seen.push(String(prompt));
    return {content:JSON.stringify(actions.shift() ?? done),tokens:1,stoppedEos:true,timings:{}};
  }};
  const result = await runAgent({ workspace, task, model, verificationScript:smoke, maxTurns:10, shellSandbox:"docker",
    shellProcessRunner:async (_file,args) => {const r=spawnSync("bash",["-c",args.at(-1)],{cwd:workspace,encoding:"utf8"});return {code:r.status,stdout:r.stdout,stderr:r.stderr};},
    contractStateAudit:"off",useGrammar:false,grounding:false,stateAudit:"off",completionAudit:false,regressionGuard:false,
    autoVerifyBlindEdits:0,autoVerifyProbes:0,autoVerifyStaleTurns:0,onEvent:e=>events.push(e) });
  assert.deepEqual(events.filter(e=>e.type==="behavior_check").map(e=>e.status), ["failed","passed"]);
  assert.ok(seen.some(p=>p.includes('{"name":"square","expected":9,"observed":3}')));
  assert.equal(result.turns.at(-1).doneAccepted,true);
});

test("a diagnostic child launched from scratch still imports the candidate module", async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-check-root-"));
  t.after(() => fs.rmSync(workspace, {recursive:true,force:true}));
  fs.writeFileSync(path.join(workspace, "pricing.py"), "def discount(): return 12\n");
  const task = "Call the public discount function in pricing.py.";
  const program = "import os, subprocess, sys, tempfile\nwith tempfile.TemporaryDirectory() as tmp:\n"
    + "    child = subprocess.run([sys.executable, '-c', 'from pricing import discount; print(discount())'], cwd=tmp, capture_output=True, text=True, check=True)\n"
    + "    import json; print(json.dumps({'checks':[{'name':'discount','expected':12,'observed':int(child.stdout)}]}))";
  const model = {async complete() {return {content:JSON.stringify({reference:0,language:"python",program})};}};
  const plan = await designBehaviorCheck({model,task,verificationScript:'python -c "from pricing import discount"'});
  const r = await executeBehaviorCheck(plan, workspace, {processRunner:async (_file,args) => {
    const p=spawnSync("bash",["-c",args.at(-1)],{cwd:workspace,encoding:"utf8"});return {code:p.status,stdout:p.stdout,stderr:p.stderr};
  }});
  assert.equal(r.status,"passed",r.output);
});

test("a crashed helper and an unmeasured success are inconclusive, while unequal observations carry both values", async () => {
  for (const reply of [
    { code: 1, stderr: "NameError: name 'helper' is not defined" },
    { code: 1, stderr: "SyntaxError in submitted source" },
    { code: 0, stdout: "all tests passed" },
  ]) {
    const measure = await executeBehaviorCheck({command:"true"}, process.cwd(), {processRunner:async () => reply});
    assert.equal(measure.status, "unverified");
    assert.equal(measure.needsDiagnostic, true);
  }
  const measure = await executeBehaviorCheck({command:"true"}, process.cwd(), {
    processRunner:async () => ({ code:0, stdout:JSON.stringify({checks:[{name:"second value",expected:3,observed:4}]}) }),
  });
  assert.equal(measure.status, "failed");
  assert.deepEqual(measure.differences, [{name:"second value",expected:3,observed:4}]);
});

test("a fresh review exercises a boundary missed by the first passing example", async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-review-case-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const task = "Export a function from shorten.cjs that truncates finite numbers toward zero.";
  const smoke = "node --check shorten.cjs";
  const done = { a: "done", summary: "Truncation verified." };
  const actions = [
    { a: "write_file", p: "shorten.cjs", content: "module.exports = Math.floor;\n" },
    { a: "shell", c: smoke }, done,
    { a: "replace", p: "shorten.cjs", old: "Math.floor", new: "Math.trunc" },
    { a: "shell", c: smoke }, done,
  ];
  const events = [];
  const model = { assistantPrefill: "", actTemperature: null, async complete(prompt) {
    if (prompt.includes("Design one small, discriminating black-box check")) {
      const reviewing = prompt.includes("Independently challenge the previous measurement");
      if (reviewing) assert.ok(prompt.includes("Math.floor"));
      const input = reviewing ? -2.4 : 2.4;
      const expected = reviewing ? -2 : 2;
      const program = `const observed = require('./shorten.cjs')(${input}); console.log(JSON.stringify({checks:[{name:'truncated value',expected:${expected},observed}]}));`;
      return { content: JSON.stringify({ reference: 0, language: "javascript", program }), tokens: 25 };
    }
    return { content: JSON.stringify(actions.shift() ?? done), tokens: 1, stoppedEos: true, timings: {} };
  } };
  const result = await runAgent({
    workspace, task, model, verificationScript: smoke, maxTurns: 9, shellSandbox: "docker",
    shellProcessRunner: async (_file, args) => {
      const r = spawnSync("bash", ["-c", args.at(-1)], { cwd: workspace, encoding: "utf8" });
      return { code: r.status, stdout: r.stdout, stderr: r.stderr };
    },
    contractStateAudit: "off", useGrammar: false, grounding: false, stateAudit: "off",
    completionAudit: false, regressionGuard: false, autoVerifyBlindEdits: 0,
    autoVerifyProbes: 0, autoVerifyStaleTurns: 0, onEvent: event => events.push(event),
  });
  assert.deepEqual(events.filter(e => e.type === "behavior_check").map(e => e.status), ["passed", "passed"]);
  assert.deepEqual(events.filter(e => e.type === "behavior_check_review").map(e => e.status), ["failed", "passed"]);
  assert.equal(result.turns.at(-1).doneAccepted, true);
});
