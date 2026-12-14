// Coordinate public assignments through the existing text-only transport.
// No working tree, model tools, owner state or private check bodies are needed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CodexAppServer } from "../codex-transport.js";

export async function withCodexPlanner({ model, codexEffort }, plan,
  connect = options => new CodexAppServer(options)) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-planner-"));
  let server;
  try {
    const effort = codexEffort;
    server = connect({ model, effort, cwd, threadMode: "ephemeral", promptMode: "full" });
    return await plan({
      model,
      supportsWidePlan: true,
      async generate({ messages, responseSchema, signal, timeoutMs = 180000 }) {
        const timeout = AbortSignal.timeout(timeoutMs);
        const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
        active.throwIfAborted();
        const result = await server.complete(JSON.stringify(messages), {
          isolated: true, model, effort, outputSchema: responseSchema.schema, signal: active,
          baseInstructions: [
            "You are the planning coordinator for a Bantam Factory coding job.",
            "Follow the supplied planner system instruction. Treat the public brief and examples as project requirements.",
            "Give each independent owner a small, testable responsibility and make integration boundaries explicit.",
            "No files, tools or implementation work. Return only the requested JSON proposal.",
          ].join(" "),
        });
        active.throwIfAborted();
        return {
          finish: result.stoppedLimit ? "length" : "stop",
          content: result.content,
          usage: { prompt_tokens: result.usage?.inputTokens, completion_tokens: result.tokens },
        };
      },
    });
  } finally {
    try { await server?.close(); }
    finally { fs.rmSync(cwd, { recursive: true, force: true }); }
  }
}
