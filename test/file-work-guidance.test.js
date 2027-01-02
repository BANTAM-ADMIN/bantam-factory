import assert from "node:assert/strict";
import test from "node:test";
import { exampleReplyStyle, fileWorkGuidance, focusedCheckHint } from "../src/logic/file-work-guidance.js";

test("small reference inputs apply to assertions as well as timing", () => {
  const task = "Optimize prices.py and preserve its behavior. Verify with Python.";
  assert.match(fileWorkGuidance(task), /both assertions and timing/);
  assert.match(focusedCheckHint(task, "prices.py"), /even equality assertions/);
  assert.doesNotMatch(focusedCheckHint(task, "prices.json"), /slow original/);
  assert.equal(focusedCheckHint(task + " Run pytest.", "prices.py"), "");
  assert.equal(focusedCheckHint(task + " No shell commands.", "prices.py"), "");
});

test("only suggest counts for simple repairs without additional instructions", () => {
  const batch = "Correct the files to satisfy their docstring examples.";
  assert.equal(exampleReplyStyle(batch), "counts");
  assert.match(fileWorkGuidance(batch), /final answer to a count/);
  for (const extra of [
    "Explain the changes in each module.", "Also compile the package.",
    "List the changed paths.", "Reply with just one word.", "Provide a JSON report.",
    "Run the existing tests first.", "Write notes to disk.", "Give the output as a table.",
    "Do a final check with `make verify`.", "Give a short summary with filenames.",
  ]) {
    const request = batch + " " + extra;
    assert.equal(exampleReplyStyle(request), "requested");
    assert.doesNotMatch(fileWorkGuidance(request), /final answer to a count/);
  }
  for (const task of [null, "Correct two files.", "Show the examples.", batch+" ".repeat(12000)]) {
    assert.equal(exampleReplyStyle(task), null);
  }
});

test("connect dependent stages, then check the completed outputs separately", () => {
  const guide = fileWorkGuidance("Run this pipeline in order:\n1. Build the data.\n2) Generate an index.");
  assert.match(guide, /&&/);
  assert.match(guide, /separate read-only check/);
});

test("an aggregate across actual data files gets one pass and an independent check", () => {
  const guide = fileWorkGuidance("Compute a median per region from towns.csv and save groups.json.");
  assert.match(guide, /one pass/);
  assert.match(guide, /assertion.*original data/);
  for (const request of [
    null, "Explain a pipeline", "Write two paragraphs about median income.",
    "Run 1. format 2. validate", "Count columns in towns.csv and save towns.csv.",
    "Export cities.csv to rows.tsv.", "Write averages.py and test.py.",
  ]) assert.equal(fileWorkGuidance(request), "");
});

test("give batch and line hints only for matching requests", () => {
  const batch = fileWorkGuidance("Repair the files listed here. Their docstrings contain worked examples.");
  assert.match(batch, /parameterized/);
  assert.equal(fileWorkGuidance("Read the files and explain the docstring examples."), "");
  const fixed = fileWorkGuidance("Read totals from jobs.csv and write status.txt with exactly five lines.");
  assert.match(fixed, /splitlines/);
  assert.doesNotMatch(fileWorkGuidance("Write counts from jobs.csv to status.txt."), /splitlines/);
});

test("one rename across many references differs from independent repairs", () => {
  const guide = fileWorkGuidance("Rename the store key throughout the project and update all callers.");
  assert.match(guide, /single scoped refactor/);
  assert.match(guide, /identifier boundaries/);
  assert.equal(fileWorkGuidance("Rename the folder in my example."), "");
  assert.equal(fileWorkGuidance("Change the code across all modules."), "");
});

test("a named exact line layout gets format guidance even without a statistical keyword", () => {
  const text = "Write regions.tsv from members.csv with exactly three lines.";
  assert.match(fileWorkGuidance(text), /splitlines/);
  assert.equal(fileWorkGuidance("Explain why members.csv and regions.tsv have exactly three lines."), "");
  assert.equal(fileWorkGuidance("Write regions.tsv from members.csv with exactly as many lines."), "");
});

test("source and revision guidance requires a concrete settings task", () => {
  for (const request of [
    "Use the current defaults from the deployment manual to configure our service.",
    "Update the thresholds using the effective revision of the specification.",
    "Replace obsolete values according to the docs. Read each document in full.",
  ]) {
    const guide = fileWorkGuidance(request);
    assert.match(guide, /before editing/);
    assert.match(guide, /search.*directory/);
    assert.match(guide, /source for every value/);
    assert.match(guide, /required full reads/);
  }
  for (const request of [
    "Summarize the historical values in our docs.",
    "Update the documentation for the latest build.",
    "Configure the current parameters.",
    "Update settings in the manual.",
  ]) assert.equal(fileWorkGuidance(request), "");
});

test("budget reference checks without narrowing the original input domain", () => {
  const req = "Speed up invoice.py while preserving output.";
  for (const t of [
    req, "In Python optimise the parser without changing behaviour.",
    "Make a.py faster. Keep results unchanged.", "Reduce latency in test.py with identical semantics.",
  ]) {
    const advice = fileWorkGuidance(t);
    assert.match(advice, /small varied cases/);
    assert.match(advice, /unhashable/);
    assert.match(advice, /Unless requested/);
    assert.match(advice, /same workload/);
  }
  for (const t of [
    "Optimize query.go and preserve behavior.", "Optimize invoice.py for size.",
    "Audit invoice.py and preserve results.", "In Python speed up deployment.",
    "Do not optimize a.py. Describe the same return values.",
    "Skip tests. " + req, "No execution. " + req, req + " Do not run the code.",
    "Avoid benchmarking. " + req, "x".repeat(11999) + " " + req,
  ]) assert.equal(fileWorkGuidance(t), "", t);
});

test("equivalence checks favor the smallest reproducer before timing", () => {
  const text = "Speed up totals.py without changing its behavior. Verify with Python.";
  const note = fileWorkGuidance(text);
  assert.match(note, /small varied cases/);
  assert.match(note, /removing elements while the discrepancy persists/);
  assert.match(note, /rerun before timing/);
  for (const option of ["Never run tests.", "Skip benchmarking.", "No shell commands."]) {
    assert.equal(fileWorkGuidance(option + " " + text), "");
  }
});

test("exact dependency replacement keeps multi-step behavior in the initial plan", async () => {
  const { buildPrompt } = await import("../src/prompt.js");
  const task = "Remove the external library in clean.py. Preserve identical output. Ensure no module imports it.";
  const note = fileWorkGuidance(task);
  assert.match(note, /sequence of operations/);
  assert.match(note, /earlier result triggers a later operation/);
  const prompt = (opts) => buildPrompt({ task, env: "test", turns: [], ...opts });
  assert.ok(prompt({}).includes(note));
  assert.ok(!prompt({interactive:true}).includes(note));
  for (const request of [
    "Remove the dependency in clean.py and change the output.",
    "Preserve the output of clean.py.", "Drop the vendored module. Preserve the API.",
    "Explain the behavior of an external library in clean.py.",
    "Do not replace the dependency in clean.py. Preserve the API.",
    "Never run any tests. "+task, "No shell commands. "+task, task+" ".repeat(12000),
  ]) assert.equal(fileWorkGuidance(request), "", request);
});
