import assert from "node:assert/strict";
import test from "node:test";
import { ModelClient } from "../src/model.js";
import { resolveProfile, directAnswerPrefill } from "../src/profiles.js";
import { buildPrompt } from "../src/prompt.js";
import { deriveThinkPrefills } from "../src/thinking.js";

test("Qwen4 renders the separate effort turn and exact open and closed thought boundaries", () => {
  const profile = resolveProfile({ modelId: "unsloth/Qwen4-35B-A3B-UD-IQ4_XS" });
  assert.equal(profile.name, "qwen4-native");
  assert.equal(resolveProfile({profile:"qwen4"}).nativeTools, undefined);
  for (const enabled of [true, false]) {
    const prompt = buildPrompt({ ...profile, thinkEnabled: enabled, task: "Add a counter.",
      env: { files: [], manifests: {}, git: null }, turns: [] });
    assert.ok(prompt.startsWith(`<|im_start|>system\nReasoning effort is set to ${enabled ? "high" : "off"}.<|im_end|>\n<|im_start|>system\n`));
    assert.ok(prompt.endsWith("<|im_start|>assistant\n<think></think>"));
  }
  const rail = deriveThinkPrefills(profile.assistantPrefill, profile.think);
  assert.equal(rail.openThink, "<|im_start|>assistant\n<think>");
  assert.equal(rail.closeThink("inspect"), "<|im_start|>assistant\n<think>inspect</think>");
  assert.equal(directAnswerPrefill(profile.template, profile.think), profile.assistantPrefill);
});

test("Qwen4 discovery selects the native profile and honors explicit overrides", () => {
  const local = new ModelClient();
  assert.ok(local.applyDetectedLocalProfile("Qwen4-35B-A3B"));
  assert.equal(local.profileName, "qwen4-native");
  assert.equal(local.historyPrefill, "<|im_start|>assistant\n<think></think>");
  assert.equal(resolveProfile({ modelId: "Qwen3.8-27B-IQ4_XS" }).name, "qwen");
  const pinned = new ModelClient({ profile: "qwen" });
  assert.equal(pinned.applyDetectedLocalProfile("Qwen4-35B-A3B"), false);
  assert.equal(pinned.profileName, "qwen");
});
