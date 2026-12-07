// Read canonical answers from the CLI's existing chat evidence, rather than
// trying to reconstruct answers from terminal line wrapping and spinner frames.
import fs from "node:fs/promises";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
export function cleanWebOutput(value, request = "") {
  const clean = stripVTControlCharacters(String(value)).replace(/\r/g, "");
  return clean
    .split("\n")
    .filter(
      (line) =>
        !/^bantam(?:\s+[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏].*?)?\s+❯/.test(line.trim()) &&
        line.trim() !== request.trim(),
    )
    .join("\n")
    .trim();
}
export async function canonicalWebAnswer(workspace, request, since) {
  const root = path.join(workspace, ".bantam", "runs");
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
        Date.parse(value.startedAt) < since - 2000
      )
        continue;
      if (value.summary || value.error)
        return {
          text: value.summary || value.error,
          status: value.error ? "error" : value.disposition || "done",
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
    } catch {}
  }
  return null;
}
