// user-settings.js — sticky chair preferences (~/.bantam/settings.json).
//
// Session toggles like :stream died with the session, so the operator had to
// re-type them every launch (hand-test, 2026-08-19). Toggling now persists;
// environment variables still override for scripted runs, and a missing or
// corrupt file is simply "no preferences" — never an error.
import fs from "node:fs";
import { bantamConfigDirectory } from "../config-directory.js";
import path from "node:path";
import { acquireExclusiveFileLock } from "../exclusive-file-lock.js";
import { writeJsonAtomic } from "../atomic-file.js";

export function settingsPath(home) {
  return path.join(bantamConfigDirectory(home), "settings.json");
}

export function loadUserSettings(file = settingsPath()) {
  try {
    const d = JSON.parse(fs.readFileSync(file, "utf8"));
    return d && typeof d === "object" && !Array.isArray(d) ? d : {};
  } catch { return {}; }
}

export function saveUserSetting(key, value, file = settingsPath()) {
  return saveUserSettings({ [key]: value }, file);
}

export function saveUserSettings(changes, file = settingsPath()) {
  let lock;
  try {
    if (fs.existsSync(file)) file = fs.realpathSync(file);
    lock = acquireExclusiveFileLock(file + ".lock", { kind: "user-settings", waitMs: 1500 });
    writeJsonAtomic(file, { ...loadUserSettings(file), ...changes });
    return true;
  } catch { return false; }
  finally { lock?.release(); }
}
