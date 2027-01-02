import { PassThrough, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import readline from "node:readline";
import { completeCommand } from "../logic/chat-display.js";
import { plain } from "./files.js";

// Mouse codes and bracketed paste may cross any number of stream boundaries.
// Keep both out of readline, especially when a paste includes a newline.
export function inputParser({ keys, paste, mouse }) {
  const utf = new StringDecoder("utf8");
  const start = "\x1b[200~",
    end = "\x1b[201~",
    sgr = "\x1b[<";
  const limit = 256 * 1024;
  let buf = "",
    pasted = null,
    timer;
  function flush() {
    if (buf && !buf.startsWith(sgr)) keys(buf);
    buf = "";
  }
  function feed(chunk) {
    clearTimeout(timer);
    buf += typeof chunk === "string" ? chunk : utf.write(chunk);
    while (buf) {
      if (pasted !== null) {
        const i = buf.indexOf(end);
        if (i < 0) {
          const n = Math.max(0, buf.length - end.length + 1);
          pasted = (pasted + buf.slice(0, n)).slice(0, limit + 1);
          buf = buf.slice(n);
          return;
        }
        const text = pasted + buf.slice(0, i);
        pasted = null;
        buf = buf.slice(i + end.length);
        paste(text.length <= limit ? plain(text.replace(/\r\n?/g, "\n")) : null);
        continue;
      }
      const i = buf.indexOf("\x1b");
      if (i < 0) {
        flush();
        return;
      }
      if (i) {
        keys(buf.slice(0, i));
        buf = buf.slice(i);
      }
      if (buf.startsWith(start)) {
        pasted = "";
        buf = buf.slice(start.length);
        continue;
      }
      const match = /^\x1b\[<(\d{1,4});(\d{1,5});(\d{1,5})([mM])/.exec(buf);
      if (match) {
        mouse(Number(match[1]), Number(match[2]) - 1, Number(match[3]) - 1, match[4] === "m");
        buf = buf.slice(match[0].length);
      } else if (sgr.startsWith(buf) || start.startsWith(buf) || /^\x1b\[<[\d;]{0,18}$/.test(buf)) {
        timer = setTimeout(flush, 45);
        return;
      } else {
        const next = buf.indexOf("\x1b", 1);
        if (next < 0) {
          flush();
          return;
        }
        keys(buf.slice(0, next));
        buf = buf.slice(next);
      }
    }
  }
  return {
    feed,
    close() {
      clearTimeout(timer);
      pasted = null;
      buf = "";
    },
  };
}

// Use Node's line editor for normal typing, history, navigation and completion.
// It writes to an inert sink. The canvas alone owns the terminal cursor.
export function keyboard({ input, rerender, key, mouse, paste }) {
  const keys = new PassThrough();
  const output = new Writable({
    write(_, __, done) {
      rerender();
      done();
    },
  });
  const editor = new PassThrough();
  const rl = readline.createInterface({
    input: editor,
    output,
    terminal: true,
    completer: completeCommand,
    escapeCodeTimeout: 40,
  });
  readline.emitKeypressEvents(keys, { escapeCodeTimeout: 34 });
  keys.on("keypress", (text, k) => {
    if (!k || rl.closed) return;
    if (!key(text, k)) rl.write(text, k);
    rerender();
  });
  const parser = inputParser({ keys: (chunk) => keys.write(chunk), mouse, paste });
  const before = input.isRaw;
  input.setRawMode(true);
  input.on("data", parser.feed);
  const end = () => rl.close();
  input.on("end", end);
  input.resume();
  return {
    rl,
    close() {
      input.off("data", parser.feed);
      input.off("end", end);
      parser.close();
      keys.removeAllListeners("keypress");
      keys.destroy();
      rl.close();
      editor.destroy();
      output.destroy();
      input.setRawMode(!!before);
      input.pause();
    },
  };
}
