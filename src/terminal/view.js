import path from "node:path";
import { Canvas, glyphs, short, width } from "./canvas.js";
import { single, plain } from "./files.js";
import { mascot } from "./mascot.js";
import { wrapPlain } from "../logic/first-screen.js";

export function layout(cols, rows, show, ratio) {
  const w = Math.max(1, Math.min(480, cols)),
    h = Math.max(1, Math.min(160, rows));
  const split = show && w >= 72;
  const side = !show ? 0 : split ? Math.min(w - 36, Math.max(29, Math.floor(w * ratio))) : w;
  return { w, h, side, left: w - side, split };
}

const move = (n, min, max) => Math.min(Math.max(min, max), Math.max(min, n));
function label(c, x, y, text, ink, op, value, limit) {
  const w = c.text(x, y, text, ink, limit);
  c.hit(x, y, w, 1, op, value);
  return w;
}

function top(c, s, left, side) {
  if (left) {
    const pad = left < 42 ? 1 : 2;
    const controls = side ? (s.log.length ? "+ New" : "") : "Files";
    const mark = left >= 42 ? "Bantam" : "B";
    c.text(pad, 1, mark, "!amber");
    const x = pad + mark.length + 3;
    c.text(x - 2, 1, "/", "rule");
    const name = short(s.folder, left - x - controls.length - pad - 4);
    label(c, x, 1, name + " ⌄", "!paper", "folder");
    if (controls) label(c, left - width(controls) - pad, 1, controls, "ink", side ? "new" : "files");
    c.text(0, 2, "─".repeat(left), "rule");
  }
  if (!side) return;
  c.box(left, 0, side, c.h, "panel");
  c.text(left, 2, "─".repeat(side), "rule");
  let x = left + 2;
  for (const [tab, name] of [
    ["files", "Files"],
    ["chats", "Chats"],
    ["info", "Info"],
  ]) {
    label(c, x, 1, name, tab === s.tab ? "!amber" : "muted", "tab", tab);
    if (tab === s.tab) c.text(x, 2, "━".repeat(name.length), "amber");
    x += name.length + (side > 35 ? 4 : 2);
  }
  label(c, c.w - 3, 1, "×", "paper", "close");
}

function welcome(c, left, bottom) {
  const big = bottom >= 17 && left >= 31;
  const y = Math.max(4, Math.floor((bottom - (big ? 13 : 1) + 3) / 2));
  if (big) mascot(c, 1, y, left - 2);
  c.center(
    1,
    y + (big ? 12 : 0),
    left - 2,
    left >= 32 ? "What are we working on?" : "Ask Bantam",
    "!paper",
  );
}

// Wrap a draft around the insertion point, including CJK and pasted newlines.
export function editor(text, cursor, cols) {
  const lines = [""];
  let x = 0,
    pos = 0,
    at = { x: 0, y: 0 };
  function newline() {
    lines.push("");
    x = 0;
  }
  for (const ch of glyphs(text)) {
    const n = width(ch);
    if (x + n > cols) newline();
    if (pos <= cursor) at = { x, y: lines.length - 1 };
    if (ch === "\n") newline();
    else {
      lines[lines.length - 1] += ch;
      x += n;
    }
    pos += ch.length;
  }
  if (cursor >= pos) {
    if (x >= cols) newline();
    at = { x, y: lines.length - 1 };
  }
  return { lines, at };
}

function composer(c, s, left) {
  const { h } = c;
  const margin = Math.max(1, Math.floor((left - 94) / 2), left > 43 ? 2 : 1);
  const room = left - 2 * margin,
    cols = room - 7;
  const edit = s.edit;
  if (!edit || edit.text !== s.line || edit.cursor !== s.cursor || edit.cols !== cols)
    s.edit = { text: s.line, cursor: s.cursor, cols, ...editor(s.line, s.cursor, cols) };
  const { lines, at } = s.edit;
  const n = Math.min(lines.length, Math.max(1, Math.min(7, h - 14)));
  const first = move(at.y - n + 1, 0, lines.length - n);
  const start = h - 4 - n;
  const file = s.attach && !s.ask;
  const y = start - (file ? 2 : 0);
  c.box(margin, y, room, h - y - 2, "input");
  c.hit(margin, y, room, h - y - 2, "focus");
  for (let row = y; row < h - 2; row++) c.text(margin, row, "▏", "amber");
  if (file) {
    const name = short(path.basename(s.attach), room - 10);
    const w = c.text(margin + 2, y + 1, " " + name + " × ", "amber", room - 4, "selection");
    c.hit(margin + 2, y + 1, w, 1, "remove");
  }
  c.text(margin + 1, start + 1, "›", "!amber");
  const px = margin + 3;
  if (s.line) {
    for (let i = 0; i < n; i++) c.text(px, start + 1 + i, lines[i + first], "paper", cols);
  } else {
    const hint = s.ask
      ? "Type your answer"
      : s.busy
        ? "Add a suggestion…"
        : file
          ? cols >= 35
            ? "What should Bantam do with this file?"
            : "Ask about this file…"
          : cols >= 36
            ? "Tell Bantam what you’d like done…"
            : "Ask Bantam…";
    c.text(px, start + 1, hint, "muted", cols);
  }
  c.text(left - margin - 3, start + 1, "↑", s.line ? "!amber" : "muted");
  c.hit(left - margin - 4, start, 4, 3, "send");
  if (!s.focus) c.cursor = { x: px + at.x, y: start + 1 + at.y - first };
  const hint = s.busy ? "Ctrl+C Stop" : s.focus ? "Esc Chat" : "F1 Help";
  const detail = s.busy ? s.busy : s.model;
  const status = s.ask ? s.ask : s.notice || detail;
  const sy = h - 1;
  c.text(margin, sy, "●", s.busy || s.ask ? "amber" : "green");
  if (!s.ask)
    label(
      c,
      left - margin - hint.length,
      sy,
      hint,
      "muted",
      s.busy ? "cancel" : s.focus ? "focus" : "help",
    );
  c.text(
    margin + 2,
    sy,
    status,
    s.ask || s.notice ? "amber" : "muted",
    room - (s.ask ? 2 : hint.length + 3),
  );
  return y - 1;
}

function prose(c, x, y, line, ink, max) {
  if (!line) return;
  let col = x;
  for (const run of line.split(/(\*\*[^*]+\*\*|`[^`]+`)/)) {
    if (!run) continue;
    const bold = run.startsWith("**") && run.endsWith("**") && run.length > 4;
    const mono = run.startsWith("`") && run.endsWith("`") && run.length > 2;
    col += c.text(
      col,
      y,
      bold ? run.slice(2, -2) : mono ? run.slice(1, -1) : run,
      bold ? "!paper" : mono ? "teal" : ink,
      x + max - col,
    );
  }
}
function chatRows(item, w) {
  if (item.wrap?.w === w) return item.wrap.rows;
  let rows = [];
  const { kind, text } = item;
  if (kind === "file") rows.push({ file: item, text });
  else {
    if (kind === "user" || kind === "answer" || kind === "draft") {
      rows.push(
        {},
        { text: kind === "user" ? "You" : "Bantam", ink: kind === "user" ? "!teal" : "!amber" },
      );
    }
    let code = false;
    for (const line of plain(text).split("\n")) {
      if (line.trim().startsWith("```")) {
        code = !code;
        continue;
      }
      const heading = /^#{1,5} /.test(line) && !code;
      const ink =
        kind === "error"
          ? "red"
          : kind === "check"
            ? "green"
            : kind === "note"
              ? "muted"
              : code
                ? "teal"
                : heading
                  ? "!paper"
                  : "paper";
      for (const part of wrapPlain(heading ? line.replace(/^#+ /, "") : line, w)) {
        rows.push({ text: part, ink, markdown: !code && (kind === "answer" || kind === "draft") });
      }
    }
  }
  item.wrap = { w, rows };
  return rows;
}
function transcript(c, s, left, bottom) {
  const space = Math.max(0, bottom - 3),
    x = Math.max(2, Math.floor((left - 94) / 2)),
    w = left - 2 * x;
  if (!s.log.length && !s.draft) {
    welcome(c, left, bottom);
    return;
  }
  const blocks = s.log.map((item) => chatRows(item, w));
  if (s.draft) {
    if (s.partial?.text !== s.draft) s.partial = { kind: "draft", text: s.draft };
    blocks.push(chatRows(s.partial, w));
  } else s.partial = null;
  c.maxScroll = Math.max(0, blocks.reduce((n, b) => n + b.length, 0) - space);
  const first = c.maxScroll - move(s.scroll, 0, c.maxScroll);
  // Only materialize visible rows. Scrolling long conversations stays cheap.
  const visible = [];
  let skip = first;
  for (const block of blocks) {
    if (visible.length >= space) break;
    if (skip >= block.length) {
      skip -= block.length;
      continue;
    }
    visible.push(...block.slice(skip, skip + space - visible.length));
    skip = 0;
  }
  visible.forEach((line, i) => {
    const y = i + 3;
    if (!line.text) return;
    if (line.file) {
      const tag = line.file.removed ? "Removed" : "Open ↗";
      c.box(x, y, w, 1, "input");
      c.text(x + 1, y, line.text, "ink", w - tag.length - 4);
      c.text(x + w - tag.length - 1, y, tag, line.file.removed ? "muted" : "amber");
      if (!line.file.removed) c.hit(x, y, w, 1, "open", line.text);
    } else if (line.markdown) prose(c, x, y, line.text, line.ink, w);
    else c.text(x, y, line.text, line.ink, w);
  });
  if (first < c.maxScroll) label(c, left - 11, bottom, "↓ Latest", "amber", "latest");
}

function inspect(c, s, left, side) {
  const w = side - 4,
    x = left + 2;
  const name = s.selected;
  const add = s.attach === name;
  label(c, x, 4, "‹ Files", "amber", "back");
  label(c, c.w - 10, 4, "Refresh", "muted", "refresh");
  c.text(x, 6, name, "!paper", w);
  if (s.preview.error) {
    c.text(x, 8, s.preview.error, "muted", w);
    return;
  }
  const n = c.h - 12;
  const display = s.preview;
  if (display.width !== w) {
    display.width = w;
    display.rows = [];
    const src = display.text.split("\n");
    display.margin = String(src.length).length + 2;
    for (const [i, line] of src.entries()) {
      const heading = /^#{1,6} /.test(line);
      const comment = /^\s*(?:\/\/|# |-- )/.test(line);
      const ink = heading ? "!amber" : comment ? "teal" : "ink";
      const chunks = wrapPlain(line, w - display.margin);
      for (const [j, part] of chunks.entries()) {
        display.rows.push({ no: j ? "" : String(i + 1), part, ink });
      }
    }
    if (!display.text) display.rows = [{ no: "", part: "Empty file", ink: "muted" }];
    if (display.clipped) display.rows.push({ no: "", part: "Preview ends at 96 KB", ink: "muted" });
  }
  c.maxPreview = Math.max(0, display.rows.length - n);
  const start = move(s.offset, 0, c.maxPreview);
  display.rows.slice(start, start + n).forEach(({ no, part, ink }, i) => {
    c.text(x, 8 + i, no.padStart(display.margin - 2), "muted");
    c.text(x + display.margin, 8 + i, part, ink, w - display.margin);
  });
  if (c.maxPreview) {
    const top = 8 + Math.round((start / c.maxPreview) * (n - 1));
    c.text(c.w - 1, top, "▌", "amber");
  }
  const btn = add ? "In your message  ✓" : "Ask about this file";
  const y = c.h - 3;
  c.box(x, y, w, 1, add ? "selection" : "amber");
  c.center(x, y, w, btn, add ? "green" : "!base");
  c.hit(x, y - 1, w, 3, "attach");
}
function panel(c, s, left, side) {
  const w = side - 4,
    x = left + 2;
  if (s.tab === "files" && s.preview) {
    inspect(c, s, left, side);
    return;
  }
  if (s.tab === "info") {
    const lines = [];
    for (const [title, content] of s.info) {
      lines.push([title, "!amber"], ...wrapPlain(single(content), w).map((t) => [t, "ink"]), ["", "ink"]);
    }
    lines.push(["Keyboard", "!amber"]);
    for (const item of [
      "Ctrl+O   Change folder",
      "Ctrl+N   New chat",
      "F2       Files",
      "F3       Chats",
      "Tab      Switch panes",
      "Enter    Open or send",
      "Alt+Enter  New line",
      "PgUp/Dn  Scroll",
      "Esc      Back to chat",
      "Ctrl+C   Stop or exit",
      "/help    All commands",
    ])
      lines.push([item, "ink"]);
    c.maxPreview = Math.max(0, lines.length - c.h + 5);
    const start = move(s.offset, 0, c.maxPreview);
    lines.slice(start, start + c.h - 5).forEach(([t, ink], i) => c.text(x, 4 + i, t, ink, w));
    return;
  }
  const files = s.tab === "files";
  const title = s.picking ? "Choose folder" : files ? (s.dir ? "‹ " + s.dir : s.folder) : "Recent chats";
  if (s.picking) c.text(x, 4, title, "!paper", w - 9);
  else if (files) label(c, x, 4, title, "!paper", s.dir ? "back" : "folder", null, w - 10);
  else c.text(x, 4, title, "!paper", w - 9);
  label(c, c.w - 10, 4, files ? "Refresh" : "+ New", "muted", files ? "refresh" : "new");
  const entries = files ? s.files : s.recent;
  let base = 6;
  if (s.picking) {
    const lines = wrapPlain(single(s.picking), w).slice(-3);
    lines.forEach((line, i) => c.text(x, 6 + i, line, "teal", w));
    base += lines.length + 1;
    c.box(x, c.h - 3, w, 1, "amber");
    c.center(x, c.h - 3, w, "Use this folder  ^S", "!base");
    c.hit(x, c.h - 3, w, 1, "use");
    c.center(x, c.h - 2, w, "Starts a new chat", "muted");
  }
  const count = entries.length;
  const step = files ? 1 : 3;
  const length = Math.max(1, Math.floor((c.h - base - (s.picking ? 4 : 3)) / step));
  c.listRows = length;
  const first = move(s.first, 0, count - length);
  const selected = s.focus && s.index >= first && s.index < first + length;
  if (!count) {
    c.text(x, base, files ? "No visible files" : "No previous chats", "muted", w);
    if (!s.picking && files && !s.dir) label(c, x, 9, "Choose another folder", "amber", "folder", null, w);
  }
  entries.slice(first, first + length).forEach((item, i) => {
    const y = base + i * step,
      index = first + i,
      active = selected && s.index === index;
    if (active) c.box(left + 1, y, side - 2, step === 1 ? 1 : 2, "selection");
    if (files) {
      const changed = s.changes.has(item.path);
      const mark = active ? "›" : item.dir ? "▸" : changed ? "●" : item.name.endsWith(".md") ? "≡" : "·";
      c.text(x, y, mark, changed ? "green" : item.dir ? "amber" : active ? "!amber" : "muted");
      c.text(
        x + 2,
        y,
        item.name + (item.dir ? "/" : ""),
        active ? "!paper" : item.dir ? "cream" : "ink",
        w - 2,
      );
      if (!item.disabled) c.hit(left + 1, y, side - 2, 1, "entry", index);
    } else {
      c.text(x, y, item.artifact.request || "Saved chat", active ? "!paper" : "ink", w);
      c.text(x, y + 1, single(item.artifact.startedAt).replace("T", " ").slice(0, 16) + " UTC", "muted", w);
      c.hit(left + 1, y, side - 2, 2, "resume", index);
    }
  });
  if (!s.picking && count > length) {
    c.text(x, c.h - 3, first + 1 + "–" + Math.min(first + length, count) + " of " + count, "muted", w);
    label(c, c.w - 8, c.h - 3, " ↑ ", "ink", "page", -1);
    label(c, c.w - 5, c.h - 3, " ↓ ", "ink", "page", 1);
  }
  if (!s.picking && count)
    c.text(
      x,
      c.h - 2,
      s.focus ? "↑↓ Select   Enter Open" : files ? "Choose a file to read" : "Choose a chat to resume",
      "muted",
      w,
    );
}

export function renderWorkspace(s, cols, rows) {
  const { w, h, left, side, split } = layout(cols, rows, s.panel, s.ratio);
  const c = new Canvas(w, h, s.color);
  Object.assign(c, { left, side, split, maxPreview: 0, maxScroll: 0 });
  if (h < 14 || w < 30) {
    c.text(0, 0, "Bantam · enlarge window", "amber");
    if (h >= 3) c.text(0, 2, "Minimum 30 × 14", "muted");
    return c;
  }
  top(c, s, left, side);
  if (left) {
    const bottom = composer(c, s, left);
    transcript(c, s, left, bottom);
  }
  if (side) {
    panel(c, s, left, side);
    if (split) {
      for (let y = 0; y < h; y++) c.text(left, y, "│", s.focus ? "tail" : "rule");
      c.hit(left, 0, 1, h, "divider");
    }
  }
  return c;
}
