// Presentation only. No workspace reads or model requests.
import { stripVTControlCharacters } from "node:util";
import { visibleWidth, elideMiddle } from "./first-screen.js";

export const palette = {
  comb: "38;2;255;142;105", plume: "38;2;245;184;99", beak: "38;2;136;210;215",
  paper: "38;2;237;237;242", dim: "38;2;156;164;183", rule: "38;2;76;86;107",
  good: "38;2;131;212;179", bad: "38;2;255;140;133",
};

const clean = (s) => stripVTControlCharacters(String(s ?? ""))
  .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ");
const shortcuts = [":help", ":model", ":swarm", ":stream", ":usage", ":context", ":compact", ":modes", ":max-turns", ":workflow"];
export function completeCommand(text) {
  if (!/^[:/][\w-]*$/.test(text)) return [[], text];
  const commands = text.startsWith("/") ? [...shortcuts, ":quit", ":exit"] : shortcuts;
  const results = commands.map(cmd => text[0] + cmd.slice(1)).filter(cmd => cmd.startsWith(text));
  return [results, text];
}

// Match a whole command name. Preserve paths, code and arbitrary requests.
export function commandAlias(line) {
  if (/^\/(?:quit|exit)$/i.test(line)) return ":q";
  const first = /^\/([\w-]+)(?=\s|$)/.exec(line);
  if (!first || !shortcuts.includes(":" + first[1])) return line;
  return ":" + line.slice(1);
}

export function sessionBanner({
  cols = 80, rows, bird, version, model, host, dir, verify, context, sandbox,
  isolated = true, network = false, installs = false, auto = false, paint = (_, text) => text,
}) {
  const c = palette, width = Math.min(107, Math.max(1, (cols || 80) - 1));
  const dim = text => paint(c.dim, text);
  const rule = text => paint(c.rule, text);
  const gold = text => paint(c.plume, text);
  const strong = text => paint("1;" + c.paper, text);
  const narrow = width < 68 || (rows && rows < 18);
  const pict = !narrow && Array.isArray(bird) ? bird : [];
  const birdWidth = Math.max(0, ...pict.map(visibleWidth));
  const pad = (text, n) => text + " ".repeat(Math.max(0, n - visibleWidth(text)));
  const fit = (text, n) => elideMiddle(clean(text), n);
  const room = width - 6 - (birdWidth ? birdWidth + 3 : 0);
  const brand = fit("BANTAM FACTORY", Math.max(1, width - 6));
  const tag = clean(version ? "  v" + version : "");
  const title = gold(brand) + (visibleWidth(tag) + brand.length + 7 < width ? dim(tag) : "");
  const fields = [];
  const keyWidth = room >= 28 ? 10 : 6;
  function field(key, value, style = strong, extra = "") {
    const budget = room - keyWidth;
    const suffix = extra && visibleWidth(value + extra) <= budget ? dim(extra) : "";
    if (budget > 3) fields.push(dim(pad(key, keyWidth)) + style(fit(value, budget)) + suffix);
    else if (room > 0) fields.push(style(fit(value, room)));
  }
  field("Model", model, strong, host ? "  ·  " + clean(host) : "");
  field(room >= 28 ? "Workspace" : "Dir", dir);
  const warning = !isolated ? "No isolation" : network ? "Network on" : installs ? "Installs allowed" : "Offline";
  field("Shell", warning, isolated && !network && !installs ? s => paint(c.good, s) : s => paint(c.comb, s), "  ·  " + clean(sandbox));
  field("Test", verify || "None configured", verify ? gold : dim, auto ? "  ·  auto" : "");
  field(room >= 28 ? "Context" : "Cache", context, s => paint(c.beak, s));
  if (!narrow && host && visibleWidth(model + "  ·  " + host) > room - keyWidth) {
    field("Endpoint", host, dim);
  }
  if (width < 22) return ["", title, ...fields, ""].join("\n");
  const lead = rule(" ╭─ ") + title + " ";
  const lines = [lead + rule("─".repeat(Math.max(0, width - visibleWidth(lead) - 1)) + "╮")];
  const anchor = Math.floor((fields.length - pict.length) / 2);
  for (let i = 0; i < fields.length; i++) {
    const icon = birdWidth ? pad(pict[i - anchor] || "", birdWidth) + "   " : "";
    lines.push(rule(" │ ") + icon + pad(fields[i], room) + rule("  │"));
  }
  lines.push(rule(" ╰" + "─".repeat(width - 3) + "╯"));
  let hint = "  ";
  for (const [key, label] of [[":help","commands"],["Ctrl-C","stop"],[":model","switch"],[":swarm","workers"],["Tab","complete"]]) {
    const next = gold(key) + dim(" " + label) + "   ";
    if (visibleWidth(hint + next) - 3 <= width) hint += next;
  }
  lines.push(hint.trimEnd());
  return ["", ...lines, ""].join("\n");
}

// Simple emphasis for chat replies. Keep code fences literal and terminal
// controls inert. The original response is still saved in the run evidence.
export function answerLine(line, paint) {
  const safe = clean(line);
  if (/^#{1,4} /.test(safe)) return paint("1;" + palette.plume, safe.replace(/^#+\s+/, ""));
  return safe.replace(/`([^`]+)`|\*\*([^*]+)\*\*/g, (_, code, bold) =>
    code ? paint(palette.beak, code) : paint("1;" + palette.paper, bold));
}

export function answerHeading(cols, paint) {
  return "  " + paint("1;" + palette.plume, "Bantam") + " " +
    paint(palette.rule, "─".repeat(Math.max(0, Math.min(72, (cols || 80) - 11))));
}
