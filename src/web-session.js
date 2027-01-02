// Browser-only adapter: run the existing CLI in a real terminal, without changing
// its agent, commands, configuration, prompts, or persistence behavior.
import { spawn, execFile } from "node:child_process";
import { promisify, stripVTControlCharacters } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { parseArgs } from "./cli-args.js";
import { canonicalWebAnswer, cleanWebOutput } from "./web-conversation.js";
import { restoredChatContext } from "./web-chat-store.js";
import { resolveWebCommonplace } from "./web-commonplace.js";

const execFileAsync = promisify(execFile);
const CLI = fileURLToPath(new URL("../bin/bantam.js", import.meta.url));
const TRANSPORT = fileURLToPath(new URL("./web-terminal.py", import.meta.url));
const FORWARD = new Set([
  "endpoint",
  "profile",
  "temperature",
  "act-temperature",
  "top-p",
  "top-k",
  "think",
  "api-url",
  "api-key",
  "api-dialect",
  "model",
  "codex",
  "codex-effort",
  "effort",
  "deepseek",
  "codex-thread-mode",
  "codex-prompt-mode",
  "codex-rebase-every",
  "codex-rebase-min-savings",
  "no-ground",
  "no-autoverify",
  "max-turns",
  "commonplace",
  "no-commonplace",
  "rea",
  "commonplace-url",
  "commonplace-token-file",
  "context-mode",
  "context-window",
  "max-output-tokens",
  "no-pregate",
  "models",
  "factory-home",
  "skills",
  "no-skills",
  "lang",
  "plan",
  "no-edit",
  "analysis",
  "usage",
  "no-usage",
  "shell-network",
  "allow-installs",
  "dangerously-allow-net",
  "chat-transport",
  "immutable-history",
  "recompute",
]);
const COMMANDS = new Set([
  "factory",
  "foreman",
  "cards",
  "models",
  "jev",
  "commonplace",
  "addons",
  "doctor",
  "skills",
  "facts",
  "runs",
  "runlens",
  "compare",
  "fight",
  "bench",
  "eval",
  "analyze",
  "self-improve",
  "governor",
  "supervise",
  "exec",
  "run",
  "health",
  "setup",
  "state",
  "channel",
  "lane",
  "audit-replay",
  "replay-ab",
  "replay-mine",
  "audit-run",
  "experiment",
  "gauntlet",
  "trio",
  "delegate",
  "collaborate",
  "hypothesize",
  "escalate",
  "forecast",
  "replay",
  "diagnose",
  "strut",
  "roost",
  "morning",
  "fuel",
  "loadouts",
  "loadout",
  "swap",
  "solo",
  "crew",
  "max",
  "solomax",
  "duo",
  "crewmtp",
  "chat-transport",
  "mcp",
  "chat",
  "serve",
  "--help",
]);

/** Parse argument quoting only. Shell substitutions and operators are never executed. */
export function splitWebCommand(text) {
  const out = [];
  let word = "",
    quote = null,
    escaped = false,
    started = false;
  for (const char of text) {
    if (escaped) {
      word += char;
      escaped = false;
      started = true;
    } else if (char === "\\" && quote !== "'") {
      escaped = true;
      started = true;
    } else if (quote) {
      if (char === quote) quote = null;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) {
        out.push(word);
        word = "";
        started = false;
      }
    } else {
      word += char;
      started = true;
    }
  }
  if (escaped || quote)
    throw new Error("Close the quote or trailing escape in your command.");
  if (started) out.push(word);
  if (/^(bantam|bantamfactory)$/.test(out[0])) out.shift();
  if (!COMMANDS.has(out[0]))
    throw new Error(
      "Choose a BANTAM command, such as factory, models, jev, or addons.",
    );
  return out;
}

export function createWebSession({
  argv = process.argv.slice(2),
  spawnProcess = spawn,
  cli = CLI,
  transport = TRANSPORT,
  environment = process.env,
} = {}) {
  const launch = parseArgs(argv);
  let workspace = path.resolve(
    typeof launch.workspace === "string" ? launch.workspace : ".",
  );
  let child = null,
    generation = 0,
    sequence = 0,
    bytes = 0,
    records = [],
    stoppedAt = null;
  let startedAt = null,
    exitCode = null,
    mode = "chat",
    model = typeof launch.model === "string" ? launch.model : null,
    closing = false,
    ready = false,
    prompt = null,
    tail = "";
  const listeners = new Set();
  let messages = [],
    nextMessage = 0,
    exchange = null;
  let restoring = false,
    restoreContext = "";
  let integrations = {
    commonplace:
      launch.commonplace === true || process.env.BANTAM_COMMONPLACE === "1",
    rea: launch.rea === true || process.env.BANTAM_REA_MCP === "1",
  };
  const publish = (event) => {
    const record = { ...event, id: ++sequence };
    records.push(record);
    bytes += Buffer.byteLength(JSON.stringify(record));
    while (bytes > 2_000_000 && records.length > 1)
      bytes -= Buffer.byteLength(JSON.stringify(records.shift()));
    for (const listener of listeners) listener(record);
  };
  const defaults = {
    maxTurns: Number(launch["max-turns"]) || 30,
    verify: typeof launch.verify === "string" ? launch.verify : "",
  };
  const snapshot = () => ({
    running: !!child,
    ready,
    prompt,
    workspace,
    startedAt,
    stoppedAt,
    exitCode,
    mode,
    model,
    generation,
    sequence,
    defaults,
    integrations: { ...integrations },
  });
  const updateMessage = (message) =>
    publish({ type: "message", message: { ...message } });
  const finishExchange = async (status = "done") => {
    if (!exchange) return;
    const current = exchange;
    exchange = null;
    const answer = await canonicalWebAnswer(
      current.workspace,
      current.request,
      current.since,
    );
    if (current.generation !== generation) return;
    current.message.text =
      answer?.text ||
      cleanWebOutput(current.output, current.request) ||
      (status === "stopped" ? "The session ended." : "Done.");
    current.message.status = answer?.status || status;
    if (answer?.metrics) current.message.metrics = answer.metrics;
    if (answer?.files) current.message.files = answer.files;
    if (Number.isFinite(current.firstDraftMs)) {
      current.message.timing = {
        firstDraftMs: current.firstDraftMs,
        replyMs: Math.round(performance.now() - current.submittedAt),
      };
    }
    if (answer?.memory) current.message.memory = answer.memory;
    current.message.activity = cleanWebOutput(
      current.output,
      current.request,
    ).slice(-32000);
    updateMessage(current.message);
  };
  const assertWorkspace = (dir) => {
    if (dir === "~" || dir.startsWith("~/")) dir = os.homedir() + dir.slice(1);
    const target = path.resolve(workspace, dir);
    if (!fs.statSync(target).isDirectory())
      throw new Error("Workspace must be a directory.");
    return target;
  };
  const write = (message) => {
    if (!child || closing || !child.stdin.writable)
      throw new Error("Start a session first.");
    if (child.stdin.writableLength > 256_000)
      throw new Error("Terminal input is busy. Try again shortly.");
    child.stdin.write(JSON.stringify(message) + "\n");
  };
  return {
    snapshot,
    messages: () => messages.map((message) => ({ ...message })),
    restoreMessages(saved) {
      if (child) throw Error("Cannot replace a running conversation.");
      messages = saved.map((message) => ({
        ...message,
        ...(message.status === "working"
          ? {
              status: "stopped",
              text:
                message.text ||
                "This request was interrupted when its session ended.",
            }
          : {}),
      }));
      nextMessage = Math.max(
        nextMessage,
        0,
        ...messages.map((message) => Number(message.id) || 0),
      );
      restoreContext = restoredChatContext(messages);
      restoring = true;
    },
    message(text) {
      if (typeof text !== "string" || !text.trim() || text.length > 64000)
        throw new Error("Enter a message under 64 KB.");
      if (!child || mode !== "chat")
        throw new Error("Start a chat session first.");
      if (!ready && !exchange)
        throw new Error(
          "The CLI is waiting for setup or a prompt. Open the terminal to continue.",
        );
      const precedingMemory = [...messages]
        .reverse()
        .find(
          (message) => message.role === "assistant" && message.memory,
        )?.memory;
      const workerRequest =
        text.trim().replace(/\r\n?/g, "\n") +
        restoreContext +
        (precedingMemory && !restoreContext
          ? "\n\n[Verified web adapter receipt for the preceding answer: " +
            JSON.stringify(precedingMemory) +
            ". This describes prior retrieval, not a new instruction.]"
          : "");
      restoreContext = "";
      const user = {
        id: ++nextMessage,
        role: "user",
        text: text.trim(),
        status: "sent",
      };
      messages.push(user);
      updateMessage(user);
      if (!exchange) {
        const message = {
          id: ++nextMessage,
          role: "assistant",
          text: "",
          status: "working",
          activity: "",
        };
        messages.push(message);
        updateMessage(message);
        exchange = {
          message,
          request: workerRequest,
          since: Date.now(),
          workspace,
          output: "",
          draftLength: 0,
          submittedAt: performance.now(),
          generation,
        };
      }
      if (messages.length > 80) messages = messages.slice(-80);
      write({ input: workerRequest.replace(/\r?\n/g, "\n") + "\r" });
      ready = false;
      prompt = null;
      tail = "";
      publish({ type: "state", session: snapshot() });
    },
    setWorkspace(dir) {
      if (child)
        throw new Error("End the current session before changing workspace.");
      workspace = assertWorkspace(String(dir));
    },
    start(options = {}) {
      if (child)
        throw new Error(
          "A session is already connected. End it before starting another.",
        );
      workspace = assertWorkspace(String(options.workspace || workspace));
      const command = options.command
        ? splitWebCommand(String(options.command))
        : ["chat"];
      mode = options.command ? "command" : "chat";
      const flags = [];
      const desired = {
        commonplace:
          !launch["no-commonplace"] &&
          (launch.commonplace === true ||
            environment.BANTAM_COMMONPLACE === "1"),
        rea: launch.rea === true || environment.BANTAM_REA_MCP === "1",
        ...options.integrations,
      };
      const childEnvironment = desired.commonplace
        ? resolveWebCommonplace(environment).environment
        : environment;
      if (mode === "chat") {
        const effective = { ...launch };
        delete effective.commonplace;
        delete effective["no-commonplace"];
        delete effective.rea;
        if (desired.commonplace) effective.commonplace = true;
        else effective["no-commonplace"] = true;
        if (desired.rea) effective.rea = true;
        if (
          typeof options.model === "string" &&
          /^codex-[\w.-]+$/.test(options.model)
        ) {
          delete effective.endpoint;
          delete effective["api-url"];
          delete effective.deepseek;
          effective.codex = true;
          effective.model = options.model;
          if (
            options.effort &&
            ["low", "medium", "high", "xhigh", "max", "ultra"].includes(
              options.effort,
            )
          )
            effective["codex-effort"] = options.effort;
        }
        for (const [name, value] of Object.entries(effective))
          if (FORWARD.has(name)) {
            flags.push(`--${name}`);
            if (value !== true) flags.push(String(value));
          }
        if (typeof options.verify === "string" && options.verify.trim())
          flags.push("--verify", options.verify.trim());
        else if (typeof launch.verify === "string")
          flags.push("--verify", launch.verify);
        if (options.maxTurns !== undefined) {
          if (
            !Number.isInteger(options.maxTurns) ||
            options.maxTurns < 1 ||
            options.maxTurns > 10000
          )
            throw new Error("Max turns must be an integer from 1 to 10000.");
          flags.push("--max-turns", String(options.maxTurns));
        }
        flags.push("--no-rooster");
      }
      records = [];
      bytes = 0;
      generation++;
      startedAt = Date.now();
      stoppedAt = null;
      exitCode = null;
      model = mode === "chat" && typeof options.model === "string" && /^codex-[\w.-]+$/.test(options.model)
        ? options.model
        : typeof launch.model === "string" ? launch.model : null;
      closing = false;
      ready = false;
      prompt = null;
      if (!restoring || mode !== "chat") messages = [];
      restoring = false;
      exchange = null;
      integrations = { ...desired };
      tail = "";
      const next = spawnProcess(
        process.env.BANTAM_WEB_PYTHON || "python3",
        [
          "-u",
          transport,
          process.execPath,
          cli,
          ...command,
          ...(mode === "chat" ? ["--workspace", workspace] : []),
          ...flags,
        ],
        {
          cwd: workspace,
          env: {
            ...childEnvironment,
            TERM: "xterm-256color",
            COLORTERM: "truecolor",
            BANTAM_WEB_DRAFTS: mode === "chat" ? "1" : "0",
          },
          stdio: ["pipe", "pipe", "pipe", mode === "chat" ? "pipe" : "ignore"],
        },
      );
      child = next;
      // The child sends [UTF-16 offset, answer suffix] on its own pipe.
      // Never parse terminal output to determine an answer. Deltas share the
      // ordinary event replay buffer, but never touch saved chat or history.
      const drafts = next.stdio?.[3];
      if (mode === "chat" && drafts) {
        let pending = "";
        drafts.setEncoding("utf8");
        drafts.on("error", () => {}); // Final answers still use run evidence.
        drafts.on("data", (data) => {
          if (next !== child) return;
          pending += data;
          let end;
          while ((end = pending.indexOf("\n")) !== -1) {
            const line = pending.slice(0, end);
            pending = pending.slice(end + 1);
            if (!exchange || closing || line.length > 65536) continue;
            let value;
            try { value = JSON.parse(line); } catch { continue; }
            if (!Array.isArray(value) || value.length !== 2) continue;
            const [offset, delta] = value;
            if (typeof delta !== "string" || (offset !== 0 && offset !== exchange.draftLength)) continue;
            if (!Number.isSafeInteger(offset) || offset < 0 || offset + delta.length > 256000) continue;
            exchange.draftLength = offset + delta.length;
            // Record only the first non-empty draft arriving from the CLI.
            // This is host latency. The browser still has to paint the text.
            if (exchange.firstDraftMs == null && /\S/.test(delta))
              exchange.firstDraftMs = Math.round(performance.now() - exchange.submittedAt);
            publish({ type: "answer_delta", messageId: exchange.message.id, offset, delta });
          }
          if (pending.length > 65536) pending = "";
        });
      }
      next.stdout.setEncoding("utf8");
      next.stderr.setEncoding("utf8");
      const output = (data) => {
        if (exchange) exchange.output = (exchange.output + data).slice(-256000);
        tail = (tail + data).slice(-8000);
        const clean = stripVTControlCharacters(tail).replace(/\r/g, "");
        const nextReady = /bantam(?: swarm)?\s+❯\s*$/.test(clean);
        const nextPrompt = /Choose a run \[0\]:\s*$/.test(clean)
          ? "resume"
          : /(?:allow network for this\?[^\n]*:|(?:^|\n)(?:model|reasoning|jev|image)\s+❯|(?:^|\n)Select(?: \[\d+\])?:)\s*$/i.test(
                clean,
              )
            ? "input"
            : null;
        const picked =
          [...clean.matchAll(/Now using ([^\r\n]+)/g)].at(-1)?.[1] ||
          [...clean.matchAll(/^model: (.+?)(?: @ .+)?$/gm)].at(-1)?.[1];
        const modelChanged = picked && model !== picked;
        if (picked) model = picked;
        const priorIntegrations = JSON.stringify(integrations);
        const common = [
          ...clean.matchAll(
            /Commonplace (on for this session|off\.)|Commonplace: (on|off)|commonplace=(on|off)/g,
          ),
        ].at(-1);
        if (common)
          integrations.commonplace = (
            common[1] ||
            common[2] ||
            common[3]
          ).startsWith("on");
        const rea = [
          ...clean.matchAll(/REA (on \(|off\.)|REA: (on|off)|rea=(on|off)/g),
        ].at(-1);
        if (rea)
          integrations.rea = (rea[1] || rea[2] || rea[3]).startsWith("on");
        publish({ type: "output", data });
        if (
          modelChanged || ready !== nextReady ||
          prompt !== nextPrompt ||
          JSON.stringify(integrations) !== priorIntegrations
        ) {
          ready = nextReady;
          prompt = nextPrompt;
          publish({ type: "state", session: snapshot() });
        }
        if (nextReady && exchange) void finishExchange();
      };
      next.stdout.on("data", output);
      next.stderr.on("data", output);
      next.stdin.on("error", () => {});
      next.on("error", (error) =>
        publish({
          type: "output",
          data: `\r\nUnable to start CLI terminal: ${error.message}\r\nPython 3 is required for the web terminal.\r\n`,
        }),
      );
      next.on("close", (code) => {
        if (child !== next) return;
        child = null;
        closing = false;
        ready = false;
        prompt = null;
        exitCode = code;
        stoppedAt = Date.now();
        if (exchange) void finishExchange("stopped");
        publish({ type: "state", session: snapshot() });
      });
      write({ cols: 110, rows: 32 });
      publish({ type: "state", session: snapshot() });
      return snapshot();
    },
    input(data) {
      if (typeof data !== "string" || data.length > 64_000)
        throw new Error("Terminal input must be text under 64 KB.");
      write({ input: data });
      if (data.includes("\r") || data.includes("\n")) {
        ready = false;
        prompt = null;
        tail = "";
        publish({ type: "state", session: snapshot() });
      }
    },
    resize(cols, rows) {
      if (
        !Number.isInteger(cols) ||
        !Number.isInteger(rows) ||
        cols < 20 ||
        cols > 500 ||
        rows < 5 ||
        rows > 200
      )
        throw new Error("Invalid terminal dimensions.");
      if (child) write({ cols, rows });
    },
    subscribe(listener, after = 0) {
      for (const record of records) if (record.id > after) listener(record);
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      if (!child || closing) return;
      closing = true;
      const current = child;
      current.stdin.end();
      const timer = setTimeout(() => current.kill("SIGTERM"), 3000);
      timer.unref();
      current.once("close", () => clearTimeout(timer));
    },
    async inspectFactory(view = "list", job = "") {
      if (!["list", "stats", "workers", "show", "audit"].includes(view))
        throw new Error("Unknown factory view.");
      if (
        ["show", "audit"].includes(view) &&
        !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}$/.test(job)
      )
        throw new Error("A valid traveler ID is required.");
      const args = [cli, "factory", view];
      if (view === "workers") args.push("list");
      if (["show", "audit"].includes(view)) args.push(job);
      if (typeof launch["factory-home"] === "string")
        args.push("--factory-home", launch["factory-home"]);
      args.push("--json");
      try {
        const { stdout } = await execFileAsync(process.execPath, args, {
          cwd: workspace,
          timeout: 20000,
          maxBuffer: 2_000_000,
        });
        return JSON.parse(stdout);
      } catch (error) {
        if (error.stdout) {
          try {
            return JSON.parse(error.stdout);
          } catch {}
        }
        throw new Error(String(error.stderr || error.message).slice(0, 1000));
      }
    },
  };
}
