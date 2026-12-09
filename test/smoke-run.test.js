import assert from "node:assert/strict";
import test from "node:test";
import { deliverableCommand, invokesCommand, smokeNudge } from "../src/smoke-run.js";

test("Node smoke checks preserve the complete named invocation", () => {
  const task = 'Write a MIPS interpreter so I can run `node vm.js` and save the first frame.';
  const command = deliverableCommand(task);
  assert.equal(command, "node vm.js");
  assert.equal(deliverableCommand("Execute `node ./bin/demo.mjs --mode fast`."), "node ./bin/demo.mjs --mode fast");
  assert.equal(deliverableCommand("Build `bantam exec` and run `npm test`."), "bantam exec");
  assert.match(smokeNudge(command, 1), /normal defaults/);
  assert.equal(invokesCommand("node --check vm.js && timeout -k 2s 40s node ./vm.js >/tmp/boot.log", command), true);
  for (const substitute of [
    "node vm.js --frames 1", "node --check vm.js", "MAX_FRAMES=1 node vm.js",
    "timeout 20s env FRAME_DIR=test node vm.js", "echo 'node vm.js'", "node vm.js < sample",
  ]) assert.equal(invokesCommand(substitute, command), false, substitute);
});
