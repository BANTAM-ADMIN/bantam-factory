import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { EventEmitter } from "node:events";
import { createWebIntegrations } from "../src/web-integrations.js";

test("integration status distinguishes installation, service availability and confirmed session enablement without exposing credentials", async (t) => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "bantam-web-integrations-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const directory of [
    "scripts",
    ".venv/bin",
    "node_modules",
    ".commonplace",
  ])
    fs.mkdirSync(path.join(root, directory), { recursive: true });
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "commonplace-research" }),
  );
  fs.writeFileSync(path.join(root, "scripts/commonplace.mjs"), "");
  fs.writeFileSync(path.join(root, ".venv/bin/python"), "");
  fs.writeFileSync(path.join(root, ".commonplace/config.json"), "{}");
  const secret = "secret-credential-never-returned";
  const config = path.join(root, "connection.json");
  fs.writeFileSync(
    config,
    JSON.stringify({ root, url: "http://127.0.0.1:18486" }),
  );
  let enabled = false,
    calls = 0;
  const manager = createWebIntegrations({
    session: {
      snapshot: () => ({
        workspace: root,
        integrations: { commonplace: enabled, rea: false },
      }),
    },
    env: { COMMONPLACE_CONFIG: config, COMMONPLACE_TOKEN: secret },
    fetchImpl: async (url, options) => {
      calls++;
      assert.equal(String(url), "http://127.0.0.1:18486/v1/status");
      assert.equal(options.headers.authorization, "Bearer " + secret);
      return {
        ok: true,
        json: async () => ({ tools_alive: true, recording: false }),
      };
    },
  });
  let result = await manager.list();
  assert.equal(result.integrations[0].installed, true);
  assert.equal(result.integrations[0].available, true);
  assert.equal(result.integrations[0].enabled, false);
  assert.ok(!JSON.stringify(result).includes(secret));
  enabled = true;
  result = await manager.list();
  assert.equal(result.integrations[0].enabled, true);
  assert.equal((await manager.test("commonplace")).ok, true);
  assert.equal(calls, 3);
  assert.throws(() => manager.action("rea", "shell"), /Unsupported/);
  await assert.rejects(manager.test("arbitrary"), /Unknown integration/);
});

test("integration inspection rejects remote credential destinations", async () => {
  let contacted = false;
  const manager = createWebIntegrations({
    session: { snapshot: () => ({ integrations: {} }) },
    env: {
      COMMONPLACE_URL: "https://example.com/",
      COMMONPLACE_TOKEN: "private-token",
      COMMONPLACE_CONFIG: "/nonexistent/bantam-test.json",
    },
    fetchImpl: async () => {
      contacted = true;
      throw Error("must not fetch");
    },
  });
  const result = await manager.test("commonplace");
  assert.equal(result.ok, false);
  assert.match(result.message, /local HTTP origin/);
  assert.equal(contacted, false);
  assert.equal((await manager.list()).integrations[0].url, null);
});

test("Commonplace preflight starts the installed service and waits for authenticated readiness before confirming the switch", async (t) => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "bantam-web-common-start-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const directory of [
    "scripts",
    ".venv/bin",
    "node_modules",
    ".commonplace",
  ])
    fs.mkdirSync(path.join(root, directory), { recursive: true });
  for (const file of ["scripts/commonplace.mjs", ".venv/bin/python"])
    fs.writeFileSync(path.join(root, file), "");
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "commonplace-research" }),
  );
  fs.writeFileSync(path.join(root, ".commonplace/config.json"), "{}");
  const config = path.join(root, "connection.json");
  fs.writeFileSync(
    config,
    JSON.stringify({ root, url: "http://127.0.0.1:18486" }),
  );
  const token = "fixture-credential-that-is-long-enough";
  let started = false,
    enabled = false,
    launches = 0,
    checks = 0;
  const actor = {
    snapshot: () => ({
      workspace: root,
      running: false,
      integrations: { commonplace: enabled },
    }),
    setIntegration: async (name, value) => {
      assert.equal(name, "commonplace");
      assert.ok(checks >= 2);
      enabled = value;
      return actor.snapshot();
    },
  };
  const manager = createWebIntegrations({
    session: actor,
    env: { COMMONPLACE_CONFIG: config, COMMONPLACE_TOKEN: token },
    fetchImpl: async (url, options) => {
      assert.equal(options.headers.authorization, "Bearer " + token);
      checks++;
      if (!started) throw Error("fetch failed");
      return { ok: true, json: async () => ({ tools_alive: true }) };
    },
    spawnProcess: (executable, args, options) => {
      launches++;
      assert.deepEqual(args.slice(1), ["commonplace", "start"]);
      assert.equal(options.env.COMMONPLACE_TOKEN, token);
      started = true;
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      return child;
    },
  });
  assert.equal(
    (await manager.toggle("commonplace", true)).integrations.commonplace,
    true,
  );
  await manager.prepare();
  assert.equal(launches, 1);
});
