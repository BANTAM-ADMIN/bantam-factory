import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { canonicalWebAnswer, cleanWebOutput } from "../src/web-conversation.js";

test("browser answers use only matching completed CLI evidence from the current request", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-web-answer-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runs = path.join(root, ".bantam", "runs");
  fs.mkdirSync(runs, { recursive: true });
  const now = Date.now();
  fs.writeFileSync(
    path.join(runs, "2026-01-chat-r0.json"),
    JSON.stringify({
      request: "hello",
      startedAt: new Date(now).toISOString(),
      partial: false,
      disposition: "responded",
      summary: "Exact canonical answer.",
    }),
  );
  assert.deepEqual(await canonicalWebAnswer(root, "hello", now), {
    text: "Exact canonical answer.",
    status: "responded",
  });
  assert.equal(await canonicalWebAnswer(root, "different task", now), null);
  assert.equal(await canonicalWebAnswer(root, "hello", now + 10000), null);
  fs.writeFileSync(
    path.join(runs, "2026-01-chat-r0.json"),
    JSON.stringify({
      request: "hello",
      startedAt: new Date(now).toISOString(),
      partial: true,
      summary: "Incomplete",
    }),
  );
  assert.equal(await canonicalWebAnswer(root, "hello", now), null);
});

test("the fallback presentation removes terminal escapes and prompts", () => {
  assert.equal(
    cleanWebOutput(
      "\x1b[33mbantam\x1b[0m ❯ :help\r\nReadable result\r\nbantam ❯ ",
      ":help",
    ),
    "Readable result",
  );
});
