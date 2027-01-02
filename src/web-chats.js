// One retained CLI process per conversation, with independent transcripts and
// workspace-wide edit exclusivity. Switching a link never merges CLI histories.
import path from "node:path";
import { parseArgs } from "./cli-args.js";
import { createWebSession } from "./web-session.js";
import { WebChatStore, chatTitle } from "./web-chat-store.js";
export function createWebChats({
  argv = process.argv.slice(2),
  directory,
  createSession = createWebSession,
  ...sessionOptions
} = {}) {
  const launch = parseArgs(argv);
  const environment = sessionOptions.environment || process.env;
  let workspace = path.resolve(
    typeof launch.workspace === "string" ? launch.workspace : ".",
  );
  let store = new WebChatStore(workspace, { directory }),
    settings = store.settings();
  settings.integrations = {
    commonplace: launch["no-commonplace"]
      ? false
      : launch.commonplace === true
        ? true
        : (settings.integrations?.commonplace ??
          environment.BANTAM_COMMONPLACE === "1"),
    rea:
      launch.rea === true
        ? true
        : (settings.integrations?.rea ?? environment.BANTAM_REA_MCP === "1"),
  };
  let entries = new Map(
    store.list().map((record) => [record.id, { record, session: null }]),
  );
  let active = entries.has(settings.activeChatId)
    ? settings.activeChatId
    : entries.keys().next().value;
  const listeners = new Set();
  let sequence = 0,
    records = [],
    bytes = 0;
  const publish = (event) => {
    const value = { ...event, id: ++sequence };
    records.push(value);
    bytes += Buffer.byteLength(JSON.stringify(value));
    while (bytes > 2000000 && records.length > 1)
      bytes -= Buffer.byteLength(JSON.stringify(records.shift()));
    for (const listener of listeners) listener(value);
  };
  const metadata = (entry) => ({
    id: entry.record.id,
    title: entry.record.title,
    messageCount: entry.record.messages.length,
    workspace: entry.record.workspace,
    createdAt: entry.record.createdAt,
    updatedAt: entry.record.updatedAt,
    running: !!entry.session?.snapshot().running,
    busy:
      !!entry.session?.snapshot().running && !entry.session.snapshot().ready,
  });
  const saveSettings = () =>
    store.saveSettings({ ...settings, activeChatId: active });
  function create(fromId = active) {
    const current = entries.get(fromId);
    if (
      current &&
      !current.record.messages.length &&
      (!current.session?.snapshot().running || current.session.snapshot().ready)
    )
      return current;
    const record = store.create();
    const entry = { record, session: null };
    entries.set(record.id, entry);
    active = record.id;
    saveSettings();
    publish({ type: "chat_updated", chat: metadata(entry) });
    return entry;
  }
  if (!active) create();
  const entryFor = (id) => {
    const entry = entries.get(id || active);
    if (!entry) throw Error("Chat not found.");
    return entry;
  };
  function otherBusy(entry) {
    return [...entries.values()].some(
      (other) =>
        other !== entry &&
        other.session?.snapshot().running &&
        !other.session.snapshot().ready,
    );
  }
  function sessionFor(entry) {
    if (entry.session) return entry.session;
    const session = createSession({ argv, ...sessionOptions });
    entry.session = session;
    if (entry.record.messages.length)
      session.restoreMessages?.(entry.record.messages);
    session.subscribe((event) => {
      if (event.type === "message") {
        const transcript = new Map(
          entry.record.messages.map((message) => [message.id, message]),
        );
        for (const message of session.messages())
          transcript.set(message.id, message);
        entry.record.messages = [...transcript.values()].sort(
          (a, b) => a.id - b.id,
        );
        entry.record.updatedAt = Date.now();
        if (
          entry.record.title === "New chat" &&
          event.message.role === "user" &&
          !event.message.text.startsWith(":")
        )
          entry.record.title = chatTitle(event.message.text);
        store.save(entry.record);
        publish({ type: "chat_updated", chat: metadata(entry) });
      }
      publish({
        ...event,
        ...(event.type === "state"
          ? {
              session: {
                ...event.session,
                chatId: entry.record.id,
                chat: metadata(entry),
                desiredIntegrations: { ...settings.integrations },
              },
            }
          : {}),
        id: undefined,
        chatId: entry.record.id,
      });
    });
    return session;
  }
  function scoped(id) {
    const entry = entryFor(id);
    return {
      snapshot: () => ({
        ...(entry.session?.snapshot() || {
          running: false,
          ready: false,
          prompt: null,
          workspace: entry.record.workspace,
          generation: 0,
          model: entry.record.model || null,
          mode: "chat",
          defaults: {
            maxTurns: Number(launch["max-turns"]) || 30,
            verify: typeof launch.verify === "string" ? launch.verify : "",
          },
        }),
        chatId: entry.record.id,
        chat: metadata(entry),
        integrations: entry.session?.snapshot().running
          ? entry.session.snapshot().integrations
          : { ...settings.integrations },
        desiredIntegrations: { ...settings.integrations },
      }),
      messages: () => entry.record.messages.map((message) => ({ ...message })),
      start(options = {}) {
        if (otherBusy(entry))
          throw Error(
            "Another chat is working in this workspace. Wait for it to finish before starting a second worker.",
          );
        const worker = sessionFor(entry);
        if (!worker.snapshot().running && entry.record.messages.length)
          worker.restoreMessages?.(entry.record.messages);
        entry.record.settings = {
          ...entry.record.settings,
          ...Object.fromEntries(
            ["model", "effort", "verify", "maxTurns"]
              .filter((key) => options[key] !== undefined)
              .map((key) => [key, options[key]]),
          ),
        };
        store.save(entry.record);
        return {
          ...worker.start({
            ...entry.record.settings,
            ...options,
            workspace: entry.record.workspace,
            integrations: { ...settings.integrations },
          }),
          chatId: entry.record.id,
          chat: metadata(entry),
        };
      },
      message(text) {
        if (otherBusy(entry))
          throw Error("Another chat is working in this workspace.");
        return sessionFor(entry).message(text);
      },
      input: (data) => sessionFor(entry).input(data),
      resize: (cols, rows) => entry.session?.resize(cols, rows),
      close: () => entry.session?.close(),
      subscribe(listener, after = 0) {
        const filtered = (event) => {
          if (event.type === "chat_updated" || event.chatId === entry.record.id)
            listener(event);
        };
        for (const record of records) if (record.id > after) filtered(record);
        listeners.add(filtered);
        return () => listeners.delete(filtered);
      },
      inspectFactory: (view, job) =>
        sessionFor(entry).inspectFactory(view, job),
      async setIntegration(name, enabled) {
        if (
          !["commonplace", "rea"].includes(name) ||
          typeof enabled !== "boolean"
        )
          throw Error("Invalid integration setting.");
        const worker = entry.session;
        if (worker?.snapshot().running) {
          if (!worker.snapshot().ready)
            throw Error(
              "Wait for this chat to finish its current task before changing tools.",
            );
          worker.input(":" + name + " " + (enabled ? "on" : "off") + "\r");
          const deadline = Date.now() + 10000;
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            const current = worker.snapshot();
            if (current.ready) {
              if (current.integrations[name] !== enabled)
                throw Error("The CLI did not confirm the integration change.");
              break;
            }
            if (!current.running)
              throw Error(
                "The CLI session ended before confirming the change.",
              );
          }
          if (!worker.snapshot().ready)
            throw Error("The CLI has not confirmed the integration change.");
        }
        settings.integrations[name] = enabled;
        saveSettings();
        publish({
          type: "state",
          session: this.snapshot(),
          chatId: entry.record.id,
        });
        return this.snapshot();
      },
      desiredIntegrations: () => ({ ...settings.integrations }),
      setWorkspace(dir) {
        if (
          [...entries.values()].some((item) => item.session?.snapshot().running)
        )
          throw Error("End open CLI sessions before changing workspace.");
        workspace = path.resolve(dir);
        store = new WebChatStore(workspace);
        settings = store.settings();
        settings.integrations ??= { commonplace: false, rea: false };
        entries = new Map(
          store.list().map((record) => [record.id, { record, session: null }]),
        );
        active = entries.keys().next().value;
        if (!active) create();
      },
    };
  }
  return {
    forChat: scoped,
    listChats: () =>
      [...entries.values()]
        .sort((a, b) => b.record.updatedAt - a.record.updatedAt)
        .map(metadata),
    createChat(fromId) {
      const entry = create(fromId);
      return {
        chat: metadata(entry),
        session: scoped(entry.record.id).snapshot(),
        messages: scoped(entry.record.id).messages(),
      };
    },
    readChat(id) {
      const entry = entryFor(id);
      active = entry.record.id;
      saveSettings();
      return {
        chat: metadata(entry),
        session: scoped(id).snapshot(),
        messages: scoped(id).messages(),
      };
    },
    snapshot: () => scoped(active).snapshot(),
    messages: () => scoped(active).messages(),
    start: (options) => scoped(active).start(options),
    message: (text) => scoped(active).message(text),
    input: (data) => scoped(active).input(data),
    resize: (cols, rows) => scoped(active).resize(cols, rows),
    subscribe: (listener, after) => scoped(active).subscribe(listener, after),
    inspectFactory: (view, job) => scoped(active).inspectFactory(view, job),
    setWorkspace: (dir) => scoped(active).setWorkspace(dir),
    close() {
      for (const entry of entries.values()) entry.session?.close();
    },
  };
}
