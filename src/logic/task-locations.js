import { isFrozenCopyPath } from "./completeness-critic.js";

// Reuse the code index that is already live for "query defines". This is a
// startup snapshot for navigation, never a read, a permission or a check.
// Keep source text out of the prompt. Omit ambiguous and unusual paths.
export function taskLocations(task, ground) {
  if (typeof task !== "string" || task.length > 12000 || !ground?.db
      || !ground.stats?.files || ground.stats.tooLarge || ground.staleFiles?.size) return "";
  const symbols = new Set();
  const identifiers = /`([a-zA-Z_$][\w$]{1,79})(?=`|\()|\b(?:function|class|symbol)\s+([a-zA-Z_$][\w$]{1,79})(?=\s*\()/gi;
  for (const match of task.replace(/```[^]*?(?:```|$)/g, "").matchAll(identifiers)) {
    symbols.add(match[1] ?? match[2]);
    if (symbols.size > 6) return "";
  }
  const sites = [];
  try {
    for (const name of symbols) {
      const files = ground.db.query("defines", "?", name);
      if (files.length !== 1) continue;
      const rel = files[0][0];
      if (typeof rel !== "string" || rel.length > 160 || isFrozenCopyPath(rel)
          || !/^[\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N}_ &()/.-]*$/u.test(rel) || rel.includes("&&")
          || rel.split("/").some(s => !s || s.startsWith(".") || s.trim() !== s)) continue;
      const rows = ground.db.query("defined_at", rel, name, "?");
      if (rows.length !== 1 || !/^[1-9]\d{0,8}$/.test(rows[0][2])) continue;
      sites.push(`${name} → "${rel}" line ${rows[0][2]}`);
    }
  } catch {
    // A missing or incomplete index must not keep a task from running.
    return "";
  }
  if (!sites.length || sites.join("\n").length > 560) return "";
  return "Indexed declarations at startup (navigation only). Inspect the current source before editing.\n" + sites.join("\n");
}
