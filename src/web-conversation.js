// Read canonical answers from the CLI's existing chat evidence, rather than
// trying to reconstruct answers from terminal line wrapping and spinner frames.
import fs from "node:fs/promises";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { chatChanges } from "./chat-changes.js";
import { chatStorage } from "./chat-storage.js";
export function cleanWebOutput(value, request = "") {
  // Readline paints a temporary answer above the prompt, then moves
  // back up to replace it. Exclude those repaints from saved Activity,
  // while preserving actual tool lines and the final answer.
  const repaint = "\x1b[1G\x1b[0J";
  const transcript = String(value).split(repaint).map((part, i) => {
    if (!i || !part.startsWith("  ")) return part;
    const cursor = part.indexOf("❯");
    if (cursor === -1) return part;
    const end = /\x1b\[\d+G/.exec(part.slice(cursor));
    return end ? part.slice(cursor + end.index + end[0].length) : part;
  }).join("");
  const clean = stripVTControlCharacters(transcript).replace(/\r/g, "");
  return clean
    .split("\n")
    .filter(
      (line) =>
        !/^bantam(?: swarm)?(?:\s+[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏].*?)?\s+❯/.test(line.trim()) &&
        line.trim() !== request.trim(),
    )
    .join("\n")
    .trim();
}
export async function canonicalWebAnswer(workspace, request, since) {
  const root = path.join(chatStorage(workspace), "runs");
  let names;
  try {
    names = (await fs.readdir(root))
      .filter((name) => name.endsWith(".json") && name.includes("-chat-r"))
      .sort()
      .reverse()
      .slice(0, 8);
  } catch {
    return null;
  }
  for (const name of names) {
    try {
      const file = path.join(root, name);
      const stat = await fs.stat(file);
      if (stat.mtimeMs < since - 2000 || stat.size > 12000000) continue;
      const value = JSON.parse(await fs.readFile(file, "utf8"));
      if (
        value.request !== request ||
        value.partial ||
        !Number.isFinite(Date.parse(value.startedAt)) ||
        Date.parse(value.startedAt) < since - 2000
      )
        continue;
      // A stopped run may have no final model summary. Keep its real
      // disposition, leaving prose to the terminal fallback in that case.
      if (
        value.summary || value.error ||
        ["interrupted", "blocked", "stopped", "error"].includes(value.disposition)
      ) {
        const files = chatChanges(value.turns);
        return {
          ...(files.length ? { files } : {}),
          text: value.summary || value.error || "",
          status: value.error ? "error" : value.disposition || "done",
          // Reuse existing telemetry. Never forward prompts, commands or raw
          // model responses from a run artifact to the conversation.
          ...(Number.isFinite(value.durationMs) && value.durationMs >= 0
            ? { metrics: {
              durationMs: value.durationMs,
              ...(Number.isSafeInteger(value.turnCount) ? { turns: value.turnCount } : {}),
              ...(Array.isArray(value.modelCalls) && value.modelCalls.length
                ? { calls: value.modelCalls.length } : {}),
              ...(["pass", "fail", "unverified"].includes(value.verification?.status)
                ? { verification: value.verification.status } : {}),
            } } : {}),
          ...((value.events || []).some(
            (event) => event.type === "commonplace_auto_recall",
          )
            ? {
                memory: (() => {
                  const event = [...value.events]
                    .reverse()
                    .find((event) => event.type === "commonplace_auto_recall");
                  return {
                    provider: "commonplace",
                    status: event.status,
                    evidenceCount: event.evidence_count || 0,
                    memoryCount: event.memory_count || 0,
                    ...(event.error ? { error: event.error } : {}),
                  };
                })(),
              }
            : {}),
        };
      }
    } catch {}
  }
  return null;
}
