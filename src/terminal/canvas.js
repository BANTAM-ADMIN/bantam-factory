import { visibleWidth } from "../logic/first-screen.js";
import { single } from "./files.js";

// Semantic inks are shared by the two panes. Every cell is measured in
// terminal columns, including the coordinates used for clicks.
const colors = {
  base: "19;21;29",
  panel: "26;29;40",
  input: "34;38;52",
  selection: "43;50;69",
  crimson: "197;43;55",
  shadow: "12;13;19",
  amber: "255;188;103",
  cream: "255;232;197",
  orange: "234;131;71",
  red: "255;107;90",
  paper: "235;237;244",
  ink: "194;200;218",
  muted: "149;158;183",
  rule: "61;68;89",
  green: "126;211;174",
  teal: "119;208;211",
  tail: "35;105;129",
};
const ascii = /^[\x20-\x7e]+$/;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export function* glyphs(text) {
  if (ascii.test(text)) {
    yield* text;
    return;
  }
  for (const { segment } of segmenter.segment(text)) yield segment;
}
export const width = (value) => visibleWidth(value);
export function short(text, cols) {
  if (cols < 1) return "";
  const s = single(text);
  if (width(s) <= cols) return s;
  let result = "",
    n = 0;
  for (const ch of glyphs(s)) {
    n += width(ch);
    if (n >= cols) break;
    result += ch;
  }
  return result + "…";
}
const styles = new Map();
function sgr(style, color) {
  const key = (color ? "+" : "-") + style;
  if (!styles.has(key)) {
    const [fg, bg] = style.split("/");
    const bold = fg.startsWith("!");
    const pen = fg.replace(/^!/, "");
    const ink = color
      ? ";38;2;" + colors[pen] + ";48;2;" + colors[bg]
      : ["selection", "amber"].includes(bg)
        ? ";7"
        : pen === "rule"
          ? ";2"
          : "";
    styles.set(key, "\x1b[0" + (bold ? ";1" : "") + ink + "m");
  }
  return styles.get(key);
}

export class Canvas {
  constructor(w, h, color) {
    this.w = w;
    this.h = h;
    this.color = color;
    this.rows = Array.from({ length: h }, () => ({
      cells: Array(w).fill(" "),
      styles: Array(w).fill("ink/base"),
    }));
    this.hits = [];
    this.cursor = null;
  }
  box(x, y, w, h, color) {
    for (let j = Math.max(y, 0); j < Math.min(this.h, y + h); j++) {
      this.rows[j].styles.fill("ink/" + color, Math.max(x, 0), Math.min(this.w, x + w));
    }
  }
  text(x, y, str, ink = "ink", max = this.w - x, bg = "") {
    if (y < 0 || y >= this.h || x < 0 || x >= this.w || max < 1) return 0;
    const start = x;
    const { cells, styles } = this.rows[y];
    const s = short(str, Math.min(max, this.w - x));
    const latin = ascii.test(s);
    for (const ch of latin ? s : glyphs(s)) {
      const size = latin ? 1 : width(ch);
      if (!size) continue;
      const style = ink + "/" + (bg || styles[x].split("/")[1]);
      cells[x] = ch;
      styles[x++] = style;
      if (size === 2) {
        cells[x] = "";
        styles[x++] = style;
      }
    }
    return x - start;
  }
  center(x, y, w, s, ink) {
    this.text(x + Math.max(0, Math.floor((w - width(s)) / 2)), y, s, ink, w);
  }
  hit(x, y, w, h, op, value) {
    if (w > 0 && h > 0) this.hits.push({ x, y, w, h, op, value });
  }
  at(x, y) {
    return this.hits.findLast((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
  }
  // The renderer compares complete rows, then writes only rows that changed.
  lines() {
    return this.rows.map(({ cells, styles }) => {
      let result = "",
        last;
      for (let k = 0; k < cells.length; k++) {
        if (styles[k] !== last) {
          last = styles[k];
          result += sgr(last, this.color);
        }
        result += cells[k];
      }
      return result + "\x1b[0m";
    });
  }
}

export function frameDelta(canvas, previous = []) {
  const next = canvas.lines();
  let delta = "";
  for (let i = 0; i < next.length; i++) {
    if (next[i] !== previous[i]) delta += "\x1b[" + (i + 1) + ";1H" + next[i];
  }
  const cursor = canvas.cursor
    ? "\x1b[" + (canvas.cursor.y + 1) + ";" + (canvas.cursor.x + 1) + "H\x1b[?25h"
    : "";
  return { lines: next, cursor, write: delta ? "\x1b[?25l" + delta + cursor : "" };
}
