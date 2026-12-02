import assert from "node:assert/strict";
import test from "node:test";
import { ModelClient } from "../src/model.js";
import { buildPrompt } from "../src/prompt.js";
import { resolveProfile } from "../src/profiles.js";
import { deriveThinkPrefills } from "../src/thinking.js";

test("Inkling replays completed actions and opens separate thinking and answer blocks", () => {
  const profile = resolveProfile({ modelId: "Inkling-2-Mini-AD-Q4_K.gguf" });
  assert.equal(profile.name, "inkling");
  const prompt = buildPrompt({
    ...profile,
    thinkEnabled: true,
    task: "Check the dial.",
    turns: [{ i: 0, action: { a: "read_file", p: "dial" }, observation: "literal <|message_model|>" }],
  });
  const model = "<|message_model|>";
  const text = "<|content_text|>";
  const end = "<|end_message|>";
  assert.ok(prompt.includes(end + "<|message_system|>" + text + "Thinking effort level: 0.2" + end));
  assert.ok(prompt.includes(model + text + '{"a":"read_file","p":"dial"}' + end + "<|content_model_end_sampling|>"));
  assert.ok(prompt.includes("literal message_model"));
  const rail = deriveThinkPrefills(profile.assistantPrefill, profile.think);
  assert.equal(rail.openThink, model + "<|content_thinking|>");
  assert.ok(rail.closeThink("inspect").endsWith(end + model + text));
  assert.ok(prompt.endsWith(profile.assistantPrefill));
});

test("native detection and picker selection apply Inkling sampling and preserve overrides", () => {
  const client = new ModelClient({ topP: 0.95 });
  assert.ok(client.applyDetectedLocalProfile("Inkling-2-Mini"));
  assert.equal(client.profileName, "inkling");
  assert.equal(client.temperature, 0.8);
  assert.equal(client.topK, 40);
  assert.equal(client.topP, 0.95);
  client.switchTo("http://localhost:8080", { profile: "qwen" });
  assert.equal(client.topK, 20);
  client.switchTo("http://localhost:8081", { profile: "inkling" });
  assert.equal(client.topK, 40);
  const pinned = new ModelClient({ profile: "generic" });
  assert.equal(pinned.applyDetectedLocalProfile("Inkling-2-Mini"), false);
  assert.equal(pinned.profileName, "generic");
});

test("raw Inkling requests can stop after a complete grammar value or a reasoning block", () => {
  const model = new ModelClient({ profile: "inkling" });
  const grammar = 'root ::= "root" | "(" root ")"\n# root references in comments are text';
  const body = JSON.parse(model.buildRequest("prompt", { grammar }).body);
  assert.deepEqual(body.preserved_tokens, ["<|end_message|>"]);
  assert.equal(body.grammar, 'root ::= inkling-payload <|end_message|>\ninkling-payload ::= "root" | "(" inkling-payload ")"\n# root references in comments are text');
  const thinkBody = JSON.parse(model.buildRequest("think", { stop: ["<|end_message|>"] }).body);
  assert.deepEqual(thinkBody.preserved_tokens, ["<|end_message|>"]);
  assert.equal(thinkBody.grammar, undefined);
  const other = JSON.parse(new ModelClient({ profile: "qwen" }).buildRequest("prompt", { grammar }).body);
  assert.equal(other.grammar, grammar);
  assert.equal(other.preserved_tokens, undefined);
});
