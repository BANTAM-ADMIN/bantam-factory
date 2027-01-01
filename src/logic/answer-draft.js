// Read the top-level reply only. A tool that writes an example of a
// response (or a nested call) must never put its arguments into chat.
import { decodeJsonStringChunk } from "./stream-render.js";

const heads = {
  respond: /^\s*\{\s*"text"\s*:\s*"/,
  done: /^\s*\{\s*"summary"\s*:\s*"/,
  action: /^\s*\{\s*"a"\s*:\s*(?:"respond"\s*,\s*"text"|"done"\s*,\s*"summary")\s*:\s*"/,
};

// Input is cumulative, but only new characters are decoded. A split escape or
// surrogate pair waits for the next frame. Malformed calls get no authority.
export function answerDecoder() {
  let offset = 0, text = "", closed = false;
  return (source, kind = "action") => {
    if (closed) return text;
    if (!offset) {
      const head = Object.hasOwn(heads, kind) && heads[kind].exec(source);
      if (!head) return "";
      offset = head[0].length;
    }
    const chunk = decodeJsonStringChunk(source.slice(offset));
    offset += chunk.consumed;
    text += chunk.text;
    closed = chunk.done;
    if (closed && /[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
    return /[\uD800-\uDBFF]$/.test(text) ? text.slice(0, -1) : text;
  };
}
