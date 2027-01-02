// Summarize facts the executor already recorded. Opening a path always goes
// through the workspace reader and shows its current contents.
import { editPaths } from "./edit-actions.js";

export function chatChanges(turns) {
  const files = new Map();
  function record(raw, removed = false) {
    if (
      typeof raw !== "string" ||
      raw.length > 1024 ||
      /[\\\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(raw)
    )
      return;
    const path = raw.replace(/^(?:\.\/)+/, "");
    if (!path || /^[a-z]:/i.test(path) || path.split("/").some((n) => !n || n.startsWith("."))) return;
    if (files.size < 200 || files.has(path)) files.set(path, { path, removed });
  }
  for (const turn of Array.isArray(turns) ? turns : []) {
    const action = turn?.parsedAction ?? turn?.action;
    if (
      turn?.editApplied === true &&
      action &&
      (action.a !== "write_batch" || Array.isArray(action.files)) &&
      (action.a !== "patch" || Array.isArray(action.edits))
    ) {
      for (const file of editPaths(action))
        record(file, action.a === "delete_file" || (action.a === "move_file" && action.from === file));
    }
    if (!turn?.shellScopeRollback && Array.isArray(turn?.shellChangedPaths)) {
      for (const file of turn.shellChangedPaths) record(file);
    }
  }
  return [...files.values()];
}
