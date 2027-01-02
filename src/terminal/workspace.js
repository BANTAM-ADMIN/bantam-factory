import fs from "node:fs";
import path from "node:path";
import { format } from "node:util";
import { keyboard } from "./input.js";
import { frameDelta } from "./canvas.js";
import { renderWorkspace } from "./view.js";
import { plain, single, projectFiles } from "./files.js";
import { listSavedChatRuns } from "../chat-resume-picker.js";
import { chatChanges } from "../chat-changes.js";

// An alternate screen belongs only to the foreground interactive chat.
// The web bridge, automation, redirected output and classic mode stay line based.
export function useWorkspace(input, output, env) {
  return !!(
    input.isTTY &&
    output.isTTY &&
    input.setRawMode &&
    env.TERM !== "dumb" &&
    !env.BANTAM_ASCII_BANNER &&
    !env.BANTAM_WEB_DRAFTS &&
    env.BANTAM_TERMINAL !== "plain"
  );
}

const enter = "\x1b[?1049h\x1b[?7l\x1b[?1000h\x1b[?1006h\x1b[?2004h\x1b[2J";
const leave = "\x1b[?2004l\x1b[?1006l\x1b[?1002l\x1b[?1000l\x1b[?7h\x1b[0m\x1b[?25h\x1b[?1049l";
const clamp = (n, max) => Math.max(0, Math.min(n, max));
const rootName = (dir) => path.basename(dir) || dir;
export function openWorkspace({ workspace, color, input = process.stdin, output = process.stdout }) {
  const project = projectFiles(workspace);
  const s = {
    folder: rootName(workspace),
    color,
    model: "",
    busy: "",
    notice: "",
    ask: "",
    dir: "",
    tab: "files",
    panel: output.columns >= 72,
    ratio: 0.39,
    focus: false,
    files: project.list(),
    selected: "",
    preview: null,
    recent: [],
    changes: new Set(),
    info: [],
    log: [],
    draft: "",
    attach: "",
    line: "",
    cursor: 0,
    first: 0,
    index: 0,
    offset: 0,
    scroll: 0,
    picking: "",
  };
  let last = [],
    frame,
    lastCursor = "",
    stopped = false,
    painting = false,
    dragging = false;
  let getSession = () => ({}),
    nextSession = () => false,
    privateInput,
    noticeTimer;
  let queued = false,
    waiting = false;
  const session = () => getSession() || {};
  function invalidate() {
    if (stopped || queued || waiting) return;
    queued = true;
    setImmediate(draw);
  }
  function draw() {
    queued = false;
    if (stopped || painting || waiting) return;
    painting = true;
    try {
      const live = session();
      s.line = privateInput ? "" : rl.line;
      s.cursor = privateInput ? 0 : rl.cursor;
      s.model = live.model || "Bantam";
      s.busy = live.working || "";
      s.ask = privateInput?.label || live.ask || "";
      s.info = live.info || [];
      frame = renderWorkspace(s, output.columns || 80, output.rows || 24);
      if (frame.left) s.scroll = clamp(s.scroll, frame.maxScroll);
      if (frame.side) s.offset = clamp(s.offset, frame.maxPreview);
      const next = frameDelta(frame, last);
      const bytes = next.write || (lastCursor === next.cursor ? "" : next.cursor || "\x1b[?25l");
      if (bytes && !output.write(bytes)) {
        waiting = true;
        output.once("drain", drained);
      }
      last = next.lines;
      lastCursor = next.cursor;
    } finally {
      painting = false;
    }
  }
  function drained() {
    waiting = false;
    invalidate();
  }
  function resize() {
    last = [];
    if (output.columns < 72 && !s.focus) s.panel = false;
    invalidate();
  }
  function notice(t) {
    s.notice = t;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      s.notice = "";
      invalidate();
    }, 3000);
    noticeTimer.unref();
    invalidate();
  }
  function add(kind, value) {
    const text = plain(value).trimEnd().replace(/^\n+/, "");
    if (!text) return;
    s.log.push({ kind, text: text.slice(-64000) });
    if (s.log.length > 400) s.log.splice(0, s.log.length - 400);
    if (kind === "user" || kind === "check") s.scroll = 0;
    invalidate();
  }
  function chat() {
    if (s.picking) {
      s.picking = "";
      browse(s.dir);
    }
    s.focus = false;
    if (output.columns < 72) s.panel = false;
    invalidate();
  }
  function chooseTab(tab, focus = true) {
    if (s.picking) {
      s.picking = "";
      browse(s.dir);
    }
    s.panel = true;
    s.tab = tab;
    s.focus = focus || output.columns < 72;
    s.index = s.first = s.offset = 0;
    if (tab === "chats") s.recent = listSavedChatRuns(workspace);
    if (tab === "files") {
      s.files = project.list(s.dir);
      if (s.preview) preview(s.selected);
    }
    invalidate();
  }
  function browse(dir) {
    s.dir = dir;
    s.files = project.list(dir);
    s.preview = null;
    s.selected = "";
    s.index = s.first = s.offset = 0;
    invalidate();
  }
  function preview(relative) {
    s.selected = relative;
    s.preview = project.preview(relative);
    s.offset = 0;
    invalidate();
  }
  function openPath(file) {
    const dir = path.posix.dirname(file);
    if (s.picking || dir !== s.dir) browse(dir === "." ? "" : dir);
    s.picking = "";
    s.panel = true;
    s.tab = "files";
    s.focus = output.columns < 72;
    preview(file);
  }
  function pick(dir) {
    if (session().working || session().ask || !session().idle) return notice("Finish this task first");
    try {
      const abs = fs.realpathSync(dir);
      const folders = projectFiles(abs)
        .list()
        .filter((f) => f.dir);
      if (path.dirname(abs) !== abs) folders.unshift({ name: "..", dir: true });
      s.picking = abs;
      s.files = folders;
      s.tab = "files";
      s.panel = true;
      s.focus = true;
      s.index = s.first = s.offset = 0;
      s.preview = null;
      invalidate();
    } catch {
      notice("Cannot open that folder");
    }
  }
  function change(options) {
    if (!session().idle || session().working || session().ask) return notice("Finish this task first");
    if (rl.line || s.attach) return notice("Finish or clear your draft first");
    if (!nextSession(options)) notice("Finish this step first");
  }
  function panelEntries() {
    return s.tab === "files" ? s.files : s.recent;
  }
  function move(step) {
    if ((s.preview && s.tab === "files") || s.tab === "info") {
      s.offset = clamp(s.offset + step, frame.maxPreview);
    } else {
      s.index = clamp(s.index + step, panelEntries().length - 1);
      s.first = Math.max(0, Math.min(s.index, Math.max(s.first, s.index - (frame.listRows || 1) + 1)));
    }
    invalidate();
  }
  function operate(op, value) {
    if (privateInput) return;
    const live = session();
    if (live.ask && !["send", "focus", "cancel"].includes(op)) return;
    s.notice = "";
    switch (op) {
      case "help":
        chooseTab("info");
        break;
      case "tab":
        chooseTab(value);
        break;
      case "files":
        if (s.panel && s.tab === "files") {
          chat();
          s.panel = false;
        } else chooseTab("files");
        break;
      case "folder":
        pick(workspace);
        break;
      case "use":
        if (s.picking === workspace) chat();
        else if (s.picking) change({ workspace: s.picking });
        break;
      case "close":
        chat();
        s.panel = false;
        break;
      case "cancel":
        rl.emit("SIGINT");
        break;
      case "focus":
        chat();
        break;
      case "latest":
        s.scroll = 0;
        break;
      case "send":
        chat();
        rl.write(null, { name: "return" });
        break;
      case "entry": {
        const item = s.files[value];
        if (!item || item.disabled) break;
        s.index = value;
        if (s.picking) pick(path.resolve(s.picking, item.name));
        else if (item.dir) browse(item.path);
        else preview(item.path);
        break;
      }
      case "open":
        openPath(value);
        break;
      case "back":
        if (s.picking) pick(path.dirname(s.picking));
        else if (s.preview) {
          s.preview = null;
          s.selected = "";
          s.offset = 0;
        } else if (s.dir) browse(s.dir.split("/").slice(0, -1).join("/"));
        else chat();
        break;
      case "refresh":
        if (s.picking) pick(s.picking);
        else if (s.preview) preview(s.selected);
        else browse(s.dir);
        break;
      case "resume": {
        const run = s.recent[value];
        if (run) change({ workspace, run });
        break;
      }
      case "new":
        change({ workspace });
        break;
      case "remove":
        s.attach = "";
        break;
      case "attach":
        if (s.preview && !s.preview.error && s.tab === "files") {
          s.attach = s.selected;
          chat();
        }
        break;
      case "page":
        move((frame.listRows || 4) * value);
        break;
      case "divider":
        dragging = true;
        output.write("\x1b[?1002h");
        break;
    }
    invalidate();
  }
  function mouse(code, x, y, release) {
    if (!frame || privateInput) return;
    if (release) {
      if (dragging) output.write("\x1b[?1002l\x1b[?1000h");
      dragging = false;
      return;
    }
    if (dragging && code === 32 && frame.split) {
      s.ratio = Math.max(0.2, Math.min(0.7, (frame.w - x) / frame.w));
    } else if (code === 64 || code === 65) {
      const step = code === 64 ? -3 : 3;
      if (x >= frame.left) move(step);
      else s.scroll = clamp(s.scroll - step, frame.maxScroll);
    } else if (code === 0) {
      const hit = frame.at(x, y);
      if (hit) operate(hit.op, hit.value);
      else if (x < frame.left) chat();
    }
    invalidate();
  }

  function paste(text) {
    if (text == null) return notice("Paste is too long");
    if (privateInput) {
      privateInput.value += single(text);
      return;
    }
    if (session().ask) return notice("Type your answer to confirm");
    chat();
    rl.line = rl.line.slice(0, rl.cursor) + text + rl.line.slice(rl.cursor);
    rl.cursor += text.length;
    invalidate();
  }
  function key(text, k) {
    const name = k.name;
    const submit = name === "return" || name === "enter";
    if (privateInput) {
      const cancel = name === "escape" || (k.ctrl && name === "c");
      if (submit || cancel) {
        const { value, resolve } = privateInput;
        privateInput = null;
        resolve(cancel ? "" : value.trim());
      } else if (name === "backspace") privateInput.value = privateInput.value.slice(0, -1);
      else if (text && !k.ctrl && !k.meta) privateInput.value += single(text);
      return true;
    }
    if (k.ctrl && (name === "c" || name === "d")) return false;
    if (k.ctrl && name === "z") return true;
    if (k.ctrl && name === "l") {
      resize();
      return true;
    }
    if (!frame || frame.h < 14 || frame.w < 30) return true;
    if (session().ask) {
      if (k.meta || name === "tab" || name === "up" || name === "down") return true;
      return false;
    }
    if (k.ctrl && name === "o") {
      operate("folder");
      return true;
    }
    if (k.ctrl && name === "n") {
      operate("new");
      return true;
    }
    if (name === "f1") {
      chooseTab("info");
      return true;
    }
    if (name === "f2") {
      operate("files");
      return true;
    }
    if (name === "f3") {
      chooseTab("chats");
      return true;
    }
    if (name === "escape") {
      if (s.focus) chat();
      else if (s.attach) s.attach = "";
      else if (s.scroll) s.scroll = 0;
      return true;
    }
    if (name === "tab") {
      if (!s.focus && /^[:/][\w-]*$/.test(rl.line)) return false;
      if (s.focus) chat();
      else if (s.panel) s.focus = true;
      else chooseTab("files");
      return true;
    }
    const page = name === "pageup" || name === "pagedown";
    if (
      s.focus &&
      [
        "up",
        "down",
        "left",
        "right",
        "return",
        "enter",
        "pageup",
        "pagedown",
        "backspace",
        "home",
        "end",
      ].includes(name)
    ) {
      if (page) move((name === "pageup" ? -1 : 1) * (frame.listRows || Math.max(2, frame.h - 13)));
      else if (name === "up" || name === "down") move(name === "up" ? -1 : 1);
      else if (name === "home" || name === "end") move(name === "home" ? -1e6 : 1e6);
      else if (s.tab === "chats") {
        if (submit) operate("resume", s.index);
        else chat();
      } else if (s.tab === "info") chat();
      else if (name === "left" || name === "backspace") operate("back");
      else if (s.preview) operate("attach");
      else operate("entry", s.index);
      return true;
    }
    if (s.picking && k.ctrl && name === "s") {
      operate("use");
      return true;
    }
    if (page) {
      s.scroll = clamp(
        s.scroll + (name === "pageup" ? 1 : -1) * Math.max(3, frame.h - 11),
        frame.maxScroll,
      );
      return true;
    }
    if (k.meta && submit) {
      paste("\n");
      return true;
    }
    if (s.focus && text && !k.ctrl && !k.meta) chat();
    if (name === "backspace" && !rl.line && s.attach) {
      s.attach = "";
      return true;
    }
    return false;
  }
  const board = keyboard({ input, rerender: invalidate, key, mouse, paste });
  const rl = board.rl;
  output.write(enter);
  output.on("resize", resize);
  function close() {
    if (stopped) return;
    stopped = true;
    clearTimeout(noticeTimer);
    privateInput?.resolve("");
    output.off("resize", resize);
    output.off("drain", drained);
    process.off("exit", close);
    for (const [name, handler] of signals) process.off(name, handler);
    board.close();
    output.write(leave);
  }
  const signals = ["SIGTERM", "SIGHUP", "SIGINT"].map((name) => [
    name,
    () => {
      close();
      if (!process.listenerCount(name)) process.kill(process.pid, name);
    },
  ]);
  for (const [name, handler] of signals) process.on(name, handler);
  process.once("exit", close);
  invalidate();
  function note(...args) {
    add("note", format(...args));
  }
  return {
    rl,
    close,
    invalidate,
    note,
    crow() {
      notice("♪ Cock-a-doodle-doo!");
    },
    console: { log: note, info: note, warn: note, error: (...a) => add("error", format(...a)) },
    bind(read, change) {
      getSession = read;
      nextSession = change;
      invalidate();
    },
    secret(label) {
      chat();
      return new Promise((resolve) => {
        privateInput = { label, value: "", resolve };
        invalidate();
      });
    },
    submitted(line) {
      if (session().ask || !line.trim()) return line;
      const file = s.attach && !/^[:/]/.test(line.trim()) ? s.attach : "";
      if (file) s.attach = "";
      const request = file ? line + "\nFile: " + file : line;
      add("user", line);
      if (file) s.log.push({ kind: "file", text: file });
      return request;
    },
    restore(run) {
      const { request, summary } = run.artifact;
      if (request) add("user", request);
      if (summary) add("answer", summary);
      this.finished(run.artifact);
    },
    prompt(question) {
      chat();
      add("check", question);
    },
    draft(text) {
      s.draft = text ? plain(text.slice(-16000)) : "";
      invalidate();
    },
    reply(text, meta) {
      add("answer", text);
      if (meta) note(meta);
    },
    finished(res) {
      const files = chatChanges(res?.turns);
      if (files.length) {
        add("note", files.length === 1 ? "1 file changed" : files.length + " files changed");
        for (const item of files) {
          s.changes.add(item.path);
          s.log.push({ kind: "file", text: item.path, removed: item.removed });
        }
      }
      if (files.length && !s.picking) {
        s.files = project.list(s.dir);
        if (s.preview && files.some((f) => f.path === s.selected)) preview(s.selected);
      }
      if (res?.verification?.status === "pass") add("check", "✓ Checks passed");
      invalidate();
    },
  };
}
