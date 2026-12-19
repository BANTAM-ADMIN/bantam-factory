// References belong to a single file assignment. Their bytes never grant write access.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

// Accept a test directory only when it identifies a unique matching file.
// Resolve every read through the same workspace boundary as read_file.
export function referencePath(exec, p, reference) {
  if (!reference) return null;
  const full = exec.resolveExisting(reference);
  if (!fs.statSync(full).isDirectory()) return reference;
  const { name, ext } = path.parse(p);
  const names = new Set([name + ".test" + ext, name + ".spec" + ext,
    name + "_test" + ext, "test_" + name + ext]);
  const matches = fs.readdirSync(full).filter(f => names.has(f));
  if (matches.length !== 1) throw Error("Give a single file as a reference.");
  return path.join(reference, matches[0]);
}

export const digestBytes = bytes => createHash("sha256").update(bytes).digest("hex");

// Reuse digests only within a single synchronous inspection of one wave.
export function assertCurrentReferences(exec, receipts, targets, seen = new Map()) {
  for (const r of receipts) {
    const changed = () => Error("Stale swarm reference: " + r.path + " changed. Request a new draft.");
    let real;
    try {
      if (referencePath(exec, r.assigned, r.requested) !== r.path) throw changed();
      real = exec.resolveExisting(r.path);
      if (real !== r.full) throw changed();
      if (!seen.has(real)) {
        const stat = fs.statSync(real);
        if (!stat.isFile() || stat.size !== r.size) throw changed();
        seen.set(real, digestBytes(fs.readFileSync(real)));
      }
    } catch { throw changed(); }
    if (seen.get(real) !== r.hash) throw changed();
    if (targets.some(t => t.full === real && t.p !== r.assigned))
      throw Error("Another draft changes reference " + r.path + ". Apply it separately and refresh its readers.");
  }
}
