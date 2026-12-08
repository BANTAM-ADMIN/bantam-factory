import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createPathScopeGuard, isTestPath, isGeneratedPath } from "./scope-guard.js";
import { extractImmutable, immutableViolations } from "./logic/self-check.js";

const instructionHash = instruction => createHash("sha256").update(String(instruction ?? "")).digest("hex");

// The same controller policy that rejects edits must remain visible before
// generation, rather than relying on a refusal surviving history compaction.
export function instructionScopePromptText(invariants) {
  if (!invariants || invariants.mode === 'none') return '';
  const describe = paths => {
    const unique = [...new Set(paths ?? [])];
    const shown = [];
    let chars = 0;
    for (const name of unique) {
      const quoted = JSON.stringify(name);
      if (shown.length >= 32 || chars + quoted.length > 1600) break;
      shown.push(quoted); chars += quoted.length;
    }
    return shown.join(', ') + (shown.length < unique.length ? ` (plus ${unique.length - shown.length} other protected paths)` : '');
  };
  const protectedNames = describe([...(invariants.forbidden ?? []), ...(invariants.existingTests ?? [])]);
  return '[instruction scope] These edit restrictions come from the original task and are enforced by the controller.\n'
    + (protectedNames ? `Keep these files unchanged: ${protectedNames}.\n` : '')
    + (invariants.preserveExistingTests ? 'Existing supplied tests must remain unchanged; new tests do not join that supplied baseline.\n' : '')
    + (invariants.mode === 'exclusive' ? `Edits are limited to: ${describe(invariants.editable)}.\n` : '')
    + 'A failing test or a review does not authorize changing a protected file. Fix permitted implementation files. Put additional checks in a separate permitted file or run an ad hoc check, following the task scope.';
}
const safeFrozenPath = value => typeof value === "string" && value.length > 0 && value.length <= 4096
  && !/[\\\0:]/.test(value) && !path.posix.isAbsolute(value)
  && value.split("/").every(part => part && part !== "." && part !== ".." && part !== "__proto__");
const plainRecord = value => value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

// Only restore harness-owned contextBasis, never text emitted by the model.
// These checks bind a checkpoint to its task and constrain its shape/paths;
// they do not authenticate a film supplied by a caller who can forge evidence.
function restoreFrozenTests(snapshot, instruction) {
  if (snapshot == null || snapshot.instructionSha256 !== instructionHash(instruction)) return null;
  if (!plainRecord(snapshot) || snapshot.schema !== 1 || !Array.isArray(snapshot.existingTests)
      || snapshot.existingTests.length > 20000 || !snapshot.existingTests.every(safeFrozenPath)
      || new Set(snapshot.existingTests).size !== snapshot.existingTests.length
      || !plainRecord(snapshot.hashes)) throw Error("invalid same-task frozen-test checkpoint");
  const paths = new Set(snapshot.existingTests);
  if (Object.keys(snapshot.hashes).length !== paths.size || Object.entries(snapshot.hashes).some(([rel, hash]) =>
    !safeFrozenPath(rel) || !paths.has(rel) || typeof hash !== "string"
      || !/^(?:[a-f0-9]{64}|symlink:[a-f0-9]{64}|<deleted>|<outside>)$/.test(hash))) {
    throw Error("invalid same-task frozen-test checkpoint hashes");
  }
  return { existingTests: [...paths], hashes: { ...snapshot.hashes } };
}

// Resolve the instruction's class once, before any action. New tests do not
// join this set later. Reuse public test-path conventions, not fixture graders.
function existingTestPaths(workspace, directoryAliases) {
  const root = fs.realpathSync(workspace), found = new Set();let entries = 0;
  const inside = absolute => absolute === root || absolute.startsWith(`${root}${path.sep}`);
  const relative = absolute => path.relative(root, absolute).split(path.sep).join("/");
  function walk(directory, prefix, ancestors) {
    if (ancestors.size > 64) throw Error("existing-test snapshot exceeded its directory-depth bound");
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (isGeneratedPath(rel)) continue;
      if (++entries > 20_000) throw Error("existing-test snapshot exceeded its 20000-entry bound");
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(absolute, rel, new Set([...ancestors, absolute]));continue;
      }
      const testPath = isTestPath(rel);
      if (testPath && (entry.isFile() || entry.isSymbolicLink())) found.add(rel);
      if (!entry.isSymbolicLink()) continue;
      let canonical, stat;
      try { canonical = fs.realpathSync(absolute);if (!inside(canonical)) continue;stat = fs.statSync(canonical); }
      catch (error) { if (error.code === "ENOENT" || error.code === "ELOOP") continue;throw error; }
      if (testPath && stat.isFile()) found.add(relative(canonical));
      // A supplied test directory may itself be an in-workspace alias. Freeze
      // its existing members and canonical targets, not future child paths.
      if (stat.isDirectory() && isTestPath(`${rel}/_`)) {
        directoryAliases?.add(relative(canonical));
        if (!ancestors.has(canonical)) {
          found.add(rel);walk(canonical, rel, new Set([...ancestors, canonical]));
        }
      }
    }
  }
  walk(root, "", new Set([root]));
  // Include canonical targets of regular files reached through directory aliases.
  for (const rel of [...found]) {
    try { const canonical = fs.realpathSync(path.join(root, rel));if (inside(canonical) && fs.statSync(canonical).isFile()) found.add(relative(canonical)); }
    catch (error) { if (error.code !== "ENOENT" && error.code !== "ELOOP") throw error; }
  }
  return [...found].sort();
}

export function preservedTestPath(workspace) {
  const directories = new Set();
  const supplied = new Set(existingTestPaths(workspace, directories));
  const aliases = [...directories];
  return relative => isTestPath(relative) || isTestPath(relative + "/_") || supplied.has(relative)
    || aliases.some(dir => !dir || relative === dir || relative.startsWith(dir + "/"));
}

// Capture once at the operator's project boundary. A later worker must not
// promote tests produced by earlier workers into the supplied-test baseline.
// This object travels through the private controller mailbox, never model text.
export function captureInstructionScope(workspace, instruction) {
  const existingTests = existingTestPaths(workspace);
  return validateInstructionScope({ schema: 1, instruction,
    frozenTests: { schema: 1, instructionSha256: instructionHash(instruction), existingTests,
      hashes: immutableViolations.snapshot(workspace,
        { mode: "forbid", forbidden: [], existingTests }).hashes } });
}

export function validateInstructionScope(scope) {
  if (!plainRecord(scope) || scope.schema !== 1 || typeof scope.instruction !== "string"
      || scope.instruction.length > 100000) throw Error("invalid inherited instruction scope");
  const restored = restoreFrozenTests(scope.frozenTests, scope.instruction);
  if (!restored) throw Error("inherited instruction scope does not match its operator brief");
  return { schema: 1, instruction: scope.instruction,
    frozenTests: { schema: 1, instructionSha256: instructionHash(scope.instruction), ...restored } };
}

function scopeCheckpoint(scope, instruction, workspace) {
  const exceptions = new Set((extractImmutable(instruction).existingTestExceptions ?? []).map(name =>
    path.relative(path.resolve(workspace), path.resolve(workspace, name)).split(path.sep).join("/")));
  const existingTests = scope.frozenTests.existingTests.filter(rel => !exceptions.has(rel));
  return { schema: 1, instructionSha256: instructionHash(instruction), existingTests,
    hashes: Object.fromEntries(existingTests.map(rel => [rel, scope.frozenTests.hashes[rel]])) };
}

export function instructionPathPolicy(workspace, invariants) {
  const root = fs.realpathSync(path.resolve(workspace));
  const normalize = (name) => {
    const value = String(name ?? "").replace(/^\/app\//, "").replace(/^~\//, "");
    const absolute = path.resolve(root, value);
    return absolute === root || absolute.startsWith(`${root}${path.sep}`)
      ? path.relative(root, absolute).split(path.sep).join("/")
      : null;
  };
  const forbidden = (invariants?.forbidden ?? []).map(normalize).filter(Boolean);
  const editable = (invariants?.editable ?? []).map(normalize).filter(Boolean);
  const existingTests = new Set((invariants?.existingTests ?? []).map(normalize).filter(Boolean));
  const existingTestNodes = new Set(existingTests);
  for (const file of existingTests) {
    const parts = file.split("/");
    while (parts.length > 1) { parts.pop();existingTestNodes.add(parts.join("/")); }
  }
  const matches = (relative, named) => named.includes("/")
    ? relative === named
    : path.posix.basename(relative) === named;
  const policy = (name, { structural = true } = {}) => {
    const relative = normalize(name);
    if (relative === null) return "outside-workspace";
    const candidates = [relative];
    // Resolve existing symlink aliases as well as the path the action names.
    try {
      const real = fs.realpathSync(path.resolve(root, relative));
      const resolved = normalize(real);
      if (resolved !== null) candidates.push(resolved);
    } catch { /* a new path still has lexical authority */ }
    if (candidates.some((p) => forbidden.some((f) => matches(p, f)))) return "instruction-forbidden";
    if (candidates.some((p) => (structural ? existingTestNodes : existingTests).has(p))) return "instruction-forbidden";
    if (invariants?.mode === "exclusive" && !candidates.every((p) => editable.some((f) => matches(p, f)))) {
      return "instruction-forbidden";
    }
    return null;
  };
  policy.editable = editable;
  policy.forbidden = forbidden;
  policy.existingTests = [...existingTests];
  // Traverse otherwise ignored directories only when a concrete instruction
  // explicitly names a path within one. Ordinary caches remain out of scope.
  policy.includeGenerated = (rel) => [...forbidden, ...existingTests].some((f) => f === rel || f.startsWith(`${rel}/`));
  return policy;
}

export function composeInstructionGuards({ workspace, instruction, editGuard = null, shellScopeGuard = null,
  frozenTests = null, inheritedScope = null } = {}) {
  if (inheritedScope !== null) {
    const scope = validateInstructionScope(inheritedScope);
    // The milestone may add constraints, but cannot remove the operator's.
    const operator = composeInstructionGuards({ workspace, instruction: scope.instruction,
      editGuard, shellScopeGuard, frozenTests: scopeCheckpoint(scope, scope.instruction, workspace) });
    const worker = composeInstructionGuards({ workspace, instruction,
      editGuard: operator.editGuard, shellScopeGuard: operator.shellScopeGuard,
      frozenTests: frozenTests ?? scopeCheckpoint(scope, instruction, workspace) });
    return { ...worker, inheritedScope: scope,
      protectedExistingTests: [...new Set([...operator.protectedExistingTests, ...worker.protectedExistingTests])] };
  }
  let invariants = extractImmutable(instruction);
  if (invariants.mode === "none") return { invariants, editGuard, shellScopeGuard, protectedExistingTests: [] };
  let frozenTestCheckpoint = null;
  if (invariants.preserveExistingTests) {
    const restored = restoreFrozenTests(frozenTests, instruction);
    const exceptions = new Set((invariants.existingTestExceptions ?? []).map(name =>
      path.relative(path.resolve(workspace), path.resolve(workspace, name)).split(path.sep).join("/")));
    // An exception removes only this instruction's class constraint. Explicit
    // named prohibitions and caller-provided guards remain independently live.
    const paths = restored?.existingTests ?? existingTestPaths(workspace).filter(rel => !exceptions.has(rel));
    invariants = { ...invariants, existingTests: paths };
    const hashes = restored?.hashes ?? immutableViolations.snapshot(workspace,
      { mode: "forbid", forbidden: [], existingTests: paths }).hashes;
    frozenTestCheckpoint = { schema: 1, instructionSha256: instructionHash(instruction), existingTests: [...paths], hashes };
  }
  const root = fs.realpathSync(workspace);
  const protectedExistingTests = (invariants.existingTests ?? []).filter(relative => {
    try {
      const real = fs.realpathSync(path.join(root, relative));
      return real.startsWith(`${root}${path.sep}`) && fs.statSync(real).isFile();
    } catch (error) { if (error.code === "ENOENT" || error.code === "ELOOP") return false;throw error; }
  });
  const instructionGuard = instructionPathPolicy(workspace, invariants);
  const composedEdit = (relative) => instructionGuard(relative) || editGuard?.(relative) || null;
  Object.assign(composedEdit, editGuard ?? {}, { instruction: invariants, existingTests: instructionGuard.existingTests });
  // Protected children restore their parents safely. A second parent-removal
  // violation would otherwise delete those just-restored children again.
  const localShell = createPathScopeGuard(workspace, relative => instructionGuard(relative, { structural: false }), { includeGenerated: instructionGuard.includeGenerated });
  return {
    invariants, protectedExistingTests, frozenTestCheckpoint,
    editGuard: composedEdit,
    shellScopeGuard: shellScopeGuard ? composeShellGuards(localShell, shellScopeGuard) : localShell,
  };
}

function composeShellGuards(first, second) {
  return {
    capture() { return [first.capture(), second.capture()]; },
    rollback(snapshots) {
      // Both compare against their own pre-action snapshot. A restored overlap
      // is already clean for the second guard; no permitted write is restored.
      const results = [first.rollback(snapshots[0]), second.rollback(snapshots[1])];
      const unique = (field, key) => [...new Map(results.flatMap((r) => r[field]).map((item) => [key(item), item])).values()];
      return {
        clean: results.every((r) => r.clean),
        violations: unique("violations", (v) => v.path),
        restored: unique("restored", (p) => p),
        remaining: unique("remaining", (v) => v.path),
      };
    },
  };
}
