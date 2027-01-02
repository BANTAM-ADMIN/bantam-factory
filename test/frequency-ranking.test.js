import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Executor } from "../src/executor.js";
import { isComputeShellCommand } from "../src/progress-awareness.js";
import { frequencyRankingKind } from "../src/logic/frequency-ranking.js";
import { ranASearch } from "../src/logic/unsearched-choice.js";

const rank = "sort | uniq -c | sort -rn | head -1";
const command = "cat fruit.txt | " + rank;

test("a counted sort may have introductory comments, but comments alone are never a ranking", () => {
  assert.equal(frequencyRankingKind(command), "pipeline");
  assert.equal(frequencyRankingKind("# First count\n  # Then rank\n\n" + command), "pipeline");
  assert.equal(frequencyRankingKind("# Count\nawk '{n[$1]++} END{for (f in n) print n[f],f}' fruit.txt"), "awk");
  for (const s of [
    "# " + command, "# " + command + "\ncat fruit.txt", "# \\\n" + command,
    "echo '" + command + "'", "cat <<'EOF'\n" + command + "\nEOF",
    command + " || true", command + "\ntrue", "false && " + command,
    "cat fruit.txt | sort", "head fruit.txt", "", undefined,
  ]) assert.equal(frequencyRankingKind(s), false, String(s));
});

test("the actual executor preserves an upstream failure before crediting a ranked result", async t => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "ranking-"));
  t.after(() => fs.rmSync(ws, { recursive:true, force:true }));
  fs.writeFileSync(path.join(ws, "fruit.txt"), "pear\nplum\npear\n");
  const exec = new Executor(ws, { shellSandbox:"host" });
  const run = async c => {
    const action = {a:"shell",c};
    const result = await exec.execute(action);
    return {action,...result};
  };
  const counts = receipt => ranASearch([receipt], isComputeShellCommand);
  for (const prefix of ["", "# Rank names\n# Keep one\n"]) {
    const success = await run(prefix + command);
    assert.equal(success.shellExecution.pipefail, true);
    assert.equal(success.shellExecution.exitCode, 0);
    assert.match(success.observation, /2 pear/);
    assert.equal(counts(success), true);
    const failure = await run(prefix + "cat missing.txt | " + rank);
    assert.equal(failure.shellExecution.pipefail, true);
    assert.notEqual(failure.shellExecution.exitCode, 0);
    assert.equal(counts(failure), false);
    assert.equal(counts({...success,shellScopeRollback:{violations:["rolled back"]}}), false);
    assert.equal(counts({...success,shellExecution:{...success.shellExecution, pipefail:false}}), false);
  }
  const basic = await run("printf 'pear\\n' | wc -l");
  assert.equal(basic.shellExecution.pipefail, false);
  assert.equal(counts(basic), false);
});
