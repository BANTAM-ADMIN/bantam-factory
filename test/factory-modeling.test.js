import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStudio, runStudio, studioConfig } from "../src/factory/studio/coordinator.js";
import { createStudioToolset } from "../src/mcp/toolsets/studio.js";
import { saveModelingWorker, modelingWorkerPreference } from "../src/logic/modeling-worker-setting.js";

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-model-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const config = { modelingWorker: "sculta", imageWorker: "off" };
const source = 'base = box(2,2,0.3) | mat("brass", color=(0.8,0.4,0.1))\nball = sphere(0.5) | move(0,0,0.65)';
let installed = true;
try { import.meta.resolve("sculta-3d"); } catch { installed = false; }

test("modeling is opt-in across the Studio toolset and saved preference", async t => {
  const root = temp(t), file = path.join(root, "settings.json");
  assert.equal(modelingWorkerPreference({}), "off");
  for (const worker of ["sculta-blender", "sculta", "off"]) {
    saveModelingWorker(worker, file);
    assert.equal(modelingWorkerPreference(JSON.parse(fs.readFileSync(file))), worker);
    const config = studioConfig({}, { modelingWorker: worker });
    assert.equal(createStudioToolset({ config }).tools.some(tool => tool.name === "studio_model"), worker !== "off");
  }
  assert.throws(() => saveModelingWorker("unknown", file));
  assert.throws(() => studioConfig({}, { modelingWorker: true }));
  const session = await openStudio({ root, worker: {}, config: { modelingWorker: "off" } });
  await assert.rejects(session.perform("studio_model", { name: "ball", source }), /Unavailable tool/);
});

test("Studio returns geometry and real pixels, retaining its last good revision through failures", { skip: !installed }, async t => {
  const session = await openStudio({ root: temp(t), worker: {}, config });
  t.after(() => session.close());
  const build = args => session.perform("studio_model", args);
  const view = args => session.perform("studio_model_view", args);
  assert.match((await view({ action: "guide" })).guide, /Sculta-Pipe/);
  assert.equal(session.modelPreview, false);
  await assert.rejects(build({ name: "orb" }), /source is required/);
  await assert.rejects(build({ name: "../orb", source }), /asset name/);
  const first = await build({ name: "orb", source });
  assert.deepEqual(first.parts.map(p => p.name).sort(), ["ball", "base"]);
  assert.ok(first.parts.every(p => p.watertight));
  assert.equal(fs.readFileSync(path.join(session.site, first.glb)).toString("ascii", 0, 4), "glTF");
  assert.equal(fs.readFileSync(path.join(session.site, first.preview)).toString("base64"), first.image.data);
  await assert.rejects(build({ name: "orb", source: "x = invalid()" }));
  await assert.rejects(build({ name: "orb", source: 'blue = mat("blue", color=(0,0,1))' }),
    err => err.message.includes("Apply mat to each mesh") && err.message.includes(first.sourceFile));
  const other = await view({ action: "preview", name: "orb", view: "front" });
  assert.notEqual(other.image.data, first.image.data);
  assert.equal(fs.readFileSync(path.join(session.site, other.sourceFile), "utf8"), source);
  await assert.rejects(view({ action: "blender", name: "orb" }), /Enable Sculta/);
  assert.equal(fs.readdirSync(path.join(session.site, "assets", "models")).length, 2);
  const joinedSource = "base = box(2,2,1)\npost = box(1,1,2) | move(0,0,0.8)\ncombined = base | add(post)";
  const joined = await build({ name: "assembly", source: joinedSource });
  assert.match(joined.warnings[0], /combined.*coincident surfaces/);
  const hidden = await build({ name: "assembly", source: joinedSource.replaceAll("base", "_base").replaceAll("post", "_post") });
  assert.deepEqual(hidden.parts.map(p => p.name), ["combined"]);
  assert.ok(!hidden.warnings.some(w => w.includes("coincident surfaces")));
});

test("a standalone model can finish after its pixels reach the coordinator; HTML still needs playtesting", { skip: !installed }, async t => {
  const root = temp(t);
  const workspace = path.join(root, "web");
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, "index.html"), "<title>test</title>");
  for (const web of [false, true]) {
    let calls = 0;
    const worker = { model: "test", async generate({ messages }) {
      calls++;
      if (calls === 2) assert.ok(messages[1].content[1].image_url.url.startsWith("data:image/png;base64,"));
      return { finish: "stop", content: JSON.stringify(calls === 1 ?
        { tool: "studio_model", args: { name: "orb", source }, observation: "Build it." } :
        { tool: "finish", args: { status: "reviewed", summary: "Saw the model." }, observation: "Saw the preview." }) };
    }};
    const report = await runStudio({ root, worker, config, workspace: web ? workspace : undefined, task: "Model a sphere on a base", maxTurns: 2 });
    assert.equal(report.status, web ? "blocked" : "reviewed");
  }
});

test("installed Blender saves the accepted GLB as a native scene and renders the camera view", {
  skip: !installed || process.env.BANTAM_TEST_STUDIO_BLENDER !== "1",
}, async t => {
  const session = await openStudio({ root: temp(t), worker: {}, config: { modelingWorker: "sculta-blender" } });
  t.after(() => session.close());
  const built = await session.perform("studio_model", { name: "orb", source });
  const result = await session.perform("studio_model_view", { action: "blender", name: "orb", view: "top" });
  const read = name => fs.readFileSync(path.join(session.site, name));
  assert.deepEqual(read(result.glb), read(built.glb));
  assert.equal(read(result.blend).toString("ascii", 0, 7), "BLENDER");
  assert.equal(read(result.preview).toString("base64"), result.image.data);
  assert.ok(result.blenderMs > 0);
});
