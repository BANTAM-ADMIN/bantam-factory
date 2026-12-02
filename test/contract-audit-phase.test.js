import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { contractAuditPhaseState, contractAuditDecisionContext, verificationWorkflowPromptText } from "../src/contract-audit-phase.js";
import { actionGrammar, actionJsonSchema } from "../src/grammar.js";
import { composeExcludeVerbs } from "../src/turn-mask.js";
import { runAgent } from "../src/agent.js";
import { ALL_ACTION_VERBS } from "../src/action-protocol.js";

const PENDING = Object.freeze({ needsFocused: true, needsProject: true, configuredCommand: "npm test" });

test("repeated real compound checks remain unknown until a retained standalone assertion supplies focus", async t => {
  const workspace = fixture(t);
  const compound = suffix => ({ a: "shell", c: `${FOCUS.c}; node -e "console.log('${suffix}')"` });
  const script = "import assert from 'node:assert/strict';\n"
    + "import {collectItems} from './src/items.js';\n"
    + "assert.throws(() => collectItems('', []));\n"
    + "assert.deepEqual(collectItems('ok', [2, 1]), [2, 1]);\n";
  const live = process.env.BANTAM_LIVE_SANDBOX_TEST === "1";
  const { result, prompts, requests } = await run(workspace, [EDIT, VERIFY,
    compound("UNTRUSTED_FIRST_CHECK_PASSED"), compound("UNTRUSTED_SECOND_CHECK_PASSED"),
    { a: "write_file", p: "check-contract.mjs", content: script },
    // Creating a check advances workspace generation, but is not a production
    // change and must not reopen the independent source review.
    VERIFY,
    { a: "shell", c: "node check-contract.mjs\n" }, DONE], {
    maxTurns: 12, promptTrajectory: "extension", shellSandbox: live ? "docker" : "host",
    verificationWorkspaceReadOnly: live,
  });
  for (const index of [2, 3]) {
    const proof = result.turns[index].verificationEvidence;
    assert.ok(proof === null || proof.status === "unverified", "compound outer zero supplies no passing verifier proof");
    assert.equal(result.turns[index].shellExecution.exitCode, 0, "real compound execution, not a blocked attempt");
    assert.ok(result.turns[index].observation.includes(index === 2 ? "UNTRUSTED_FIRST_CHECK_PASSED" : "UNTRUSTED_SECOND_CHECK_PASSED"));
  }
  const current = prompts[4].slice(prompts[4].lastIndexOf("[verification workflow: current decision]"));
  assert.match(current, /new workspace check script/);
  assert.match(current, /separate permitted shell action run only node check-contract.mjs/);
  assert.match(current, /printed pass messages are not proof/);
  assert.ok(!requests[4].jsonSchema.properties.a.enum.includes("done"));
  assert.equal(result.turns[5].contractStateAudit, undefined);
  assert.equal(result.turns.filter(turn => turn.contractStateAudit).length, 1,
    "an assertion-only file must not reopen the unchanged product audit");
  assert.equal(result.turns[6].verificationReceipts.entries.length, 2, result.turns[6].observation);
  assert.equal(result.turns[6].parsedAction.c, "node check-contract.mjs\n", "real trailing LF survives the authored action");
  assert.equal(result.turns[6].verificationReceipts.entries[0].shellExecution.executedCommand.trim(), "node check-contract.mjs");
  assert.equal(result.turns[6].verificationReceipts.entries[1].verificationEvidence.source, "automatic");
  assert.equal(result.turns[6].verificationReceipts.entries[1].verificationEvidence.status, "pass");
  assert.equal(result.turns[6].verificationReceipts.entries[1].verificationEvidence.executedCommand, "npm test");
  assert.equal(result.turns[6].verificationReceipts.entries[1].verificationEvidence.generation,
    result.turns[6].verificationReceipts.entries[0].shellExecution.generation);
  assert.equal(requests.length, 8, "no extra worker calls are needed for controller verification");
  assert.equal(result.reachedDone, true, result.turns.at(-1)?.observation);
  assert.equal(result.turns.at(-1).doneAccepted, true);
  assert.ok(requests[7].jsonSchema.properties.a.enum.includes("done"));
  assert.equal(fs.readFileSync(path.join(workspace, "check-contract.mjs"), "utf8"), script);
  assert.equal(fs.readFileSync(path.join(workspace, "src/items.js"), "utf8"), GOOD);
});

test("separate CLI obligation keeps completion masked after API/project green", () => {
  const phase = contractAuditPhaseState({ needsCli: true, needsFocused: false, needsProject: false });
  assert.equal(phase.active, true);
  assert.deepEqual(phase.excludeVerbs, ["done", "respond"]);
  assert.match(phase.note, /API-only green cannot substitute/);
  assert.deepEqual(contractAuditPhaseState({ needsCli: true }, { callerExcludedActions: ["shell", "write_file", "replace"] }).excludeVerbs, ["done"]);
  assert.equal(contractAuditPhaseState({ needsCli: true }, { interactive: true }).active, false);
  assert.equal(contractAuditPhaseState({ needsCli: true }, { advisoryMode: true }).active, false);
  assert.ok(verificationWorkflowPromptText({ schema: 1, phase: "cli", generation: 2,
    text: "CLI VERIFICATION REQUIRED: recorded process status is wrong." }).includes("recorded process status"));
});

test("maximal recovery fields remain bounded and render instead of silently losing the decision", () => {
  for (const command of ["x".repeat(510), '"'.repeat(510), "node check-api.mjs"]) {
    const pending = { ...PENDING, generation: Number.MAX_SAFE_INTEGER,
      staleFocus: { command, generation: Number.MAX_SAFE_INTEGER - 1,
        removedPaths: ["a".repeat(510), "b".repeat(510), "c".repeat(510)] } };
    const context = contractAuditDecisionContext(pending);
    assert.ok(context.text.length <= 2400);
    assert.ok(verificationWorkflowPromptText(context).includes("CONTRACT AUDIT PHASE:"));
  }
});

test("pending proof masks only impossible autonomous completion verbs", () => {
  const phase = contractAuditPhaseState(PENDING);
  assert.deepEqual(phase.excludeVerbs, ["done", "respond"]);
  const schema = actionJsonSchema({ excludeVerbs: phase.excludeVerbs, features: ["probe"] });
  for (const verb of ["shell", "read_file", "write_file", "replace", "probe"]) assert.ok(schema.properties.a.enum.includes(verb));
  for (const verb of phase.excludeVerbs) assert.ok(!schema.properties.a.enum.includes(verb));
  assert.doesNotMatch(actionGrammar({ excludeVerbs: phase.excludeVerbs }), /done|respond/);
  assert.match(phase.note, /direct assertion.*actual API or CLI/);
  assert.match(phase.note, /Repair source only for a demonstrated defect/);
  assert.match(phase.note, /falsifiable model hypothesis/);
  assert.ok(phase.note.length < 1200);
  assert.deepEqual(PENDING, { needsFocused: true, needsProject: true, configuredCommand: "npm test" });
});

test("fresh phase projection retires immediately, and preserves communication exceptions", () => {
  for (const pending of [null, {}, { needsFocused: false, needsProject: false }])
    assert.deepEqual(contractAuditPhaseState(pending), { active: false, excludeVerbs: [], note: "" });
  for (const options of [{ interactive: true }, { advisoryMode: true }])
    assert.deepEqual(contractAuditPhaseState(PENDING, options), { active: false, excludeVerbs: [], note: "" });
  const readOnly = { callerExcludedActions: ["write_file", "replace", "shell"] };
  assert.deepEqual(contractAuditPhaseState(PENDING, readOnly).excludeVerbs, ["done"]);
  assert.deepEqual(contractAuditPhaseState(PENDING, { ...readOnly, writeBatch: true }).excludeVerbs, ["done", "respond"]);
  assert.deepEqual(contractAuditPhaseState(PENDING, { ...readOnly, writeBatch: true,
    callerExcludedActions: [...readOnly.callerExcludedActions, "write_batch"] }).excludeVerbs, ["done"]);
});

test("grammar-off keeps a current reminder without claiming a sampling constraint", () => {
  const phase = contractAuditPhaseState(PENDING, { useGrammar: false });
  assert.equal(phase.active, true);
  assert.deepEqual(phase.excludeVerbs, []);
  assert.match(phase.note, /completion is not yet available/);
});

test("project-only phase names the exact verifier without requesting another focus", () => {
  const phase = contractAuditPhaseState({ ...PENDING, needsFocused: false });
  assert.match(phase.note, /Focused proof is accepted/);
  assert.match(phase.note, /exactly the configured project verifier "npm test"/);
  assert.match(phase.note, /Do not repeat the focused check/);
  assert.doesNotMatch(phase.note, /Next: execute a direct assertion/);
  for (const configuredCommand of ["x".repeat(4000), "npm test\ninvalid", null]) {
    const bounded = contractAuditPhaseState({ ...PENDING, needsFocused: false, configuredCommand });
    assert.ok(bounded.note.length < 1000);
    assert.match(bounded.note, /the exact configured project verifier/);
  }
});

test("phase composes with existing recovery masks without regranting forbidden tools", () => {
  const prior = composeExcludeVerbs({ forceWrapUp: true, verificationRecoveryTurn: true,
    baseExcludeVerbs: ["replace", "probe"] });
  const combined = [...new Set([...prior, ...contractAuditPhaseState(PENDING).excludeVerbs])];
  const allowed = actionJsonSchema({ excludeVerbs: combined.filter(verb => verb !== "probe") }).properties.a.enum;
  assert.ok(allowed.includes("shell"));
  assert.ok(allowed.includes("write_file"));
  for (const verb of ["replace", "read_file", "done", "respond"]) assert.ok(!allowed.includes(verb));
  assert.deepEqual(prior, composeExcludeVerbs({ forceWrapUp: true, verificationRecoveryTurn: true,
    baseExcludeVerbs: ["replace", "probe"] }));
});

const TASK = "Implement synchronous src/items.js collectItems(token, items). items must be an array; token must be a nonempty string even for empty arrays. Return items in order. Invalid calls throw Error. Run npm test.";
const GOOD = "export function collectItems(token, items) { if (!Array.isArray(items) || typeof token !== 'string' || !token.length) throw Error('invalid'); return [...items]; }\n";
const EDIT = { a: "write_file", p: "src/items.js", content: GOOD };
const VERIFY = { a: "shell", c: "npm test" };
const FOCUS = { a: "shell", c: `node --input-type=module -e "import assert from 'node:assert/strict'; import {collectItems} from './src/items.js'; assert.throws(() => collectItems('', [])); assert.deepEqual(collectItems('ok', []), []);"` };
const DONE = { a: "done", summary: "Implemented and verified the public API." };

function fixture(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-audit-phase-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  fs.mkdirSync(path.join(workspace, "src")); fs.mkdirSync(path.join(workspace, "test"));
  fs.writeFileSync(path.join(workspace, "package.json"), JSON.stringify({ type: "module", scripts: { test: "node --test" } }));
  fs.writeFileSync(path.join(workspace, "src/items.js"), "export function collectItems() { throw Error('TODO'); }\n");
  fs.writeFileSync(path.join(workspace, "test/public.test.js"), "import test from 'node:test'; import assert from 'node:assert/strict'; import {collectItems} from '../src/items.js'; test('normal order', () => assert.deepEqual(collectItems('ok', [2,1]), [2,1]));\n");
  return workspace;
}

async function run(workspace, actions, options = {}) {
  const requests = [], prompts = [];
  const result = await runAgent({ task: TASK, workspace, maxTurns: actions.length, maxInvalidPerTurn: 0,
    model: { assistantPrefill: "", actTemperature: null, async complete(prompt, request) {
      if(prompt.includes('Propose ONE small discriminating assertion'))return {content:JSON.stringify({assertion:options.correctionProposal??''}),tokens:1};
      if (prompt.includes("Review the ASSERTION, not the implementation.") || prompt.includes("Review COVERAGE")) return {
        content: JSON.stringify({verdict: options.groundingVerdictForPrompt?.(prompt) ?? (prompt.includes('COMPLETION COVERAGE REVIEW:') ? options.coverageVerdict : undefined) ?? options.groundingVerdict ?? 'grounded', requirement: TASK.slice(0,100),
          reason: 'Check the public observable, not a test-selected substitute.'}), tokens: 1,
      };
      if (prompt.includes("You are a source-code state-machine auditor.")) return {
        content: JSON.stringify({ findings: [{
          entrypoint: 'collectItems', requirement: 'token must be a nonempty string even for empty arrays',
          location: 'src/items.js collectItems', fixture: "assert.throws(() => collectItems('', []));",
          expected: 'Throws Error', predicted: 'Returns an empty array',
          contrast: {observable: 'outcome', expectedJson: '{"kind":"throw"}',
            predictedJson: '{"kind":"return","value":[]}'},
        }], note: "Source hypothesis only; check against execution." }), tokens: 1,
      };
      assert.ok(actions.length, "fixed action budget; no extra completion requests");
      prompts.push(prompt); requests.push(request);
      return { content: JSON.stringify(actions.shift()), tokens: 1, stoppedEos: true };
    } }, useGrammar: true, interactive: false, grounding: false, shellSandbox: "host",
    verificationScript: "npm test", completionAudit: false, stateAudit: "off", contractStateAudit: "auto",
    contractAssertionStation: "off", diagnoseStuckTests: false, testFocus: false, regressionGuard: false,
    autoVerifyBlindEdits: 0, autoVerifyProbes: 0, autoVerifyStaleTurns: 0, ...options });
  return { result, requests, prompts };
}

test("actual audit masks the next request and fresh focused/project receipts restore DONE", async t => {
  const { result, prompts, requests } = await run(fixture(t), [EDIT, VERIFY,
    // runAgent's extension trajectory itself enables immutable history;
    // prefixMode is a CLI policy name, not an option consumed by runAgent.
    { a: "read_file", p: "src/items.js" }, FOCUS, DONE], { promptTrajectory: "extension" });
  assert.equal(result.reachedDone, true, result.turns.at(-1)?.observation);
  assert.equal(requests.length, 5);
  assert.ok(requests[1].jsonSchema.properties.a.enum.includes("done"), "pre-review work remains unchanged");
  for (const index of [2, 3]) {
    assert.match(prompts[index], /CONTRACT AUDIT PHASE: completion is not yet available/);
    for (const verb of ["done", "respond"]) assert.ok(!requests[index].jsonSchema.properties.a.enum.includes(verb));
    assert.doesNotMatch(requests[index].grammar, /done|respond/);
    for (const verb of ["shell", "write_file", "read_file", "replace"]) assert.ok(requests[index].jsonSchema.properties.a.enum.includes(verb));
  }
  assert.equal(result.turns[3].verificationReceipts.entries.length, 2, "actual focused then mandatory project execution");
  assert.equal(result.turns[3].verificationReceipts.entries[1].verificationEvidence.status, "pass");
  assert.ok(requests[4].jsonSchema.properties.a.enum.includes("done"));
  const currentObservation = prompts[4].slice(prompts[4].lastIndexOf("<observation>"));
  assert.doesNotMatch(currentObservation, /CONTRACT AUDIT PHASE:/, "current guidance retires after settled proof");
  assert.match(currentObservation, /audit-recovery requirements are satisfied/);
  assert.ok(prompts[3].startsWith(prompts[2]), "ordinary pending append preserves exact frozen history");
  assert.ok(prompts[4].startsWith(prompts[3]), "phase retirement appends current truth without rewriting prior guidance");
  assert.match(prompts[4].slice(0, prompts[4].lastIndexOf("<observation>")), /CONTRACT AUDIT PHASE:/,
    "old phase text remains historical evidence, not a rewritten cache prefix");
  assert.equal(result.metrics.contractAuditRecoveryRejections ?? 0, 0);
});

test('Factory assertion-grounding refuses unsupported checks before they execute, with cached review', async t => {
  const events=[];
  const {result}=await run(fixture(t),[EDIT,VERIFY,FOCUS,FOCUS],{
    assertionGrounding:true,groundingVerdict:'revise',onEvent:e=>events.push(e),
  });
  assert.equal(result.reachedDone,false);
  assert.equal(result.metrics.assertionGroundingReviews,1,'identical proof must not reroll the review');
  assert.match(result.turns.at(-1).observation,/assertion-grounding/);
  assert.equal(events.filter(e=>e.type==='assertion_grounding').length,2);
  for(const turn of result.turns.slice(2)){
    assert.match(turn.observation,/Check NOT EXECUTED/);
    assert.equal(turn.shellExecution ?? null,null);
    assert.equal(turn.verificationEvidence ?? null,null);
  }
  assert.equal(result.metrics.assertionGroundingExecutionDeferrals,2);
});

test('a grounded review permits normal completion without replacing execution receipts', async t => {
  const {result}=await run(fixture(t),[EDIT,VERIFY,FOCUS,DONE],{assertionGrounding:true});
  assert.equal(result.reachedDone,true,result.turns.at(-1).observation);
  assert.equal(result.metrics.assertionGroundingReviews,2,'focused approval is not completion coverage approval');
});

test('a valid executed focused check does not waive missing completion coverage', async t => {
  const events=[];
  const {result}=await run(fixture(t),[EDIT,VERIFY,FOCUS,DONE,DONE],{assertionGrounding:true,coverageVerdict:'revise',onEvent:e=>events.push(e)});
  assert.equal(result.reachedDone,false);
  assert.equal(result.turns[2].shellExecution.exitCode,0);
  assert.equal(result.metrics.assertionGroundingReviews,2,'cache separately binds each review scope');
  assert.match(result.turns.at(-1).observation,/Completion deferred/);
  const coverage=events.find(e=>e.type==='assertion_grounding'&&e.phase==='completion');
  assert.ok(coverage.checks.some(c=>c.command===FOCUS.c));
});

test('a rejected hand-written throwing expectation cannot become a measured implementation failure', async t => {
  const check={a:'shell',c:`node --input-type=module -e "import {collectItems} from './src/items.js'; if(collectItems('ok',[1]).length!==0) throw Error('invented expectation');"`};
  const {result}=await run(fixture(t),[EDIT,VERIFY,check],{assertionGrounding:true,groundingVerdict:'revise'});
  assert.match(result.turns[2].observation,/Check NOT EXECUTED/);
  assert.equal(result.turns[2].shellExecution ?? null,null);
  assert.equal(result.turns[2].verificationEvidence ?? null,null);
  assert.equal(result.metrics.assertionGroundingExecutionDeferrals,1);
});

for(const trajectory of ['rebuild','extension'])test(`assertion recovery remains current after duplicate rejections, no-op edits and reads (${trajectory})`,async t=>{
 const {result,prompts}=await run(fixture(t),[EDIT,VERIFY,FOCUS,FOCUS,EDIT,{a:'read_file',p:'src/items.js'},FOCUS],
   {assertionGrounding:true,groundingVerdict:'revise',promptTrajectory:trajectory});
 assert.equal(result.turns[4].editApplied,false,'fixture exercises a no-op edit');
 for(const i of [3,4,5,6]){
   const current=prompts[i].slice(prompts[i].lastIndexOf('[verification workflow: current decision]'));
   assert.match(current,/\[assertion recovery: current decision\]/);
   assert.match(current,/Check the public observable, not a test-selected substitute/);
   assert.match(current,/For an inline check, change the shell assertion/);
   assert.doesNotMatch(current,/Next: run an existing focused assertion directly/);
 }
 assert.equal(result.metrics.assertionGroundingReviews,1,'persistent context does not reroll reviews');
 if(trajectory==='extension')for(let i=3;i<prompts.length;i++)assert.ok(prompts[i].startsWith(prompts[i-1]),'current recovery appends without rewriting provider prefix');
});

test('a repeated rejection can propose a source-blind correction without executing or approving it',async t=>{
 const events=[];
 const proposal='const independentProposal = true;';
 const {result,prompts}=await run(fixture(t),[EDIT,VERIFY,FOCUS,FOCUS,FOCUS],
   {assertionGrounding:true,groundingVerdict:'revise',correctionProposal:proposal,onEvent:e=>events.push(e)});
 assert.equal(result.metrics.assertionCorrectionAttempts,1);
 assert.equal(result.metrics.assertionGroundingReviews,1);
 assert.match(prompts[4],/const independentProposal = true/);
 assert.equal(result.reachedDone,false);
 assert.equal(events.filter(e=>e.type==='assertion_correction_proposal').length,1);
 for(const turn of result.turns.slice(2))assert.equal(turn.shellExecution??null,null);
});

test('duplicate-command suppression cannot bypass a pending assertion correction proposal',async t=>{
 const check={a:'shell',c:`node --input-type=module -e "import {collectItems} from './src/items.js';if(collectItems('ok',[1]).length!==0)throw Error('rejected_marker');"`};
 const {result,prompts,requests}=await run(fixture(t),[EDIT,VERIFY,FOCUS,check,FOCUS,FOCUS],
   {assertionGrounding:true,dedupeShell:true,groundingVerdictForPrompt:p=>p.includes('rejected_marker')?'revise':'grounded',correctionProposal:'const duplicateRecoveryProposal = true;'});
 assert.ok(result.metrics.duplicateShellRejections>0,'must exercise the earlier duplicate guard');
 assert.equal(result.metrics.assertionCorrectionAttempts,1);
 assert.match(prompts[5],/duplicateRecoveryProposal/);
 assert.match(prompts[5],/assertion recovery: current decision/);
 assert.ok(requests[5].jsonSchema.properties.a.enum.includes('shell'),'a revised inline assertion must remain executable despite an exact-command duplicate');
 assert.ok(requests[5].jsonSchema.properties.a.enum.includes('write_file'),'a corrective check edit remains available');
 assert.equal(result.reachedDone,false);
});

for (const trajectory of ['rebuild', 'extension']) test(`rejected completion keeps corrective shell available and DONE masked until fresh coverage (${trajectory})`, async t => {
  const fresh = {a:'shell',c:`node --input-type=module -e "import assert from 'node:assert/strict'; import {collectItems} from './src/items.js'; assert.deepEqual(collectItems('ok', [3,2]), [3,2]);"`};
  const {result, requests} = await run(fixture(t), [EDIT, VERIFY, FOCUS, DONE,
    VERIFY, VERIFY, VERIFY, fresh, DONE], {
    assertionGrounding: true, dedupeShell: true, promptTrajectory: trajectory,
    excludeActions: ['replace', 'query'],
    groundingVerdictForPrompt: prompt => prompt.includes('COMPLETION COVERAGE REVIEW:') && !prompt.includes('[3,2]') ? 'revise' : 'grounded',
  });
  assert.equal(result.turns[2].shellExecution.exitCode, 0);
  assert.match(result.turns[3].observation, /Completion deferred/);
  for (const index of [4, 5, 6, 7]) {
    const allowed = requests[index].jsonSchema.properties.a.enum;
    assert.ok(allowed.includes('shell'), `turn ${index}: new inline evidence must remain available`);
    for (const forbidden of ['done', 'respond', 'replace', 'query']) assert.ok(!allowed.includes(forbidden), `${index}: ${forbidden}`);
  }
  for (const index of [4, 5, 6]) {
    assert.equal(result.turns[index].shellExecution ?? null, null, 'duplicate refusal still prevents another execution');
    assert.match(result.turns[index].observation, /assertion recovery: current decision/);
    assert.doesNotMatch(result.turns[index].observation, /mark it done|respond now|Either respond/);
  }
  assert.equal(result.turns[7].shellExecution.exitCode, 0, 'changed evidence comes from a real process');
  assert.ok(requests[8].jsonSchema.properties.a.enum.includes('done'), 'new successful assertion permits a new completion review');
  assert.equal(result.metrics.assertionGroundingReviews, 4, 'both focused checks and both different coverage bundles are reviewed');
  assert.equal(result.reachedDone, true, result.turns.at(-1).observation);
});

for (const admission of ['grounded', 'revise']) test(`a fresh ${admission === 'grounded' ? 'failed' : 'unexecuted'} check cannot reopen rejected completion`, async t => {
  const failed = {a:'shell',c:`node --input-type=module -e "import assert from 'node:assert/strict'; import {collectItems} from './src/items.js'; assert.deepEqual(collectItems('ok', [3,2]), []);"`};
  const {result, requests} = await run(fixture(t), [EDIT, VERIFY, FOCUS, DONE,
    failed, {a:'read_file',p:'src/items.js'}], {assertionGrounding:true, coverageVerdict:'revise',
    groundingVerdictForPrompt: prompt => prompt.includes('[3,2]') ? admission : undefined});
  if (admission === 'grounded') assert.equal(result.turns[4].shellExecution.exitCode, 1);
  else assert.equal(result.turns[4].shellExecution ?? null, null);
  for (const index of [4, 5]) for (const verb of ['done','respond']) {
    assert.ok(!requests[index].jsonSchema.properties.a.enum.includes(verb));
  }
  assert.equal(result.reachedDone, false);
});

test('replaying the same successful assertion changes receipts but cannot reopen rejected completion', async t => {
  const {result, requests} = await run(fixture(t), [EDIT, VERIFY, FOCUS, DONE,
    FOCUS, {a:'read_file',p:'src/items.js'}], {assertionGrounding:true, coverageVerdict:'revise', dedupeShell:false});
  assert.equal(result.turns[4].shellExecution.exitCode, 0, 'fixture exercises a real second execution');
  assert.equal(result.metrics.assertionGroundingReviews, 2, 'new receipt does not reroll either review');
  for (const index of [4, 5]) for (const verb of ['done','respond']) {
    assert.ok(!requests[index].jsonSchema.properties.a.enum.includes(verb));
  }
  assert.equal(result.reachedDone, false);
});

test('identical check source at different paths is distinct executed coverage', async t => {
  const workspace = fixture(t);
  const source = "import assert from 'node:assert/strict'; import {collectItems} from './items.js'; assert.deepEqual(collectItems('ok', [2,1]), [2,1]);\n";
  for (const directory of ['evidence-one', 'evidence-two']) {
    fs.mkdirSync(path.join(workspace, directory));
    fs.writeFileSync(path.join(workspace, directory, 'check-contract.mjs'), source);
    // The same relative import resolves to two different module paths.
    fs.writeFileSync(path.join(workspace, directory, 'items.js'), GOOD);
  }
  const first = {a:'shell',c:'node evidence-one/check-contract.mjs'};
  const second = {a:'shell',c:'node evidence-two/check-contract.mjs'};
  const events = [];
  const {result, requests} = await run(workspace, [EDIT, VERIFY, first, DONE, second, DONE], {
    assertionGrounding:true, onEvent:event=>events.push(event),
    groundingVerdictForPrompt: prompt => prompt.includes('COMPLETION COVERAGE REVIEW:') && !prompt.includes(second.c) ? 'revise' : 'grounded',
  });
  assert.match(result.turns[3].observation, /Completion deferred/);
  assert.ok(!requests[4].jsonSchema.properties.a.enum.includes('done'));
  assert.equal(result.turns[4].shellExecution.exitCode, 0, 'the second path actually executes');
  assert.ok(requests[5].jsonSchema.properties.a.enum.includes('done'), 'a distinct invocation permits fresh review');
  const reviews = events.filter(event=>event.type==='assertion_grounding' && event.phase==='completion');
  assert.equal(reviews.length, 2);
  const firstCheck = reviews[1].checks.find(check=>check.command===first.c);
  const secondCheck = reviews[1].checks.find(check=>check.command===second.c);
  assert.equal(firstCheck.assertion, secondCheck.assertion, 'source text alone cannot distinguish these receipts');
  assert.equal(result.reachedDone, true, result.turns.at(-1).observation);
});

test("grammar-free or disobedient DONE still reaches the unchanged evidence gate", async t => {
  for (const useGrammar of [true, false]) {
    const { result, requests, prompts } = await run(fixture(t), [EDIT, VERIFY, DONE, FOCUS, DONE], { useGrammar });
    assert.equal(result.turns[2].doneAccepted, false);
    assert.match(result.turns[2].observation, /focused-execution/);
    assert.equal(result.reachedDone, true, result.turns.at(-1)?.observation);
    assert.match(prompts[2], /CONTRACT AUDIT PHASE:/);
    if (!useGrammar) assert.equal(requests[2].grammar, undefined);
    assert.equal(result.metrics.contractAuditRecoveryRejections, 1);
  }
});

test("resumed pending proof cannot create an empty grammar or grant a forbidden route", async t => {
  const workspace = fixture(t);
  const prior = await run(workspace, [EDIT, VERIFY]);
  assert.equal(prior.result.reachedDone, false);
  const { result, requests } = await run(workspace, [DONE], {
    resumeTurns: prior.result.turns, maxTurns: 3,
    excludeActions: ALL_ACTION_VERBS.filter(verb => verb !== "done" && verb !== "inspect"),
  });
  assert.equal(requests.length, 0, "no impossible sampler request and no extra tool grant");
  assert.equal(result.reachedDone, false);
  assert.equal(result.controllerStop?.kind, "contract-audit-no-action");
  assert.equal(result.turns.length, prior.result.turns.length);
});

test('a pending Python audit tells the worker how to produce the required assertion', async () => {
  const {contractAuditDecisionContext, contractAuditPhaseState} = await import('../src/contract-audit-phase.js');
  const pending = {needsFocused:true, generation:1, configuredCommand:'python3 -B -m unittest -v'};
  const decision = contractAuditDecisionContext(pending);
  const phase = contractAuditPhaseState(pending);
  for (const text of [decision.text, phase.note]) {
    assert.match(text, /python3 -B -c/);
    assert.match(text, /assert FUNCTION/);
    assert.doesNotMatch(text, /node:assert/);
  }
  assert.ok(phase.excludeVerbs.includes('done'));
});
