import { parentPort } from "node:worker_threads";
import { measuredWorkflow, inOwner } from "../workflow-profile.js";
import { runSwarmAgentOwner } from "./swarm-agent-owner.js";

const active = new Map();
const menus = new Map();

parentPort?.on("message", async ({ ticket, type, options, measure }) => {
  if (type === "abort") {
    if (ticket) active.get(ticket)?.abort();
    else for (const controller of active.values()) controller.abort();
    return;
  }
  const controller = new AbortController();
  active.set(ticket, controller);
  let profile;
  const send = (type, data) => parentPort.postMessage({ ticket, type, data });
  try {
    const data = await measuredWorkflow(measure, run => {
      if (run) profile = { start: run.start, spans: run.spans, requests: run.requests, events: run.events,
        get dropped() { return run.dropped; } };
      return inOwner(options.id, () => runSwarmAgentOwner({
        ...options, signal: controller.signal, toolMenus: options.agentMode ? menus : undefined,
        onAction: action => send("action", action), onAgentSettled: () => send("settled"),
      }));
    });
    parentPort.postMessage({ ticket, type: "complete", data, profile });
  } catch (e) {
    parentPort.postMessage({ ticket, type: "error", data: e.message ?? String(e), profile });
  } finally {
    active.delete(ticket);
  }
});
