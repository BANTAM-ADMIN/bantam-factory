// Assemble native chat SSE into the very same response the action adapter
// validates for ordinary JSON. Only answer text gets a transient preview.
// Private reasoning stays in model history. No partial call is executable.
import { answerDecoder } from "./logic/answer-draft.js";

export async function readNativeAnswerStream(res, allowed = [], show) {
  const message = { role: "assistant", content: "", tool_calls: [] };
  const choice = { message, finish_reason: null };
  const data = { choices: [choice] };
  const decode = answerDecoder();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let rawBody = "", pending = "", ended = false, last = "", json = null;
  const canReply = allowed.includes("respond") || allowed.includes("done");
  function preview() {
    if (!show || !canReply) return;
    const calls = message.tool_calls;
    let text = "";
    if (!calls.length) {
      const content = message.content.trimStart();
      // Some bridges expose raw tool syntax or inline reasoning instead of
      // separating it. Wait for the ordinary adapter on ambiguous prefixes.
      if (!/^[<{]/.test(content)) text = content;
    } else if (calls.length === 1) {
      const fn = calls[0].function;
      if ((fn.name === "respond" || fn.name === "done") && allowed.includes(fn.name))
        text = decode(fn.arguments, fn.name);
    }
    if (last === text) return;
    last = text;
    try { show(text); } catch { /* display is optional */ }
  }
  function consume(line) {
    if (ended || !line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") { ended = true; return; }
    const event = JSON.parse(payload);
    if (event.error) throw Object.assign(new Error("Native tool stream error: " +
      (event.error.message ?? event.error)), { code: "stream_error" });
    for (const key of ["model", "usage", "timings"])
      if (event[key] != null) data[key] = event[key];
    if (event.truncated) data.truncated = true;
    const part = event.choices?.[0];
    if (!part) return; // Usage can arrive after the finish reason.
    if (event.choices.length !== 1 || (part.index ?? 0) !== 0 || choice.finish_reason)
      throw Error("Unexpected native tool stream choice.");
    const delta = part.delta ?? {};
    if (delta.content) message.content += delta.content;
    if (delta.reasoning_content)
      message.reasoning_content = (message.reasoning_content ?? "") + delta.reasoning_content;
    for (const fragment of delta.tool_calls ?? []) {
      const i = fragment.index ?? 0;
      if (!Number.isInteger(i) || i < 0 || i > message.tool_calls.length)
        throw Error("Invalid native tool stream index.");
      const call = message.tool_calls[i] ??= { type: "function", function: { name: "", arguments: "" } };
      if (fragment.id) call.id = fragment.id;
      if (fragment.function?.name) call.function.name += fragment.function.name;
      if (fragment.function?.arguments) call.function.arguments += fragment.function.arguments;
    }
    if (part.finish_reason) choice.finish_reason = part.finish_reason;
    if (delta.content || delta.tool_calls?.length) preview();
  }
  if (res.body?.[Symbol.asyncIterator]) {
    for await (const bytes of res.body) {
      const text = decoder.decode(bytes, { stream: true });
      rawBody += text;
      if (json) continue;
      pending += text;
      if (json === null) {
        const first = pending.trimStart()[0];
        if (!first) continue;
        json = first === "{";
        if (json) continue;
      }
      let nl;
      while ((nl = pending.indexOf("\n")) !== -1) {
        consume(pending.slice(0, nl).trim());
        pending = pending.slice(nl + 1);
      }
    }
    const tail = decoder.decode();
    rawBody += tail;
    if (!json) consume((pending + tail).trim());
  } else {
    rawBody = res.text ? await res.text() : JSON.stringify(await res.json());
    json = rawBody.trimStart()[0] === "{";
    if (!json) for (const line of rawBody.split("\n")) consume(line.trim());
  }
  // An endpoint may ignore stream:true and return one ordinary JSON reply.
  const complete = json ? JSON.parse(rawBody) : data;
  if (complete.error) throw Error("Native tool stream error: " + (complete.error.message ?? complete.error));
  if (!["stop", "tool_calls", "length"].includes(complete.choices?.[0]?.finish_reason))
    throw Error("Incomplete native tool stream.");
  return { rawBody, data: complete };
}
