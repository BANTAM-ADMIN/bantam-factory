// Drafts share readline's redraw cycle, so typing, stopping and resizing
// still work. Only the final result is printed into terminal scrollback.
import fs from "node:fs";
import { redrawInput } from "./interactive-display.js";
import { wrapPlain } from "./logic/first-screen.js";
import { answerLine } from "./logic/chat-display.js";
import { answerDecoder } from "./logic/answer-draft.js";

export function liveAnswer({ rl, output, prompt, paint, onDraft, now = Date.now, web = process.env.BANTAM_WEB_DRAFTS === "1" }) {
  let decode = answerDecoder(), previous = "", lastAt = 0, prefix = "", sent = "";
  let firstDraftAt = null;
  const writeDelta = (text) => {
    if (!web || text === sent) return;
    // A dedicated descriptor keeps terminal control sequences, shell output
    // and partial tool calls out of the browser's response element.
    const offset = text.startsWith(sent) ? sent.length : 0;
    const bytes = Buffer.from(JSON.stringify([offset, text.slice(offset)]) + "\n");
    try {
      if (fs.writeSync(3, bytes) !== bytes.length) web = false;
      sent = text;
    } catch { web = false; } // A closed browser cannot break the CLI.
  };
  const reset = () => {
    if (!prefix) return;
    prefix = "";
    if (onDraft) onDraft("");
    else redrawInput(rl, prompt());
  };
  const clear = (drop = true) => {
    decode = answerDecoder();
    previous = "";
    lastAt = 0;
    reset();
    if (drop) writeDelta("");
  };
  const show = (text) => {
    if (!text) { clear(); return; }
    if (!prefix && /^[ \t*#-]{1,4}$/.test(text)) return;
    const at = now();
    // Show the first words immediately. Bound the repaint cost after that.
    if (prefix && at - lastAt < 50) return;
    lastAt = at;
    writeDelta(text);
    if (onDraft) {
      prefix = "active";
      onDraft(text);
      if (firstDraftAt === null && /\S/.test(text)) firstDraftAt = at;
      return;
    }
    const width = Math.max(8, Math.min(100, (output.columns || 80) - 5));
    const rows = Math.max(1, Math.min(8, (output.rows || 24) - 6));
    const safe = text.slice(-width * (rows + 1))
      .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "").replace(/\t/g, "  ");
    let view = safe.replace(/(^|\n)[ \t]*[-*]([ \t]+\*{0,2})?$/, "");
    if ((view.match(/\*\*/g) || []).length % 2)
      view = view.slice(0, view.lastIndexOf("**")) + view.slice(view.lastIndexOf("**") + 2);
    const lines = wrapPlain(view, width).slice(-rows);
    prefix = lines.map((line) => "  " + answerLine(line, paint)).join("\n") + "\n";
    redrawInput(rl, prefix + prompt());
    if (firstDraftAt === null && rl.terminal && /\S/.test(view)) firstDraftAt = at;
  };
  return {
    show, clear, reset,
    get active() { return !!prefix; },
    get firstDraftAt() { return firstDraftAt; },
    action(content) {
      if (!content) return;
      if (content.length < previous.length || !content.startsWith(previous)) clear();
      previous = content;
      const answer = decode(content);
      if (answer) show(answer);
    },
  };
}
