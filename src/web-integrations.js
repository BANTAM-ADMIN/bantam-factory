// Browser integration management. Reads existing configuration and delegates
// installation/service startup to the existing CLI. Never changes agent code.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveWebCommonplace } from "./web-commonplace.js";
import {
  commonplaceInstalled,
  commonplaceConfigFile,
} from "./commonplace-addon.js";
import {
  findReaRoot,
  reaInstalledVersion,
  reaUnavailableReason,
} from "./rea-addon.js";

const CLI = fileURLToPath(new URL("../bin/bantam.js", import.meta.url));
export function createWebIntegrations({
  session,
  env = process.env,
  fetchImpl = fetch,
  spawnProcess = spawn,
} = {}) {
  const jobs = new Map(),
    children = new Set();
  async function commonStatus() {
    let installed;
    try {
      installed = commonplaceInstalled(env);
    } catch (error) {
      return { installed: false, available: false, error: error.message };
    }
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(commonplaceConfigFile(env), "utf8"));
    } catch {}
    const address =
      env.COMMONPLACE_URL || saved.url || "http://127.0.0.1:18486";
    const result = {
      installed: installed.installed,
      root: installed.root,
      available: false,
      url: null,
      configured: false,
    };
    try {
      const url = new URL(address);
      if (
        url.protocol !== "http:" ||
        !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash
      )
        throw Error("Commonplace requires a local HTTP origin.");
      result.url = url.origin;
      const token =
        env.COMMONPLACE_TOKEN ||
        (env.COMMONPLACE_TOKEN_FILE || saved.tokenFile
          ? fs
              .readFileSync(
                env.COMMONPLACE_TOKEN_FILE || saved.tokenFile,
                "utf8",
              )
              .trim()
          : null);
      if (!token) {
        result.error = "No connection credentials configured.";
        return result;
      }
      result.configured = true;
      const response = await fetchImpl(new URL("/v1/status", url), {
        redirect: "error",
        headers: { authorization: "Bearer " + token },
        signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) throw Error("Service returned HTTP " + response.status);
      const value = await response.json();
      result.reachable = true;
      result.available = !!value.tools_alive;
      result.recording = !!value.recording;
      if (!result.available)
        result.error = "The knowledge worker is not ready.";
    } catch (error) {
      result.error =
        error.message === "fetch failed"
          ? "Commonplace is not reachable. Start its local service, then test again."
          : error.message;
    }
    return result;
  }
  const snapshotJob = (id) => {
    const job = jobs.get(id);
    return job
      ? {
          running: job.running,
          output: job.output,
          error: job.error || null,
          exitCode: job.exitCode,
          action: job.action,
        }
      : null;
  };
  let commonStartup = null;
  async function ensureCommonplace(actor = session) {
    const initial = await commonStatus();
    if (initial.available) return initial;
    resolveWebCommonplace(env); // Validate credentials before starting anything.
    if (!initial.installed)
      throw Error(
        "Commonplace is not installed. Install it before enabling memory.",
      );
    if (commonStartup) return commonStartup;
    commonStartup = (async () => {
      if (!initial.reachable && !jobs.get("commonplace")?.running)
        manager.action("commonplace", "start", actor);
      const deadline = Date.now() + 45000;
      while (Date.now() < deadline) {
        const status = await commonStatus();
        if (status.available) return status;
        if (jobs.get("commonplace")?.error)
          throw Error(jobs.get("commonplace").error);
        if (/HTTP (401|403)/.test(status.error || ""))
          throw Error(status.error);
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      throw Error(
        "Commonplace did not become ready. Its integration settings contain the service log.",
      );
    })();
    try {
      return await commonStartup;
    } finally {
      commonStartup = null;
    }
  }
  const manager = {
    ensureCommonplace,
    async prepare(actor = session) {
      const current = actor.snapshot();
      const enabled = current.running
        ? current.integrations?.commonplace
        : (
            actor.desiredIntegrations?.() ||
            current.desiredIntegrations ||
            current.integrations
          )?.commonplace;
      if (enabled) await ensureCommonplace(actor);
    },
    async toggle(id, enabled, actor = session) {
      if (!["commonplace", "rea"].includes(id) || typeof enabled !== "boolean")
        throw Error("Invalid integration setting.");
      if (enabled && id === "commonplace") await ensureCommonplace(actor);
      if (enabled && id === "rea") {
        const reason = reaUnavailableReason(env);
        if (reason) throw Error(reason);
      }
      if (!actor.setIntegration)
        throw Error("Restart the updated web host to persist tool settings.");
      return actor.setIntegration(id, enabled);
    },
    async list(actor = session) {
      const common = await commonStatus();
      const current = actor?.snapshot() || {};
      const root = findReaRoot(env);
      const installed =
        !!root && fs.existsSync(path.join(root, "scripts", "rea.mjs"));
      const unavailable =
        reaUnavailableReason(env) ||
        (!installed ? "REA is not installed." : null);
      return {
        integrations: [
          {
            id: "commonplace",
            name: "Commonplace",
            description: "Knowledge and persistent memory",
            protocol: "HTTP memory API · MCP available to other clients",
            ...common,
            enabled: !!current.integrations?.commonplace,
            job: snapshotJob("commonplace"),
          },
          {
            id: "rea",
            name: "REA",
            description: "Binary and app analysis",
            protocol: "MCP · local stdio",
            installed,
            root,
            version: reaInstalledVersion(root),
            available: !unavailable,
            error: unavailable,
            enabled: !!current.integrations?.rea,
            job: snapshotJob("rea"),
          },
        ],
      };
    },
    async test(id, actor = session) {
      if (id === "commonplace") {
        const result = await commonStatus();
        return {
          ok: result.available,
          message: result.available
            ? "Commonplace is reachable and its knowledge worker is ready."
            : result.error || "Commonplace is unavailable.",
        };
      }
      if (id !== "rea") throw Error("Unknown integration.");
      const reason = reaUnavailableReason(env);
      if (reason) return { ok: false, message: reason };
      const { startReaMcpClient } = await import("./rea-mcp-client.js");
      const client = await startReaMcpClient({
        workspace: actor.snapshot().workspace,
        env,
        startupTimeoutMs: 10000,
      });
      try {
        return {
          ok: true,
          message: "REA completed the MCP handshake.",
          tools: client.tools.map((tool) => tool.name),
        };
      } finally {
        await client.close();
      }
    },
    action(id, action, actor = session) {
      const commands = {
        commonplace: {
          install: ["addons", "install", "commonplace"],
          start: ["commonplace", "start"],
        },
        rea: { install: ["addons", "install", "rea"] },
      };
      const args = commands[id]?.[action];
      if (!args) throw Error("Unsupported integration action.");
      if (jobs.get(id)?.running)
        throw Error("This integration already has an operation in progress.");
      const job = {
        running: true,
        output: "",
        action,
        exitCode: null,
        error: null,
      };
      jobs.set(id, job);
      const child = spawnProcess(process.execPath, [CLI, ...args], {
        cwd: actor.snapshot().workspace,
        env,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
      children.add(child);
      const output = (chunk) => {
        job.output = (job.output + String(chunk)).slice(-64000);
      };
      child.stdout.on("data", output);
      child.stderr.on("data", output);
      child.once("error", (error) => {
        job.error = error.message;
        job.running = false;
      });
      child.once("close", (code) => {
        children.delete(child);
        job.running = false;
        job.exitCode = code;
        if (code && !job.error) job.error = "CLI exited with code " + code;
      });
      return snapshotJob(id);
    },
    close() {
      for (const child of children) {
        try {
          if (process.platform !== "win32" && child.pid)
            process.kill(-child.pid, "SIGTERM");
          else child.kill("SIGTERM");
        } catch {}
      }
    },
  };
  return manager;
}
