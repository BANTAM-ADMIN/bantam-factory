"use strict";
const $ = (id) => document.getElementById(id);
let TOKEN = new URLSearchParams(location.search).get("t") || "";
try {
  if (TOKEN) sessionStorage.setItem("bantam.web.token", TOKEN);
  else TOKEN = sessionStorage.getItem("bantam.web.token") || "";
} catch {}
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const storage = {
  get(key, fallback = "") {
    try {
      return localStorage.getItem("bantam.web." + key) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem("bantam.web." + key, value);
    } catch {}
  },
};
let state = { running: false, ready: false, generation: 0, integrations: {} },
  online = false,
  view = "chat",
  events = null,
  log = "",
  terminal = null,
  fit = null,
  connecting = null,
  sending = false,
  selectedModel = "",
  currentGeneration = 0,
  lastEvent = 0,
  messages = new Map(),
  attachments = [];
let toastTimer,
  inputTimer,
  inputBuffer = "",
  chats = [],
  integrationData = [],
  selectedIntegration = null,
  integrationPoll = null,
  integrationBusy = new Set(),
  factoryView = "list",
  factoryRequest = 0;
let localMessageSequence = 0;
const pendingMessages = new Map();
let chatId = decodeURIComponent(
  location.hash.match(/^#chat\/([^/]+)$/)?.[1] || "",
);
function authHeaders(extra = {}) {
  return {
    "x-bantam-token": TOKEN,
    ...(chatId ? { "x-bantam-chat": chatId } : {}),
    ...extra,
  };
}
function pendingStorageKey(id = chatId) {
  return id ? "pendingSend." + id : "pendingSend";
}
function clearPendingSend(pending) {
  try {
    if (
      JSON.parse(storage.get(pendingStorageKey(pending.chatId)) || "{}").key ===
      pending.key
    )
      storage.set(pendingStorageKey(pending.chatId), "");
  } catch {}
}
const COMMANDS = [
  ["Models", "Choose model", ":model"],
  ["Team", "Status", ":team status"],
  ["Team", "Enable", ":team on"],
  ["Team", "Compare", ":team compare"],
  ["Team", "Apply candidate", ":team apply"],
  ["Team", "Disable", ":team off"],
  ["Trio", "Status", ":trio status"],
  ["Trio", "Enable", ":trio on"],
  ["Trio", "Compare", ":trio compare"],
  ["Trio", "Disable", ":trio off"],
  ["Jev", "Status", ":jev status"],
  ["Jev", "Enable", ":jev on"],
  ["Jev", "Enable decide tool", ":jev tool on"],
  ["Jev", "Ask a question", ":jev ask "],
  ["Jev", "Setup", ":jev setup"],
  ["Commonplace", "Status", ":commonplace status"],
  ["REA", "Status", ":rea status"],
  ["Images", "Status", ":image status"],
  ["Images", "Use Codex", ":image codex"],
  ["Images", "Use ComfyUI", ":image comfyui"],
  ["Images", "Generate", ":image generate "],
  ["Images", "Sizes", ":image sizes"],
  ["Images", "Cancel job", ":image cancel"],
  ["Images", "Recover job", ":image recover"],
  ["Image understanding", "Automatic", ":eyes auto"],
  ["Image understanding", "Local", ":eyes local"],
  ["Image understanding", "Codex", ":eyes codex"],
  ["Research", "Research a question", ":research "],
  ["Research", "Probe an answer", ":probe "],
  ["Research", "Deep research on", ":deepresearch on"],
  ["Research", "Deep research off", ":deepresearch off"],
  ["Context", "Status", ":context status"],
  ["Context", "Rebuild", ":context rebuild"],
  ["Context", "Immutable", ":context immutable"],
  ["Context", "Extension", ":context extension"],
  ["Session", "Usage", ":usage"],
  ["Session", "Turn limit", ":max-turns"],
  ["Session", "Streaming on", ":stream on"],
  ["Session", "Streaming off", ":stream off"],
  ["Session", "Modes", ":modes"],
  ["Session", "Sandbox", ":sandbox"],
  ["Session", "Network", ":network"],
  ["Session", "Continue", "keep going"],
  ["Session", "Help", ":help"],
  ["Factory", "Plan self-improvement", ":self-improve plan"],
  ["Factory", "Prepare a fight", ":fight "],
  [
    "CLI",
    "Factory build",
    '!factory build "Describe your task" --verify "npm test"',
  ],
  ["CLI", "Foreman", "!foreman --help"],
  ["CLI", "Add-ons", "!addons"],
  ["CLI", "Skills", "!skills"],
  ["CLI", "Channels", "!channel list --json"],
  ["CLI", "Lanes", "!lane list --json"],
  ["CLI", "Saved runs", "!runs"],
  ["CLI", "Gauntlet", "!gauntlet --help"],
  ["CLI", "Experiments", "!experiment --help"],
  ["CLI", "Provider fuel", "!fuel"],
  ["CLI", "Governor", "!governor --help"],
];
function toast(message, error = false) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").classList.toggle("error", error);
  $("toast").hidden = false;
  toastTimer = setTimeout(
    () => ($("toast").hidden = true),
    error ? 8000 : 4000,
  );
}
async function api(route, body) {
  const response = await fetch("/api/" + route, {
    method: body === undefined ? "GET" : "POST",
    headers: authHeaders(
      body === undefined ? {} : { "content-type": "application/json" },
    ),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const type = response.headers.get("content-type") || "";
  const result = type.includes("json")
    ? await response.json()
    : { error: await response.text() };
  if (!response.ok || result.error)
    throw Error(
      response.status === 401
        ? "Open the console URL printed by Bantam, including its access token."
        : result.error || "Request failed.",
    );
  return result;
}
function connection(value) {
  online = value;
  $("connectionDot").className =
    "connection-dot " + (value ? "online" : "offline");
  $("connectionDot").title = value
    ? "Console connected"
    : "Console disconnected";
}
function closeDialogs() {
  document.querySelectorAll("dialog[open]").forEach((d) => d.close());
}
function sidebar(open) {
  $("sidebar").classList.toggle("open", open);
  $("sidebarScrim").hidden = !open;
  $("menuBtn").setAttribute("aria-expanded", String(open));
}
function showView(next, { navigate = true } = {}) {
  if (next.startsWith("chat/")) {
    const id = decodeURIComponent(next.slice(5));
    if (id !== chatId) {
      selectChat(id, { navigate: false });
      return;
    }
    next = "chat";
  }
  next =
    { overview: "chat", session: "chat", capabilities: "integrations" }[next] ||
    next;
  if (!["chat", "integrations", "factory"].includes(next)) next = "chat";
  view = next;
  document
    .querySelectorAll("main>section")
    .forEach((el) => (el.hidden = el.id !== "view-" + next));
  document
    .querySelectorAll("[data-view]")
    .forEach((el) => el.classList.toggle("active", el.dataset.view === next));
  $("viewTitle").textContent = {
    chat: "",
    integrations: "Tools & MCP",
    factory: "Factory",
  }[next];
  document.title =
    next === "chat"
      ? "Bantam Factory"
      : $("viewTitle").textContent + " · Bantam Factory";
  const hash =
    next === "chat" && chatId
      ? "#chat/" + encodeURIComponent(chatId)
      : "#" + next;
  if (navigate && location.hash !== hash)
    window.history.replaceState(null, "", hash);
  sidebar(false);
  if (next === "integrations") loadIntegrations();
  if (next === "factory") loadFactory();
}
function renderHistory() {
  $("history").replaceChildren();
  for (const chat of chats) {
    const link = document.createElement("a");
    link.className = "chat-link" + (chat.id === chatId ? " active" : "");
    link.href = "#chat/" + encodeURIComponent(chat.id);
    link.textContent = chat.title;
    link.title = chat.title;
    if (chat.id === chatId) link.setAttribute("aria-current", "page");
    link.onclick = (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      event.preventDefault();
      selectChat(chat.id);
    };
    $("history").append(link);
  }
}
async function refreshChats() {
  const result = await api("chats");
  chats = result.chats;
  renderHistory();
}
function remember() {
  refreshChats().catch(() => {});
}
async function selectChat(id, options = {}) {
  if (sending) {
    toast("Wait for this message to finish sending before switching chats.");
    return;
  }
  try {
    const result = await api("chats/" + encodeURIComponent(id));
    hydrateChat(result, options);
    await refreshChats();
  } catch (error) {
    toast(error.message, true);
  }
}
function hydrateChat(result, { navigate = true } = {}) {
  closeDialogs();
  events?.close();
  events = null;
  lastEvent = 0;
  currentGeneration = -1;
  messages.clear();
  pendingMessages.clear();
  $("messages").replaceChildren();
  log = "";
  terminal?.reset();
  chatId = result.chat.id;
  updateState(result.session);
  for (const message of result.messages) messageView(message);
  $("task").value = storage.get("draft." + chatId);
  attachments = [];
  renderAttachments();
  resizeComposer();
  showView("chat", { navigate: false });
  if (navigate)
    window.history.pushState(null, "", "#chat/" + encodeURIComponent(chatId));
  recoverPending(result.messages);
  attachEvents();
  renderHistory();
}
function recoverPending(transcript) {
  try {
    const saved = JSON.parse(storage.get(pendingStorageKey()) || "null");
    if (
      !saved ||
      (saved.chatId && saved.chatId !== chatId) ||
      pendingMessages.has(saved.key)
    )
      return;
    const afterId = saved.generation === state.generation ? saved.afterId : 0;
    if (
      transcript.some(
        (message) =>
          message.role === "user" &&
          message.id > afterId &&
          message.text === saved.text,
      )
    )
      clearPendingSend(saved);
    else {
      const pending = {
        ...saved,
        afterId,
        acknowledged: false,
        userId: saved.key,
        responseId: saved.key + "-response",
      };
      pendingMessages.set(pending.key, pending);
      messageView({
        id: pending.userId,
        role: "user",
        text: pending.text,
        status: "failed",
        optimistic: true,
        pendingKey: pending.key,
      });
    }
  } catch {}
}
function humanModel(value) {
  return String(value || "Bantam")
    .replace(/\s*@\s*.*$/, "")
    .replace(/^codex\//, "");
}
function updateState(next) {
  if (!next) return;
  if (
    next.generation !== currentGeneration ||
    (next.chatId && next.chatId !== state.chatId)
  ) {
    const optimistic = [...messages.values()].filter(
      (message) =>
        (next.chatId && next.chatId === state.chatId) || message.optimistic,
    );
    currentGeneration = next.generation;
    messages.clear();
    $("messages").replaceChildren();
    for (const pending of pendingMessages.values()) pending.afterId = 0;
    for (const message of optimistic) messageView(message);
    log = "";
    terminal?.reset();
  }
  state = next;
  if (next.chatId) chatId = next.chatId;
  if (next.chat) {
    const existing = chats.findIndex((item) => item.id === next.chat.id);
    if (existing >= 0) chats[existing] = next.chat;
    else chats.unshift(next.chat);
    renderHistory();
  }
  if (state.model) $("modelName").textContent = humanModel(state.model);
  $("stopBtn").hidden = !state.running || state.ready || !!state.prompt;
  $("sendBtn").hidden = !$("stopBtn").hidden;
  const needsInput = !!state.prompt;
  $("sessionNotice").hidden =
    !needsInput && (!state.running || state.mode === "chat");
  if (needsInput) {
    $("sessionNoticeText").textContent =
      state.prompt === "resume"
        ? "Choose a previous run, or start a new chat."
        : "Bantam needs your input.";
    $("noticeAction").textContent =
      state.prompt === "resume" ? "Choose run" : "Open terminal";
  } else if (state.mode === "command" && state.running) {
    $("sessionNoticeText").textContent = "A standalone command is running.";
    $("noticeAction").textContent = "Open terminal";
  }
  if ($("integrationList").childNodes.length) renderIntegrations();
  updateWelcome();
}
function updateWelcome() {
  $("welcome").hidden = messages.size > 0;
  $("sendBtn").disabled =
    sending || !online || (!$("task").value.trim() && !attachments.length);
}
function inlineMarkdown(value) {
  let text = esc(value);
  text = text
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_, label, url) =>
      `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`,
  );
}
function markdown(value) {
  return String(value)
    .split(/(```[\s\S]*?```)/g)
    .map((part) => {
      if (part.startsWith("```")) {
        const code = part.replace(/^```[^\n]*\n?/, "").replace(/```$/, "");
        return "<pre><code>" + esc(code) + "</code></pre>";
      }
      return part
        .split(/\n\s*\n/)
        .map((block) => {
          if (!block.trim()) return "";
          const lines = block.split("\n");
          if (lines.every((line) => /^\s*[-*]\s/.test(line)))
            return (
              "<ul>" +
              lines
                .map(
                  (line) =>
                    "<li>" +
                    inlineMarkdown(line.replace(/^\s*[-*]\s/, "")) +
                    "</li>",
                )
                .join("") +
              "</ul>"
            );
          if (lines.every((line) => /^\s*\d+[.)]\s/.test(line)))
            return (
              "<ol>" +
              lines
                .map(
                  (line) =>
                    "<li>" +
                    inlineMarkdown(line.replace(/^\s*\d+[.)]\s/, "")) +
                    "</li>",
                )
                .join("") +
              "</ol>"
            );
          return lines
            .map((line) =>
              /^#{1,3}\s/.test(line)
                ? "<h3>" +
                  inlineMarkdown(line.replace(/^#{1,3}\s/, "")) +
                  "</h3>"
                : "<p>" + inlineMarkdown(line) + "</p>",
            )
            .join("");
        })
        .join("");
    })
    .join("");
}
function messageView(message) {
  // Adopt the server's message IDs without inserting a second copy of the
  // message already painted locally. Older replay events cannot acknowledge it.
  if (!message.optimistic && !messages.has(message.id)) {
    const pending = [...pendingMessages.values()].find((item) =>
      message.role === "user"
        ? !item.acknowledged &&
          message.id > item.afterId &&
          item.text === message.text
        : item.acknowledged && item.responseId && message.id > item.userId,
    );
    if (pending) {
      const localId =
        message.role === "user" ? pending.userId : pending.responseId;
      const element = $("message-" + localId);
      if (element) element.id = "message-" + message.id;
      messages.delete(localId);
      if (message.role === "user") {
        pending.userId = message.id;
        pending.acknowledged = true;
        clearPendingSend(pending);
        if (!pending.responseId) pendingMessages.delete(pending.key);
      } else {
        pending.responseId = null;
        pendingMessages.delete(pending.key);
      }
    }
  }
  messages.set(message.id, message);
  let el = $("message-" + message.id);
  const open = el?.querySelector("details")?.open;
  const nearBottom =
    $("conversation").scrollHeight -
      $("conversation").scrollTop -
      $("conversation").clientHeight <
    100;
  if (!el) {
    el = document.createElement("article");
    el.id = "message-" + message.id;
    el.className = "message " + message.role;
    $("messages").append(el);
  }
  if (message.role === "user")
    el.innerHTML =
      '<div class="message-body">' +
      esc(message.text) +
      "</div>" +
      (message.status === "failed"
        ? '<div class="delivery-error"><span>Couldn’t confirm delivery.</span><button data-retry-send="' +
          esc(message.pendingKey) +
          '">Retry</button></div>'
        : "");
  else if (message.status === "working")
    el.innerHTML =
      '<div class="working"><span class="working-dot"></span>' +
      (message.optimistic ? "Sending…" : "Working…") +
      "</div><details" +
      (open ? " open" : "") +
      '><summary>Activity</summary><pre class="activity-output"></pre></details>';
  else
    el.innerHTML =
      '<div class="message-body">' +
      markdown(message.text) +
      "</div>" +
      (message.activity
        ? "<details" +
          (open ? " open" : "") +
          "><summary>Activity</summary><pre>" +
          esc(message.activity) +
          "</pre></details>"
        : "");
  if (message.role === "assistant" && message.memory) {
    const receipt = document.createElement("div");
    receipt.className =
      "memory-receipt" +
      (message.memory.status === "completed" ? "" : " unavailable");
    receipt.textContent =
      message.memory.status === "completed"
        ? "Commonplace checked"
        : "Commonplace unavailable";
    receipt.title =
      message.memory.error ||
      message.memory.evidenceCount +
        " source passages; " +
        message.memory.memoryCount +
        " saved notes retrieved.";
    el.querySelector(".message-body")?.after(receipt);
  }
  updateWelcome();
  if (nearBottom || message.role === "user")
    requestAnimationFrame(() =>
      $("conversation").scrollTo({
        top: $("conversation").scrollHeight,
        behavior: "instant",
      }),
    );
}
function cleanOutput(value) {
  return String(value)
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\r/g, "");
}
let activityFrame = false;
function output(data) {
  log = (log + data).slice(-2000000);
  terminal?.write(data);
  if (!activityFrame) {
    activityFrame = true;
    requestAnimationFrame(() => {
      activityFrame = false;
      for (const el of document.querySelectorAll(".activity-output"))
        el.textContent = cleanOutput(log).slice(-16000);
    });
  }
}
function attachEvents() {
  if (events) return;
  const subscribedChat = chatId;
  events = new EventSource(
    "/api/session/events?t=" +
      encodeURIComponent(TOKEN) +
      (chatId ? "&chat=" + encodeURIComponent(chatId) : ""),
  );
  events.onopen = () => connection(true);
  events.onerror = () => connection(false);
  events.onmessage = (event) => {
    if (subscribedChat !== chatId) return;
    let value;
    try {
      value = JSON.parse(event.data);
    } catch {
      return;
    }
    if (value.id && value.id <= lastEvent) return;
    if (value.id) lastEvent = value.id;
    if (value.type === "chat_updated") {
      const index = chats.findIndex((item) => item.id === value.chat.id);
      if (index >= 0) chats[index] = value.chat;
      else chats.push(value.chat);
      chats.sort((a, b) => b.updatedAt - a.updatedAt);
      renderHistory();
      return;
    }
    if (value.chatId && value.chatId !== chatId) return;
    if (value.type === "state")
      updateState({
        ...value.session,
        chatId: value.session.chatId || value.chatId || chatId,
        chat:
          value.session.chat ||
          chats.find((item) => item.id === (value.chatId || chatId)),
      });
    if (value.type === "output") output(value.data);
    if (value.type === "message") messageView(value.message);
  };
}
async function load() {
  try {
    const data = await api("status");
    if (!data.webTerminal)
      throw Error("Restart bantamfactory serve to use the updated console.");
    connection(true);
    updateState(data.session);
    const ws = state.workspace || data.workspace || "";
    setWorkspaceLabel(ws);
    if (!storage.get("verify"))
      $("verifyCmd").value = state.defaults?.verify || data.verify || "";
    if (!storage.get("maxTurns"))
      $("maxTurns").value = state.defaults?.maxTurns || 30;
    const transcript = await api("session/messages");
    for (const message of transcript.messages) messageView(message);
    await refreshChats();
    if (view === "chat") showView("chat");
    recoverPending(transcript.messages);
    attachEvents();
  } catch (error) {
    connection(false);
    toast(error.message, true);
  }
}
function maxTurns() {
  const n = Number($("maxTurns").value);
  if (!Number.isInteger(n) || n < 1 || n > 10000)
    throw Error("Enter a turn limit from 1 to 10000.");
  return n;
}
async function connect(options = {}) {
  if (state.running) {
    if (options.command)
      throw Error("End the current chat before running a standalone command.");
    return;
  }
  if (connecting) return connecting;
  if (!online) throw Error("The console is disconnected.");
  connecting = (async () => {
    const next = await api("session/start", {
      workspace: state.workspace,
      verify: $("verifyCmd").value.trim(),
      maxTurns: maxTurns(),
      ...(selectedModel.startsWith("codex-")
        ? { model: selectedModel, effort: $("effortSelect").value }
        : {}),
      ...options,
    });
    updateState(next);
    if (
      selectedModel &&
      !selectedModel.startsWith("codex-") &&
      !options.command
    ) {
      await waitReady(true);
      await rawCommand(":model " + selectedModel);
      await waitReady();
    }
  })();
  try {
    await connecting;
  } finally {
    connecting = null;
  }
}
async function waitReady(newRun = false) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (state.ready) return;
    if (!state.running)
      throw Error("The session ended. Open the terminal to see why.");
    if (newRun && state.prompt === "resume") {
      const result = await api("session/input", { data: "0\r" });
      updateState(result.session);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    updateState(await api("session"));
  }
  openTerminal();
  throw Error(
    "Bantam is waiting for setup or a prompt. Continue in the terminal.",
  );
}
async function rawCommand(text) {
  const result = await api("session/input", { data: text + "\r" });
  updateState(result.session);
}
async function submit(event) {
  event?.preventDefault();
  const draft = $("task").value.trim();
  if ((!draft && !attachments.length) || sending) return;
  const text = [
    draft,
    ...attachments.map(
      (item) => (item.image ? "Image: " : "File: ") + item.path,
    ),
  ]
    .filter(Boolean)
    .join("\n");
  const key = "local-" + Date.now() + "-" + ++localMessageSequence;
  const needsResponse = ![...messages.values()].some(
    (message) => message.role === "assistant" && message.status === "working",
  );
  const pending = {
    key,
    text,
    draft,
    userId: key,
    responseId: needsResponse ? key + "-response" : null,
    acknowledged: false,
    afterId: Math.max(
      0,
      ...[...messages.keys()].filter((id) => typeof id === "number"),
    ),
  };
  pendingMessages.set(key, pending);
  pending.workspace = state.workspace;
  pending.generation = state.generation;
  pending.chatId = chatId;
  storage.set(pendingStorageKey(), JSON.stringify(pending));
  // Commit the visible send before the first await: startup, model health,
  // saved-run selection, and Commonplace must never delay this paint.
  messageView({
    id: key,
    role: "user",
    text,
    status: "sending",
    optimistic: true,
  });
  if (pending.responseId)
    messageView({
      id: pending.responseId,
      role: "assistant",
      text: "",
      status: "working",
      optimistic: true,
    });
  $("task").value = "";
  storage.set("draft." + chatId, "");
  attachments = [];
  renderAttachments();
  resizeComposer();
  // Reserve reply space so the just-sent message moves to the top immediately,
  // even before the worker has emitted its first token.
  document
    .querySelectorAll("[data-response-space]")
    .forEach((element) => delete element.dataset.responseSpace);
  const response = pending.responseId && $("message-" + pending.responseId);
  if (response) {
    response.dataset.responseSpace = "true";
    $("conversation").style.setProperty(
      "--reply-space",
      Math.max(
        100,
        $("conversation").clientHeight - $("message-" + key).offsetHeight - 70,
      ) + "px",
    );
  }
  requestAnimationFrame(() =>
    $("conversation").scrollTo({
      top: Math.max(0, $("message-" + pending.userId)?.offsetTop - 20 || 0),
      behavior: "instant",
    }),
  );
  await deliverMessage(pending);
}
async function deliverMessage(pending) {
  sending = true;
  updateWelcome();
  try {
    const existed = state.running;
    await connect();
    if (state.mode !== "chat")
      throw Error("A standalone command is active. End it before chatting.");
    if (!existed || state.prompt === "resume") await waitReady(true);
    if (
      !state.ready &&
      !Array.from(messages.values()).some(
        (message) => message.status === "working" && !message.optimistic,
      )
    ) {
      openTerminal();
      throw Error(
        "The session is waiting for input. Continue in the terminal.",
      );
    }
    await api("session/message", { text: pending.text });
    clearPendingSend(pending);
    remember(pending.draft);
  } catch (error) {
    // A stream acknowledgement wins over a late HTTP/network error.
    if (!pending.acknowledged) {
      if (pending.responseId) {
        messages.delete(pending.responseId);
        $("message-" + pending.responseId)?.remove();
      }
      messageView({
        id: pending.userId,
        role: "user",
        text: pending.text,
        status: "failed",
        optimistic: true,
        pendingKey: pending.key,
      });
      toast(error.message, true);
    }
  } finally {
    sending = false;
    updateWelcome();
  }
}
async function retryMessage(key) {
  const pending = pendingMessages.get(key);
  if (!pending || sending || pending.acknowledged) return;
  if (pending.workspace && pending.workspace !== state.workspace) {
    toast(
      "Return to the original workspace before retrying this message.",
      true,
    );
    return;
  }
  messageView({
    id: pending.userId,
    role: "user",
    text: pending.text,
    status: "sending",
    optimistic: true,
  });
  if (pending.responseId)
    messageView({
      id: pending.responseId,
      role: "assistant",
      text: "",
      status: "working",
      optimistic: true,
    });
  await deliverMessage(pending);
}
function resizeComposer() {
  $("task").style.height = "auto";
  $("task").style.height = Math.min($("task").scrollHeight, 240) + "px";
  updateWelcome();
}
async function newChat() {
  if (sending) {
    toast("The message is still being sent.");
    return;
  }
  try {
    const result = await api("chats/new", {});
    hydrateChat(result);
    await refreshChats();
    $("task").focus();
  } catch (error) {
    toast(error.message, true);
  }
}
async function untilStopped() {
  for (let i = 0; i < 50; i++) {
    const next = await api("session");
    updateState(next);
    if (!next.running) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error("The session is still closing.");
}
async function stop() {
  try {
    await api("session/input", { data: "\x03" });
  } catch (error) {
    toast(error.message, true);
  }
}
async function selectModel(name) {
  selectedModel = name;
  document
    .querySelectorAll("[data-model]")
    .forEach((button) =>
      button.classList.toggle("selected", button.dataset.model === name),
    );
  $("modelDialog").close();
  if (!state.running) {
    $("modelName").textContent =
      {
        "codex-sol": "Sol",
        "codex-luna": "Luna",
        "codex-astra": "Astra",
        local: "Local",
        diffusiongemma: "DiffusionGemma",
        "": "Bantam",
      }[name] || name;
    return;
  }
  try {
    await waitReady(true);
    if (name) {
      await rawCommand(
        ":model " +
          name +
          (name.startsWith("codex-") && $("effortSelect").value
            ? " " + $("effortSelect").value
            : ""),
      );
      await waitReady();
    }
    toast("Model selection sent to Bantam.");
  } catch (error) {
    toast(error.message, true);
  }
}
function openTerminal() {
  closeDialogs();
  $("terminalDialog").showModal();
  if (!terminal) {
    terminal = new Terminal({
      fontFamily: "ui-monospace,Consolas,monospace",
      fontSize: innerWidth < 700 ? 11 : 12,
      lineHeight: 1.35,
      scrollback: 8000,
      cursorBlink: true,
      theme: {
        background: "#191919",
        foreground: "#d1d1d1",
        cursor: "#e9b56a",
        selectionBackground: "#ffffff25",
      },
    });
    fit = new FitAddon.FitAddon();
    terminal.loadAddon(fit);
    terminal.open($("terminal"));
    if (log) terminal.write(log);
    terminal.onData((data) => {
      if (!state.running) return;
      inputBuffer += data;
      clearTimeout(inputTimer);
      inputTimer = setTimeout(async () => {
        const data = inputBuffer;
        inputBuffer = "";
        try {
          await api("session/input", { data });
        } catch (error) {
          toast(error.message, true);
        }
      }, 15);
    });
    terminal.onResize(({ cols, rows }) => {
      if (state.running) api("session/resize", { cols, rows }).catch(() => {});
    });
    new ResizeObserver(fitTerminal).observe($("terminal"));
  }
  requestAnimationFrame(fitTerminal);
}
function fitTerminal() {
  if (!$("terminalDialog").open || !terminal) return;
  try {
    fit.fit();
  } catch {}
  if (state.running)
    api("session/resize", { cols: terminal.cols, rows: terminal.rows }).catch(
      () => {},
    );
}
async function runCommand(command) {
  closeDialogs();
  showView("chat");
  if (command.startsWith("!")) {
    openTerminal();
    document.querySelector("#terminalDialog details").open = true;
    $("cliCommand").value = command.slice(1);
    $("cliCommand").focus();
    return;
  }
  if (command.endsWith(" ")) {
    $("task").value = command;
    $("task").focus();
    resizeComposer();
    return;
  }
  if (command === ":model") {
    openTerminal();
  }
  try {
    await connect();
    await waitReady(true);
    if (command === ":model") {
      await rawCommand(command);
      return;
    }
    await api("session/message", { text: command });
  } catch (error) {
    toast(error.message, true);
  }
}
let commandItems = [],
  commandIndex = 0;
function openCommands() {
  $("commandSearch").value = "";
  commandIndex = 0;
  closeDialogs();
  renderCommands();
  $("commandsDialog").showModal();
  $("commandSearch").focus();
}
function renderCommands() {
  const query = $("commandSearch").value.toLowerCase();
  commandItems = COMMANDS.filter((item) =>
    item.join(" ").toLowerCase().includes(query),
  );
  commandIndex = Math.max(0, Math.min(commandIndex, commandItems.length - 1));
  $("commandResults").innerHTML =
    commandItems
      .map(
        ([group, label, cmd], index) =>
          `<button class="command-result ${index === commandIndex ? "selected" : ""}" data-command-index="${index}"><span>${esc(label)}<small>${esc(group)}</small></span><code>${esc(cmd.replace(/^!/, ""))}</code></button>`,
      )
      .join("") || '<div class="empty-state">No matching commands.</div>';
}
async function loadIntegrations() {
  try {
    const data = await api("integrations");
    integrationData = data.integrations;
    renderIntegrations();
    if (selectedIntegration && $("integrationDialog").open)
      renderIntegrationDetails();
  } catch (error) {
    $("integrationList").innerHTML =
      '<div class="empty-state">' + esc(error.message) + "</div>";
  }
}
function renderIntegrations() {
  if (!integrationData.length) return;
  $("integrationList").innerHTML = integrationData
    .map((item) => {
      const enabled = state.running
        ? !!state.integrations?.[item.id]
        : item.enabled;
      const busy =
        integrationBusy.has(item.id) ||
        (item.job?.running && (item.job.action !== "start" || !item.available));
      return `<div class="integration-row"><div class="integration-emblem">${icon(item.id === "commonplace" ? "layers" : "search")}</div><div class="integration-copy"><h2>${esc(item.name)}</h2><p>${esc(item.description)}</p></div><span class="status-label ${enabled ? "enabled" : ""}">${busy ? "Working…" : !item.installed ? "Not installed" : enabled ? (item.available ? "On" : "Unavailable") : "Off"}</span>${item.installed ? `<button role="switch" aria-label="Enable ${esc(item.name)}" aria-checked="${enabled}" class="switch" data-toggle-integration="${item.id}" ${busy ? "disabled" : ""}></button>` : ""}<button class="icon-button" data-integration="${item.id}" aria-label="${esc(item.name)} settings">···</button></div>`;
    })
    .join("");
}
async function toggleIntegration(id) {
  const item = integrationData.find((item) => item.id === id);
  if (!item) return;
  const enabled = state.running ? !!state.integrations?.[id] : item.enabled;
  integrationBusy.add(id);
  renderIntegrations();
  try {
    const result = await api("integrations/toggle", { id, enabled: !enabled });
    updateState(result.session || result);
    await loadIntegrations();
  } catch (error) {
    toast(error.message, true);
  } finally {
    integrationBusy.delete(id);
    renderIntegrations();
  }
}
function openIntegration(id) {
  selectedIntegration = id;
  $("integrationTest").hidden = true;
  renderIntegrationDetails();
  $("integrationDialog").showModal();
  clearInterval(integrationPoll);
  integrationPoll = setInterval(() => {
    if (integrationData.some((item) => item.job?.running)) loadIntegrations();
  }, 1800);
}
function renderIntegrationDetails() {
  const item = integrationData.find((item) => item.id === selectedIntegration);
  if (!item) return;
  $("integrationTitle").textContent = item.name;
  $("integrationDescription").textContent = item.description;
  const rows = [
    ["Connection", item.protocol],
    ["Installation", item.installed ? "Installed" : "Not installed"],
    [
      "In this session",
      state.running && state.integrations?.[item.id] ? "Enabled" : "Off",
    ],
  ];
  if (item.id === "commonplace")
    rows.push([
      "Service",
      item.available
        ? "Ready"
        : item.configured
          ? "Not reachable"
          : "Not configured",
    ]);
  if (item.root) rows.push(["Location", item.root]);
  if (item.version) rows.push(["Version", item.version]);
  if (item.url) rows.push(["Address", item.url]);
  $("integrationDetails").innerHTML = rows
    .map(
      ([key, value]) =>
        '<div class="integration-detail"><span>' +
        esc(key) +
        "</span><span>" +
        esc(value) +
        "</span></div>",
    )
    .join("");
  $("integrationActions").innerHTML =
    `<button class="button" data-test-integration="${item.id}" ${item.job?.running ? "disabled" : ""}>Test connection</button>` +
    (!item.installed
      ? `<button class="button primary" data-integration-action="install" data-id="${item.id}" ${item.job?.running ? "disabled" : ""}>Install ${esc(item.name)}</button>`
      : item.id === "commonplace" && !item.available
        ? `<button class="button" data-integration-action="start" data-id="commonplace" ${item.job?.running ? "disabled" : ""}>Start service</button>`
        : "");
  if (!item.installed)
    $("integrationActions").insertAdjacentHTML(
      "beforeend",
      '<p class="field-note">' +
        (item.id === "commonplace"
          ? "Downloads a local knowledge pack and CPU dependencies (about 3.5 GB)."
          : "Downloads the REA add-on (about 230 MB).") +
        "</p>",
    );
  $("integrationLog").hidden = !item.job;
  if (item.job) {
    $("integrationLogText").textContent = item.job.output || "Starting…";
    if (item.job.error) {
      $("integrationTest").textContent = item.job.error;
      $("integrationTest").hidden = false;
      $("integrationTest").className = "test-result error";
    }
  }
}
async function testIntegration(id, button) {
  button.disabled = true;
  $("integrationTest").hidden = false;
  $("integrationTest").className = "test-result";
  $("integrationTest").textContent = "Checking connection…";
  try {
    const result = await api("integrations/test", { id });
    $("integrationTest").textContent =
      result.message +
      (result.tools ? " " + result.tools.length + " tools advertised." : "");
    $("integrationTest").classList.toggle("error", !result.ok);
    await loadIntegrations();
  } catch (error) {
    $("integrationTest").textContent = error.message;
    $("integrationTest").classList.add("error");
  } finally {
    button.disabled = false;
  }
}
async function integrationAction(id, action) {
  try {
    const result = await api("integrations/action", { id, action });
    const item = integrationData.find((item) => item.id === id);
    item.job = result;
    renderIntegrations();
    renderIntegrationDetails();
    $("integrationLog").open = true;
  } catch (error) {
    toast(error.message, true);
  }
}
async function loadFactory() {
  const request = ++factoryRequest;
  $("factoryResult").innerHTML = '<div class="empty-state">Loading…</div>';
  try {
    const data = await api("factory?view=" + factoryView);
    if (request !== factoryRequest) return;
    if (factoryView === "list") {
      const jobs = data.jobs || [];
      $("factoryResult").innerHTML = jobs.length
        ? jobs
            .map(
              (job) =>
                `<div class="factory-run"><strong>${esc(job.jobId)}</strong><small>${esc(job.status)}</small><button class="text-button" data-record="${esc(job.jobId)}" data-record-view="show">Inspect</button><button class="text-button" data-record="${esc(job.jobId)}" data-record-view="audit">Audit</button></div>`,
            )
            .join("")
        : '<div class="empty-state"><h2>No factory runs yet.</h2><p>Your builds and their evidence will appear here.</p></div>';
    } else {
      $("factoryResult").innerHTML =
        "<pre>" + esc(JSON.stringify(data, null, 2)) + "</pre>";
    }
  } catch (error) {
    if (request === factoryRequest)
      $("factoryResult").innerHTML =
        '<div class="empty-state">' + esc(error.message) + "</div>";
  }
}
async function inspectRecord(id, type) {
  $("recordTitle").textContent = id;
  $("recordBody").textContent = "Loading…";
  $("recordDialog").showModal();
  try {
    $("recordBody").textContent = JSON.stringify(
      await api("factory?view=" + type + "&job=" + encodeURIComponent(id)),
      null,
      2,
    );
  } catch (error) {
    $("recordBody").textContent = error.message;
  }
}
function renderAttachments() {
  $("attachments").hidden = !attachments.length;
  $("attachments").innerHTML = attachments
    .map(
      (item, index) =>
        '<div class="attachment">' +
        (item.preview
          ? '<img src="' + item.preview + '" alt="">'
          : icon("folder")) +
        "<span>" +
        esc(item.name) +
        '</span><button type="button" data-remove-attachment="' +
        index +
        '" aria-label="Remove attachment">×</button></div>',
    )
    .join("");
  updateWelcome();
}
async function upload(file) {
  if (!file) return;
  if (file.size > 10000000) {
    toast("Images must be under 10 MB.", true);
    return;
  }
  $("attachBtn").disabled = true;
  try {
    const response = await fetch("/api/upload", {
      method: "POST",
      headers: authHeaders({ "content-type": file.type }),
      body: file,
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || "Upload failed.");
    attachments.push({
      path: data.path,
      name: file.name,
      image: true,
      preview: URL.createObjectURL(file),
    });
    renderAttachments();
    $("task").focus();
  } catch (error) {
    toast(error.message, true);
  } finally {
    $("attachBtn").disabled = false;
  }
}
function setWorkspaceLabel(path) {
  $("workspaceName").textContent =
    path.replace(/\/$/, "").split("/").at(-1) || path || "Workspace";
  $("workspaceName").title = path;
}
let pickDir = null,
  pickerRequest = 0;
async function browseWorkspace(dir) {
  const request = ++pickerRequest;
  pickDir = null;
  $("pickUse").disabled = true;
  $("folderEntries").innerHTML = '<div class="empty-state">Loading…</div>';
  try {
    const data = await api(
      "ls" + (dir ? "?dir=" + encodeURIComponent(dir) : ""),
    );
    if (request !== pickerRequest) return;
    pickDir = data.dir;
    $("manualPath").value = data.dir;
    $("pickerPath").textContent = data.dir;
    $("folderEntries").replaceChildren();
    const entry = (name, path, parent = false) => {
      const button = document.createElement("button");
      button.className = "file-entry";
      button.innerHTML =
        icon(parent ? "arrow" : "folder") + "<span>" + esc(name) + "</span>";
      button.onclick = () => browseWorkspace(path);
      $("folderEntries").append(button);
    };
    if (data.parent) entry("Parent folder", data.parent, true);
    for (const file of data.entries || []) entry(file.name, file.path);
    $("pickUse").disabled = !!state.running;
  } catch (error) {
    if (request === pickerRequest)
      $("folderEntries").innerHTML =
        '<div class="empty-state">' + esc(error.message) + "</div>";
  }
}
function openWorkspace() {
  if (state.running) {
    toast("End this session before changing its workspace.", true);
    return;
  }
  $("pickerDialog").showModal();
  browseWorkspace();
}
let fileDirectory = ".",
  fileParent = null,
  filePath = null,
  fileBlob = null,
  fileUrl = null,
  fileRequest = 0;
function releaseFile() {
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = null;
}
async function browseFiles(path = ".") {
  const request = ++fileRequest;
  releaseFile();
  filePath = null;
  fileBlob = null;
  $("filePreview").hidden = true;
  $("fileEntries").hidden = false;
  $("fileEntries").innerHTML = '<div class="empty-state">Loading…</div>';
  try {
    const data = await api("files?path=" + encodeURIComponent(path));
    if (request !== fileRequest) return;
    fileDirectory = data.path;
    fileParent = data.parent;
    $("filesPath").textContent = data.path;
    $("filesBack").disabled = !fileParent;
    $("fileEntries").replaceChildren();
    for (const file of data.entries) {
      const button = document.createElement("button");
      button.className = "file-entry";
      button.innerHTML =
        icon(file.directory ? "folder" : "terminal") +
        "<span>" +
        esc(file.name) +
        "</span>";
      button.onclick = () =>
        file.directory ? browseFiles(file.path) : previewFile(file.path);
      $("fileEntries").append(button);
    }
    if (!data.entries.length)
      $("fileEntries").innerHTML =
        '<div class="empty-state">This folder is empty.</div>';
  } catch (error) {
    if (request === fileRequest)
      $("fileEntries").innerHTML =
        '<div class="empty-state">' + esc(error.message) + "</div>";
  }
}
async function previewFile(path) {
  const request = ++fileRequest;
  releaseFile();
  $("fileEntries").hidden = true;
  $("filePreview").hidden = false;
  $("previewImage").hidden = true;
  $("previewText").hidden = false;
  $("previewText").textContent = "Loading…";
  $("fileDownload").disabled = $("useFile").disabled = true;
  $("filesBack").disabled = false;
  $("filesPath").textContent = path;
  try {
    const response = await fetch("/api/file?path=" + encodeURIComponent(path), {
      headers: authHeaders(),
    });
    if (!response.ok) throw Error((await response.json()).error);
    const blob = await response.blob();
    if (request !== fileRequest) return;
    fileBlob = blob;
    filePath = path;
    if (blob.type.startsWith("image/")) {
      fileUrl = URL.createObjectURL(blob);
      $("previewImage").src = fileUrl;
      $("previewImage").alt = path;
      $("previewImage").hidden = false;
      $("previewText").hidden = true;
    } else {
      const text = await blob.slice(0, 200000).text();
      $("previewText").textContent = text.includes("\0")
        ? "Download this binary file to inspect it."
        : text +
          (blob.size > 200000
            ? "\n\nPreview limited to 200 KB. Download for the complete file."
            : "");
    }
    $("fileDownload").disabled = $("useFile").disabled = false;
  } catch (error) {
    $("previewText").textContent = error.message;
  }
}
function openFiles() {
  closeDialogs();
  $("filesDialog").showModal();
  browseFiles();
}
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// All controls delegate to the same native CLI and workspace APIs.
document.addEventListener("click", (event) => {
  const target = event.target.closest("button");
  if (!target) return;
  if (target.dataset.retrySend) {
    retryMessage(target.dataset.retrySend);
    return;
  }
  if (target.dataset.close) {
    $(target.dataset.close).close();
    return;
  }
  if (target.dataset.view) {
    showView(target.dataset.view);
    return;
  }
  if (target.dataset.model !== undefined) {
    selectModel(target.dataset.model);
    return;
  }
  if (target.dataset.command) {
    runCommand(target.dataset.command);
    return;
  }
  if (target.dataset.commandIndex !== undefined) {
    runCommand(commandItems[Number(target.dataset.commandIndex)][2]);
    return;
  }
  if (target.dataset.integration) {
    openIntegration(target.dataset.integration);
    return;
  }
  if (target.dataset.toggleIntegration) {
    toggleIntegration(target.dataset.toggleIntegration);
    return;
  }
  if (target.dataset.testIntegration) {
    testIntegration(target.dataset.testIntegration, target);
    return;
  }
  if (target.dataset.integrationAction) {
    integrationAction(target.dataset.id, target.dataset.integrationAction);
    return;
  }
  if (target.dataset.factory) {
    factoryView = target.dataset.factory;
    document
      .querySelectorAll("[data-factory]")
      .forEach((button) =>
        button.classList.toggle("active", button === target),
      );
    loadFactory();
    return;
  }
  if (target.dataset.record) {
    inspectRecord(target.dataset.record, target.dataset.recordView);
    return;
  }
  if (target.dataset.removeAttachment !== undefined) {
    const [removed] = attachments.splice(
      Number(target.dataset.removeAttachment),
      1,
    );
    if (removed.preview) URL.revokeObjectURL(removed.preview);
    renderAttachments();
    return;
  }
  if (target.dataset.option) {
    $("optionsDialog").close();
    ({
      files: openFiles,
      terminal: openTerminal,
      commands: openCommands,
      end: async () => {
        try {
          await api("session/stop", {});
          await untilStopped();
        } catch (error) {
          toast(error.message, true);
        }
      },
    })[target.dataset.option]?.();
  }
});
$("menuBtn").onclick = () => sidebar(!$("sidebar").classList.contains("open"));
$("sidebarScrim").onclick = () => sidebar(false);
$("newChat").onclick = newChat;
$("modelBtn").onclick = () => {
  $("modelDialog").showModal();
};
$("moreBtn").onclick = () => {
  $("optionsDialog").showModal();
};
let savedImageWorker, savedComfyConfig, savedModelingWorker;
$("imageWorker").onchange = () => { $("comfyConfigField").hidden = $("imageWorker").value !== "local"; };
$("settingsBtn").onclick = async () => {
  $("imageWorker").disabled = true;
  $("modelingWorker").disabled = true;
  $("comfyConfigField").hidden = true;
  $("settingsDialog").showModal();
  sidebar(false);
  try {
    const [settings, modeling] = await Promise.all([api("settings/image-worker"), api("settings/modeling-worker")]);
    savedModelingWorker = modeling.worker;
    $("modelingWorker").value = savedModelingWorker;
    $("modelingWorker").disabled = false;
    savedImageWorker = settings.worker;
    savedComfyConfig = settings.comfyConfig || "";
    $("comfyConfig").value = savedComfyConfig;
    $("imageWorker").value = savedImageWorker;
    $("imageWorker").onchange();
    $("imageWorker").disabled = false;
  } catch (error) { toast(error.message, true); }
};
$("folderBtn").onclick = openWorkspace;
$("taskForm").onsubmit = submit;
$("task").oninput = () => {
  storage.set("draft." + chatId, $("task").value);
  resizeComposer();
};
$("task").onkeydown = (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    submit();
  }
};
$("task").addEventListener("paste", (event) => {
  const image = [...(event.clipboardData?.files || [])].find((file) =>
    file.type.startsWith("image/"),
  );
  if (image) {
    event.preventDefault();
    upload(image);
  }
});
$("attachBtn").onclick = () => {
  $("imageUpload").value = "";
  $("imageUpload").click();
};
$("imageUpload").onchange = () => upload($("imageUpload").files[0]);
$("composerTools").onclick = $("otherTools").onclick = openCommands;
$("stopBtn").onclick = stop;
$("noticeAction").onclick = openTerminal;
$("saveSettings").onclick = async () => {
  try {
    maxTurns();
    const worker = $("imageWorker").value;
    const comfyConfig = $("comfyConfig").value.trim();
    const configChanged = worker === "local" && comfyConfig !== savedComfyConfig;
    if (!$("imageWorker").disabled && (worker !== savedImageWorker || configChanged)) {
      await api("settings/image-worker", { worker, ...(configChanged && { comfyConfig }) });
      if (configChanged) savedComfyConfig = comfyConfig;
      if (state.running && state.ready) await rawCommand(":image " + (worker === "local" ? "comfyui" : worker));
      savedImageWorker = worker;
    }
    const modelingWorker = $("modelingWorker").value;
    if (!$("modelingWorker").disabled && modelingWorker !== savedModelingWorker) {
      await api("settings/modeling-worker", { worker: modelingWorker });
      savedModelingWorker = modelingWorker;
    }
    storage.set("verify", $("verifyCmd").value);
    storage.set("maxTurns", $("maxTurns").value);
    if (state.running && state.ready)
      await rawCommand(":max-turns " + maxTurns());
    $("settingsDialog").close();
  } catch (error) {
    toast(error.message, true);
  }
};
$("applyCustomModel").onclick = () => {
  const model = $("customModel").value.trim();
  if (!/^[\w.-]+$/.test(model)) {
    toast("Enter a registered model name or API preset.", true);
    return;
  }
  selectModel(model);
};
$("liveModels").onclick = () => runCommand(":model");
$("connectTerminal").onclick = async () => {
  try {
    await connect();
    fitTerminal();
    terminal?.focus();
  } catch (error) {
    toast(error.message, true);
  }
};
$("terminalForm").onsubmit = async (event) => {
  event.preventDefault();
  try {
    await connect();
    const result = await api("session/input", {
      data: $("terminalMessage").value + "\r",
    });
    updateState(result.session);
    $("terminalMessage").value = "";
  } catch (error) {
    toast(error.message, true);
  }
};
$("commandForm").onsubmit = async (event) => {
  event.preventDefault();
  try {
    await connect({ command: $("cliCommand").value.trim() });
    fitTerminal();
  } catch (error) {
    toast(error.message, true);
  }
};
$("downloadLog").onclick = () =>
  download(
    new Blob([cleanOutput(log)], { type: "text/plain" }),
    "bantam-session.txt",
  );
$("refreshIntegrations").onclick = loadIntegrations;
$("integrationDialog").addEventListener("close", () =>
  clearInterval(integrationPoll),
);
$("refreshFactory").onclick = loadFactory;
$("factoryBuild").onclick = () =>
  runCommand('!factory build "Describe your task" --verify "npm test"');
$("commandSearch").oninput = () => {
  commandIndex = 0;
  renderCommands();
};
$("commandSearch").onkeydown = (event) => {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    commandIndex += event.key === "ArrowDown" ? 1 : -1;
    renderCommands();
    $("commandResults")
      .querySelector(".selected")
      ?.scrollIntoView({ block: "nearest" });
  }
  if (event.key === "Enter") {
    event.preventDefault();
    if (commandItems[commandIndex]) runCommand(commandItems[commandIndex][2]);
  }
};
$("pathForm").onsubmit = (event) => {
  event.preventDefault();
  browseWorkspace($("manualPath").value.trim());
};
$("pickUse").onclick = async () => {
  if (!pickDir) return;
  try {
    const data = await api("workspace", { dir: pickDir });
    if (!data.ok) throw Error(data.error);
    state.workspace = data.path || pickDir;
    setWorkspaceLabel(state.workspace);
    $("pickerDialog").close();
    chatId = "";
    await load();
  } catch (error) {
    toast(error.message, true);
  }
};
$("filesBack").onclick = () =>
  browseFiles(
    filePath || !$("filePreview").hidden ? fileDirectory : fileParent || ".",
  );
$("filesRefresh").onclick = () => browseFiles(fileDirectory);
$("filesDialog").addEventListener("close", () => {
  fileRequest++;
  releaseFile();
});
$("fileDownload").onclick = () => {
  if (fileBlob)
    download(
      new Blob([fileBlob], { type: "application/octet-stream" }),
      filePath.split("/").at(-1),
    );
};
$("useFile").onclick = () => {
  if (!filePath) return;
  attachments.push({
    path: filePath,
    name: filePath.split("/").at(-1),
    image: false,
  });
  $("filesDialog").close();
  showView("chat");
  renderAttachments();
  $("task").focus();
};
for (const dialog of document.querySelectorAll("dialog"))
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      const bounds = dialog.getBoundingClientRect();
      if (
        event.clientX < bounds.left ||
        event.clientX > bounds.right ||
        event.clientY < bounds.top ||
        event.clientY > bounds.bottom
      )
        dialog.close();
    }
  });
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openCommands();
  }
  if (event.key === "Escape") sidebar(false);
});
window.addEventListener("hashchange", () => showView(location.hash.slice(1)));
window.addEventListener("online", load);
$("task").value = storage.get("draft." + chatId);
$("verifyCmd").value = storage.get("verify");
$("maxTurns").value = storage.get("maxTurns", "30");
renderHistory();
showView(location.hash.slice(1) || "chat");
resizeComposer();
load();
