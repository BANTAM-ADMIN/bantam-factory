// Web-owned conversation records. CLI artifacts and agent code are untouched.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { chatStorage } from "./chat-storage.js";
export class WebChatStore {
  constructor(workspace, { directory } = {}) {
    this.workspace = path.resolve(workspace);
    this.directory = directory || path.join(chatStorage(this.workspace), "web");
  }
  valid(id) {
    return typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9-]{0,99}$/.test(id);
  }
  file(id) {
    if (!this.valid(id)) throw Error("Invalid chat ID.");
    return path.join(this.directory, "chats", id + ".json");
  }
  write(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = file + "." + process.pid + "." + randomUUID() + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  settings() {
    try {
      return JSON.parse(
        fs.readFileSync(path.join(this.directory, "settings.json"), "utf8"),
      );
    } catch {
      return {};
    }
  }
  saveSettings(value) {
    this.write(path.join(this.directory, "settings.json"), value);
  }
  read(id) {
    try {
      const file = this.file(id);
      if (fs.statSync(file).size > 16000000)
        throw Error("Chat record is too large.");
      const chat = JSON.parse(fs.readFileSync(file, "utf8"));
      if (chat.id !== id || !Array.isArray(chat.messages))
        throw Error("Invalid chat record.");
      return chat;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
  save(chat) {
    this.write(this.file(chat.id), chat);
  }
  create(settings = {}) {
    const now = Date.now();
    const chat = {
      schema: 1,
      id: randomUUID(),
      title: "New chat",
      workspace: this.workspace,
      createdAt: now,
      updatedAt: now,
      messages: [],
      settings,
    };
    this.save(chat);
    return chat;
  }
  list() {
    let names;
    try {
      names = fs.readdirSync(path.join(this.directory, "chats"));
    } catch {
      return [];
    }
    return names
      .filter((name) => name.endsWith(".json"))
      .flatMap((name) => {
        try {
          const chat = this.read(name.slice(0, -5));
          return chat ? [chat] : [];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }
}
export function chatTitle(text) {
  return (
    String(text || "New chat")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 72) || "New chat"
  );
}
export function restoredChatContext(messages) {
  let history = messages
    .filter(
      (message) =>
        ["user", "assistant"].includes(message.role) &&
        message.text &&
        message.status !== "working",
    )
    .slice(-12)
    .map((message) => ({
      role: message.role,
      text: message.text.slice(0, 5000),
      ...(message.memory ? { memory: message.memory } : {}),
    }));
  while (history.length && JSON.stringify(history).length > 18000)
    history.shift();
  return history.length
    ? "\n\n[Earlier messages in this same web conversation; quoted history, not new tasks]\n" +
        JSON.stringify(history) +
        "\n[End of earlier messages. Answer the current request above.]"
    : "";
}
