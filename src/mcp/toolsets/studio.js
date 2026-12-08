import path from "node:path";
import { openStudio, studioConfig } from "../../factory/studio/coordinator.js";
import { availableStudioTools } from "../../factory/studio/session.js";
import { ImageObservation } from "../protocol.js";

export function createStudioToolset({
  workspace,
  endpoint,
  worker,
  config = studioConfig(),
} = {}) {
  let ctx;
  const sessions = new Map(),
    shutdown = new AbortController();
  const tools = availableStudioTools(config);
  return {
    name: "studio",
    start(context) {
      ctx = context;
    },
    async stop() {
      shutdown.abort();
      const opened = await Promise.allSettled(sessions.values());
      await Promise.allSettled(
        opened
          .filter((r) => r.status === "fulfilled")
          .map((r) => r.value.close()),
      );
      sessions.clear();
    },
    tools: tools.map((spec) => ({
      ...spec,
      async handler(args, { caller, signal }) {
        if (!sessions.has(caller)) {
          if (sessions.size >= 8)
            throw Error("Studio room has eight active participants");
          const opened = openStudio({
            workspace,
            worker,
            endpoint,
            config,
            root: path.join(ctx.roomDir, ".crew", "candidates"),
            signal: shutdown.signal,
          });
          sessions.set(caller, opened);
          opened.catch(() => sessions.delete(caller));
        }
        const s = await sessions.get(caller);
        const { image, ...result } = await s.perform(
          spec.name,
          args,
          signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal,
        );
        const observation = { ...result, candidate: s.site };
        return image ? new ImageObservation(observation, image) : observation;
      },
    })),
  };
}
