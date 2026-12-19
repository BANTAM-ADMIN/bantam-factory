// Protocol fixture only. One UTF-8 byte per synthetic token lets a test
// inspect the exact common bytes without a model or an inference process.
import { createServer } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { liveModelLockHolders } from "../../src/model-lock.js";

export async function fakeSlots(directory, complete, options = {}) {
  const inputs = [], seeds = [], calls = [], cache = new Map(), errors = [];
  const model = "Qwen4-35B-A3B";
  const slots = Array.from({ length: options.slots ?? 3 }, (_, id) =>
    ({ id, n_ctx: 32768, is_processing: options.busy === id }));
  const render = body => (body.messages ?? []).map(m => m.role + "\n" + m.content).join("\n") + "\nassistant";
  const encode = text => Array.from(Buffer.from(text));
  const server = createServer(async (req, res) => {
    const send = (value, code = 200) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    try {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = raw ? JSON.parse(raw) : {};
      const route = req.url;
      calls.push({ route, body, locks: liveModelLockHolders({ endpoint }).length });
      if (route === "/health") return send({ status: "ok" });
      if (route === "/props") return send({ total_slots: slots.length });
      if (route === "/v1/models") return send({ data: [{ id: model }] });
      if (route === "/slots") return send(slots);
      if (route === "/tokenize") return send({ tokens: encode(body.content) });
      if (route === "/apply-template") return send({ prompt: render(body) });
      const action = /^\/slots\/(\d+)\?action=(save|restore)$/.exec(route);
      if (action) {
        const id_slot = Number(action[1]), { filename } = body;
        if (!/^bantam-[a-f0-9-]+\.bin$/.test(filename)) throw Error("Unexpected save path");
        const file = path.join(directory, filename);
        if (action[2] === "save") {
          if (options.unsupported) return send({}, 501);
          const data = Buffer.from(cache.get(id_slot));
          fs.writeFileSync(file, data, { flag: "wx" });
          await options.onSave?.(data);
          return send({ id_slot, filename, n_saved: data.length, n_written: data.length });
        }
        const data = fs.readFileSync(file);
        cache.set(id_slot, Array.from(data));
        return send({ id_slot, filename, n_restored: data.length, n_read: options.badCopy ? 0 : data.length });
      }
      if (!["/completion", "/v1/chat/completions"].includes(route)) return send({}, 404);
      const slot = body.id_slot;
      const tokens = Array.isArray(body.prompt) ? body.prompt : encode(body.prompt ?? render(body));
      const previous = cache.get(slot) ?? [];
      let hit = 0;
      if (body.cache_prompt && !options.cold)
        while (hit < tokens.length && previous[hit] === tokens[hit]) hit++;
      cache.set(slot, tokens);
      const timings = { prompt_n: tokens.length - hit, cache_n: hit, predicted_n: 1 };
      const result = { id_slot: slot, tokens_evaluated: tokens.length, tokens_predicted: 1, stop: true, timings };
      if (body.n_predict === 0) {
        seeds.push(Buffer.from(tokens).toString());
        return send({ ...result, content: "discard" });
      }
      inputs.push({ body, hit, tokens: tokens.length, rendered: body.prompt ?? render(body) });
      const message = await complete(body);
      if (route === "/completion") {
        if (!body.stream) return send({ ...result, ...message });
        res.writeHead(200, { "content-type": "text/event-stream" });
        return res.end("data: " + JSON.stringify(message) + "\n\ndata: " + JSON.stringify(result) + "\n\n");
      }
      return send({ choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }],
        usage: { prompt_tokens: tokens.length, completion_tokens: 1, prompt_tokens_details: { cached_tokens: hit } }, timings });
    } catch (e) { errors.push(e); send({}, 400); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const endpoint = "http://127.0.0.1:" + server.address().port;
  return { endpoint, inputs, seeds, calls, errors, slots,
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}
