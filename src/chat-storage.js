import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

// A project can have a read-only checkout or a clean working tree. Keep
// per-request evidence in either location. No history is moved or deleted.
export function chatStorage(workspace, location = process.env.BANTAM_CHAT_STORAGE) {
  const root = path.resolve(workspace);
  if (!location || location === "project") return path.join(root, ".bantam");
  if (location !== "home") throw Error("Chat storage must be home or project.");
  const key = createHash("sha256").update(fs.realpathSync(root)).digest("hex");
  return path.join(os.homedir(), ".bantam", "projects", key);
}

export function prepareChatStorage(workspace) {
  const storage = chatStorage(workspace);
  if (process.env.BANTAM_CHAT_STORAGE === "home")
    fs.mkdirSync(storage, { recursive: true, mode: 0o700 });
  return storage;
}
