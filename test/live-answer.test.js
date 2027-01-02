import test from "node:test";
import assert from "node:assert/strict";
import { ModelClient } from "../src/model.js";
import { qwen4ToolAction } from "../src/qwen4-tools.js";
import { readNativeAnswerStream } from "../src/native-answer-stream.js";
import { liveAnswer } from "../src/live-answer.js";
import { answerDecoder } from "../src/logic/answer-draft.js";
import { cleanWebOutput } from "../src/web-conversation.js";
import { commandAlias } from "../src/logic/chat-display.js";

const event = (value) => "data: " + JSON.stringify(value) + "\r\n\r\n";
const frame = (delta, finish_reason = null) =>
  event({ choices: [{ index: 0, delta, finish_reason }] });
const call = (name, args, index = 0) =>
  frame({ tool_calls: [{ index, function: { name, arguments: args } }] });
const end = frame({}, "tool_calls");
const read = (str, show, allowed = ["respond", "done"]) =>
  readNativeAnswerStream(new Response(str), allowed, show);

test("partial JSON exposes only top-level answer strings and waits for split escapes", () => {
  const decoder = answerDecoder();
  const head = '{"a":"respond","text":"';
  assert.equal(decoder(head + "I ca"), "I ca");
  assert.equal(decoder(head + "I can\\n\\ud83e"), "I can\n");
  assert.equal(decoder(head + 'I can\\n\\ud83e\\udd89"}'), "I can\n🦉");
  assert.equal(answerDecoder()('{"a":"done","summary":"Part'), "Part");
  assert.equal(answerDecoder()('{"a":"write_file","content":{"a":"respond","text":"hidden"}}'), "");
  assert.equal(answerDecoder()('{"meta":{"text":"hidden"}}', "respond"), "");
  assert.equal(commandAlias("/stream off"), ":stream off");
});

test("native drafts arrive before the final frame and preserve split UTF-8, history and usage", async () => {
  const previews = [];
  const prefix = frame({ reasoning_content: "private" }) +
    call("res", "") + call("pond", '{"text":"Café');
  const suffix = call("", ' ✓"}') + end +
    event({ choices: [], usage: { completion_tokens: 8 }, timings: { predicted_n: 8 } }) +
    "data: [DONE]\n\n";
  // The generator will not send the last tokens unless the UI already saw the first.
  async function* chunks() {
    for (const byte of Buffer.from(prefix)) yield Uint8Array.of(byte);
    assert.deepEqual(previews, ["Café"]);
    yield Buffer.from(suffix);
  }
  const { data, rawBody } = await readNativeAnswerStream({ body: chunks() }, ["respond"], s => previews.push(s));
  assert.equal(rawBody, prefix + suffix);
  assert.deepEqual(previews, ["Café", "Café ✓"]);
  assert.equal(data.choices[0].message.reasoning_content, "private");
  assert.equal(data.usage.completion_tokens, 8);
  assert.equal(data.timings.predicted_n, 8);
  assert.deepEqual(JSON.parse(qwen4ToolAction(data, ["respond"])), { a: "respond", text: "Café ✓" });
});

test("tool arguments, nested answers, reasoning and disallowed replies do not become drafts", async () => {
  const drafts = [];
  const show = s => drafts.push(s);
  await read(frame({ reasoning_content: "private" }) +
    call("write_file", '{"path":"a","content":{"text":"x"}}') + end, show);
  await read(call("respond", '{"text":"x"}') + end, show, ["done"]);
  await read(frame({ content: "hidden" }) + frame({}, "stop"), show, ["read_file"]);
  await read(frame({ content: "<think>private</think>" }) + frame({}, "stop"), show);
  assert.deepEqual(drafts, []);
  await read(frame({ content: "Hello" }) + call("read_file", '{"path":"a"}') + end, show);
  assert.deepEqual(drafts, ["Hello", ""]);
});

test("errors, missing terminal frames and partial tool calls never execute", async () => {
  const fragment = call("done", '{"summary":"working');
  await assert.rejects(read(fragment + "data: [DONE]\n\n"), /Incomplete/);
  await assert.rejects(read(event({ error: { message: "offline" } })), /offline/);
  await assert.rejects(read(call("done", "{}", 2)), /index/);
  await assert.rejects(read(end + end), /choice/);
  const { data } = await read(fragment + frame({}, "length"));
  assert.equal(qwen4ToolAction(data, ["done"]), "");
});

test("streaming changes no tool menu, prompt, sampling, or completed action", async t => {
  const model = new ModelClient({ profile: "qwen4-native", endpoint: "http://127.0.0.1:12345", apiUrl: null });
  t.after(() => model.close());
  const prompt = "<|im_start|>user\nReport progress.<|im_end|>\n<|im_start|>assistant\n<think></think>";
  const seen = [];
  const opts = { qwen4Native: { verbs: ["done", "read_file"], thinkMode: "off" } };
  const live = { qwen4Native: { ...opts.qwen4Native, onAnswer: s => seen.push(s) } };
  const normal = model.buildRequest(prompt, opts);
  const streamed = model.buildRequest(prompt, live);
  assert.equal(normal.stream, false);
  assert.deepEqual(JSON.parse(streamed.body), {
    ...JSON.parse(normal.body), stream: true, stream_options: { include_usage: true },
  });
  const json = JSON.stringify({ choices: [{ message: { content: "Ready." }, finish_reason: "stop" }],
    usage: { prompt_tokens: 45, completion_tokens: 3 } });
  const wire = frame({ content: "Rea" }) + frame({ content: "dy." }, "stop") +
    event({ choices: [], usage: { prompt_tokens: 45, completion_tokens: 3 } });
  let payload = wire;
  t.mock.method(globalThis, "fetch", async () => new Response(payload));
  const result = await model._completeOnce(streamed, live);
  assert.deepEqual(seen, ["Rea", "Ready."]);
  payload = json;
  for (const other of [await model._completeOnce(streamed, live), await model._completeOnce(normal, opts)]) {
    assert.equal(other.content, result.content);
    assert.equal(other.tokens, result.tokens);
    assert.equal(other.promptTokens, result.promptTokens);
  }
});

test("the terminal repaints the draft without committing it or changing buffered input", () => {
  const seen = [];
  let clock = 0;
  const rl = { terminal: true, line: "keep this", setPrompt(value) { this.prompt = value; },
    _refreshLine() { seen.push(this.prompt); } };
  const draft = liveAnswer({ rl, output: { columns: 33, rows: 8 }, prompt: () => "busy ",
    paint: (_, s) => s, web: false, now: () => clock });
  draft.show("**");
  assert.equal(seen.length, 0);
  assert.equal(draft.firstDraftAt, null);
  draft.show("**Hello");
  assert.equal(draft.firstDraftAt, 0);
  draft.show("**Hello!");
  assert.deepEqual(seen, ["  Hello\nbusy "]);
  clock = 55;
  draft.show("Hello!\x1b\u0007\nYes\nNo\nOne more");
  assert.equal(seen.at(-1), "  No\n  One more\nbusy ");
  draft.clear();
  assert.equal(seen.at(-1), "busy ");
  assert.equal(rl.line, "keep this");
  assert.equal(draft.firstDraftAt, 0);
});

test("transient redraws do not clutter the saved activity", () => {
  const raw = "read notes\n\x1b[1G\x1b[0J  Hel\r\nbantam ⠦ writing ❯ \x1b[21G" +
    "\x1b[1A\x1b[1G\x1b[0J  Hello\r\nbantam ⠧ writing ❯ \x1b[21G" +
    "\x1b[1A\x1b[1G\x1b[0Jbantam ⠧ writing ❯ \x1b[21G\nHello";
  assert.equal(cleanWebOutput(raw), "read notes\nHello");
});
