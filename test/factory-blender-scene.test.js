import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { openStudio, runStudio, studioConfig } from "../src/factory/studio/coordinator.js";
import { availableStudioTools } from "../src/factory/studio/session.js";

test("Blender recipes and neural clothing follow independent worker capabilities", () => {
  const names = config => availableStudioTools(config).map(t => t.name);
  assert.ok(!names({ modelingWorker: "sculta", nedo: {} }).includes("studio_blender_scene"));
  assert.ok(names({ modelingWorker: "sculta-blender" }).includes("studio_blender_scene"));
  assert.ok(!names({ modelingWorker: "sculta-blender" }).includes("studio_blender_cloth"));
  assert.ok(names({ modelingWorker: "sculta-blender", nedo: {} }).includes("studio_blender_cloth"));
});

test("a truncated coordinator action retries within the slot before running a tool", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bantam-coordinator-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let calls = 0;
  const worker = { model: "test", contextTokens: 12000, async generate(request) {
    calls++;
    if (calls === 1) return { finish: "length", content: '{"tool":"studio_build"', usage: { prompt_tokens: 6000, completion_tokens: 4000 } };
    assert.equal(request.maxTokens, 5872);
    return { finish: "stop", content: JSON.stringify({ observation: "No candidate supplied.", tool: "finish",
      args: { status: "blocked", summary: "No candidate supplied." } }) };
  }};
  const report = await runStudio({ root, worker, task: "Review a scene", maxTurns: 1 });
  assert.equal(report.steps, 1);
  assert.equal(calls, 2);
  assert.equal(report.summary, "No candidate supplied.");
});

const recipe = `import bpy, math
from mathutils import Vector
s = bpy.context.scene
s.frame_end = 4
s.render.resolution_x = s.render.resolution_y = 160
bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, radius=.20)
body = bpy.context.object
coll = bpy.data.collections.new("Contact")
s.collection.children.link(coll)
coll.objects.link(body)
body.keyframe_insert(data_path="location", frame=1)
body.location.x = .02
body.keyframe_insert(data_path="location", frame=4)
# A deforming quad changes its tessellation diagonal but keeps the same polygon.
quad=bpy.data.meshes.new("flexing quad")
quad.from_pydata([(2,0,0),(2.2,0,0),(2.05,.05,0),(2,.2,0),(2.04,.04,-.08)],[],
                 [(0,1,2,3),(1,0,4),(2,1,4),(3,2,4),(0,3,4)])
flex=bpy.data.objects.new("Flexing collider",quad)
coll.objects.link(flex)
flex.shape_key_add(name="Basis")
fold=flex.shape_key_add(name="Fold")
fold.data[1].co=(2.05,.05,0)
fold.data[2].co=(2.2,.15,0)
fold.keyframe_insert(data_path="value",frame=1)
fold.value=1
fold.keyframe_insert(data_path="value",frame=4)
points = [(.052*(x-3),.052*(y-3),.22) for y in range(7) for x in range(7)]
faces = []
for y in range(6):
    for x in range(6):
        k=y*7+x
        faces.extend([(k,k+1,k+8),(k,k+8,k+7)])
mesh=bpy.data.meshes.new("fabric")
mesh.from_pydata(points,[],faces)
obj=bpy.data.objects.new("Fabric",mesh)
s.collection.objects.link(obj)
obj.vertex_groups.new(name="Seam").add([0,1,2,3,4,5,6],1.0,"REPLACE")
bpy.ops.object.camera_add(location=(.7,-1,.65))
s.camera=bpy.context.object
s.camera.rotation_euler=(-s.camera.location).to_track_quat("-Z","Y").to_euler()
bpy.ops.object.light_add(type="SUN")
`;

test("offline Blender recipes return frame pixels and preserve the accepted scene on failure",
  { skip: process.env.BANTAM_TEST_BLENDER_SCENE !== "1" }, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bantam-blender-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const s = await openStudio({ root, worker: {}, config: studioConfig(process.env, { modelingWorker: "sculta-blender" }) });
    t.after(() => s.close());
    await fs.writeFile(path.join(s.site, "scene.py"), recipe);
    const r = await s.perform("studio_blender_scene", { script: "scene.py", frames: [1, 4] });
    assert.deepEqual(r.range, [1, 4]);
    assert.equal(r.image.data, (await fs.readFile(path.join(s.site,r.preview))).toString("base64"));
    await assert.rejects(s.perform("studio_blender_scene", { script: "scene.py", frames: [5] }), /interval/);
    assert.equal((await fs.readFile(path.join(s.site,r.blend))).toString("ascii",0,7), "BLENDER");
    if (process.env.BANTAM_TEST_NEDO === "1") {
      const bake = await s.perform("studio_blender_cloth", { blend: r.blend, garment: "Fabric", pins: "Seam", colliders: "Contact", fabric: "light", frames:[1,4] });
      assert.equal(bake.physics.vertices, 49);
      assert.equal(bake.physics.pins, 7);
      assert.equal(bake.physics.fabric, "light");
      assert.equal(bake.physics.steps, 30);
      assert.ok(Number.isFinite(bake.physics.maximumEdgeP99));
      assert.ok((await fs.stat(path.join(s.site,bake.blend))).size > 0);
    }
  });

test("operator Blender checks survive edits and distinguish a repair from a review", async t => {
  const { readBlenderChecks, BlenderReview } = await import("../src/factory/studio/blender-checks.js");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bantam-blender-checks-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "blender-checks.json");
  const spec = { mode: "repair", stage: "scene", frames: [1, 9], checks: [{ type: "surfaces", objects: ["Shell", "Arm"] }] };
  await fs.writeFile(file, JSON.stringify(spec));
  const review = new BlenderReview(readBlenderChecks(root));
  review.record("old.blend", [{ failedFrames: 2 }]);
  assert.match(review.finishIssue(), /fails/);
  review.record("working.blend", [{ failedFrames: 0 }]);
  assert.equal(review.finishIssue(), null);
  review.record("broken.blend", [{ failedFrames: 6 }]);
  assert.equal(review.best.blend, "working.blend");
  const inspection = new BlenderReview({ ...spec, mode: "review" });
  assert.match(inspection.finishIssue(), /current revision/);
  inspection.record("broken.blend", [{ failedFrames: 1 }]);
  assert.equal(inspection.finishIssue(), null);
  await fs.writeFile(file, JSON.stringify({ ...spec, frames:[1,481] }));
  assert.throws(() => readBlenderChecks(root), /480/);
});

test("seed entry selection respects the operator and leaves ambiguous scenes for the coordinator", async t => {
  const { repairEntry, readBlenderChecks } = await import("../src/factory/studio/blender-checks.js");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bantam-seed-entry-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const spec = { mode: "repair", stage: "scene", frames: [1, 3],
    checks: [{ type: "anchor", objects: ["Lid","Pin"], points: [{vertexGroup:"Socket"},[0,0,0]], tolerance: .01 }] };
  const write = value => fs.writeFile(path.join(root, "blender-checks.json"), JSON.stringify(value));
  await write(spec);
  assert.deepEqual(readBlenderChecks(root), spec);
  await fs.writeFile(path.join(root, "a.blend"), "");
  assert.equal(repairEntry(root, spec), "a.blend");
  await fs.writeFile(path.join(root, "b.blend"), "");
  assert.equal(repairEntry(root, spec), null);
  await fs.writeFile(path.join(root, "main.py"), "");
  assert.equal(repairEntry(root, spec), "main.py");
  assert.equal(repairEntry(root, { ...spec, entry: "b.blend" }), "b.blend");
  assert.equal(repairEntry(root, { ...spec, stage: "cloth" }), null);
  assert.equal(repairEntry(root, { ...spec, mode: "review" }), null);
  await write({ ...spec, entry: "../outside.py" });
  assert.throws(() => readBlenderChecks(root), /relative/);
  await write({ ...spec, checks: [{ ...spec.checks[0], points: [{vertexGroup:""},[0,0,0]] }] });
  assert.throws(() => readBlenderChecks(root), /vertexGroup/);
});

test("seed measurements reach the first coordinator turn even if the entry failed", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bantam-seed-error-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, "seed");
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace, "blender-checks.json"), JSON.stringify({
    mode:"repair", stage:"scene", entry:"missing.py", frames:[1,4],
    checks:[{type:"surfaces", objects:["Sleeve","Body"]}],
  }));
  const worker = { model: "test", async generate({messages}) {
    const ctx = JSON.parse(messages[1].content);
    assert.equal(ctx.meter.turn, 1);
    assert.match(JSON.parse(ctx.history[0].observed).error, /missing.py/);
    return {finish:"stop", content:JSON.stringify({observation:"Seed could not render.",tool:"finish",
      args:{status:"blocked",summary:"Missing seed."}})};
  }};
  const r = await runStudio({root,workspace,worker,config:{modelingWorker:"sculta-blender"},task:"Inspect the seed",maxTurns:1});
  assert.equal(r.summary, "Missing seed.");
  assert.equal(r.blenderChecks.selectedBlend, null);
});

test("an exported Blender scene is checked across frames and stale evidence cannot finish a repair",
  { skip: process.env.BANTAM_TEST_BLENDER_SCENE !== "1" }, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bantam-blender-repair-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const workspace = path.join(root, "seed");
    await fs.mkdir(workspace);
    await fs.writeFile(path.join(workspace, "blender-checks.json"), JSON.stringify({
      mode: "repair", stage: "scene", frames: [1,4],
      checks: [
        {type:"anchor", objects:["Anchor","Probe"], points:[[0,0,0],[0,0,0]], tolerance:.005},
        {type:"surfaces", objects:["Anchor","Shell"]},
        {type:"surfaces", objects:["Anchor","Anchor"]},
      ],
    }));
    const source = recipe + `
body.name = "Anchor"
probe = bpy.data.objects.new("Probe", None)
s.collection.objects.link(probe)
probe.parent = body
for f, x in [(1,0),(2,.03),(3,0),(4,0)]:
    probe.location.x = x
    probe.keyframe_insert(data_path="location", frame=f)
bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8, radius=.05)
shell = bpy.context.object
shell.name = "Shell"
shell.parent = probe
shell.location.x = -.26
`;
    await fs.writeFile(path.join(workspace, "scene.py"), source);
    const worker = {model:"test", async generate() {
      return { finish:"stop", content:JSON.stringify({source:source.replace("(2,.03)","(2,0)")}) };
    }};
    const s = await openStudio({ root, workspace, worker, config: {modelingWorker:"sculta-blender"} });
    t.after(() => s.close());
    const render = () => s.perform("studio_blender_scene", {script:"scene.py",frames:[1,4]});
    const broken = await render();
    assert.deepEqual(broken.checks.map(r => r.ranges), [[[2,2]], [[2,2]], []]);
    assert.equal(broken.checks[1].firstFinding.worldPoint.length, 3);
    assert.equal(broken.checks[1].firstFinding.meshes[0].object, "Anchor");
    assert.match(s.blenderReview.finishIssue(), /fails/);
    const build = path => s.perform("studio_build", {assignments:[{path,task:"Repair the hinge."}]});
    await assert.rejects(build("./blender-checks.json"), /operator/);
    await build("scene.py");
    assert.match(s.blenderReview.finishIssue(), /current revision/);
    const fixed = await render();
    assert.deepEqual(fixed.checks.map(r => r.failedFrames), [0, 0, 0]);
    assert.equal(s.blenderReview.best.blend, fixed.blend);
    assert.equal(s.blenderReview.finishIssue(), null);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(s.site, fixed.checkReport))).results, fixed.checks);
    const replay = path.join(root, "replay");
    await fs.mkdir(replay);
    await fs.copyFile(path.join(s.site, fixed.blend), path.join(replay, "start.blend"));
    await fs.copyFile(path.join(s.site, broken.blend), path.join(replay, "later.blend"));
    await fs.writeFile(path.join(replay, "blender-checks.json"), JSON.stringify({
      ...s.blenderReview.spec, entry:"start.blend",
    }));
    let replayTurn = 0;
    const controller = {model:"test", async generate() {
      const action = ++replayTurn === 1
        ? {tool:"studio_blender_scene",args:{script:"later.blend"}}
        : {tool:"finish",args:{status:"blocked",summary:"Later pose regressed."}};
      return {finish:"stop",content:JSON.stringify({observation:"Checked poses.",...action})};
    }};
    const blocked = await runStudio({root,workspace:replay,worker:controller,
      config:{modelingWorker:"sculta-blender"},task:"Compare poses",maxTurns:2});
    assert.equal(blocked.status, "blocked");
    assert.deepEqual(blocked.blenderChecks.best.score, [0, 0]);
    assert.equal(blocked.blenderChecks.selectedBlend, blocked.blenderChecks.best.blend);
    assert.notEqual(blocked.blenderChecks.selectedBlend, blocked.blenderChecks.current.blend);
    const verdict = async mode => {
      await fs.writeFile(path.join(workspace, "blender-checks.json"), JSON.stringify({
        mode, stage: "scene", frames: [1, 4],
        checks: [{ type: "surfaces", objects: ["Anchor", "Missing sleeve"] }],
      }));
      let turn = 0;
      const controller = { model: "test", async generate() {
        const action = ++turn === 1
          ? { tool: "studio_blender_scene", args: { script: "scene.py", frames: [1] } }
          : { tool: "finish", args: { status: "reviewed", summary: "A mesh is missing." } };
        return { finish: "stop", content: JSON.stringify({ observation: "Inspecting the scene.", ...action }) };
      }};
      return runStudio({ root, workspace, worker: controller, task: "Check the supplied scene",
        config: { modelingWorker: "sculta-blender" }, maxTurns: 2 });
    };
    const review = await verdict("review");
    assert.equal(review.status, "reviewed");
    assert.equal(review.blenderChecks.current.results[0].failedFrames, 4);
    assert.equal((await verdict("repair")).status, "blocked");
  });

test("a seeded blend delivers pixels and evaluated mesh landmarks before the first model action",
  { skip: process.env.BANTAM_TEST_BLENDER_SCENE !== "1" }, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bantam-seed-features-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const config = {modelingWorker:"sculta-blender"};
    const seed = await openStudio({root,worker:{},config});
    t.after(() => seed.close());
    await fs.writeFile(path.join(seed.site, "rig.py"), recipe + `
flex.vertex_groups.new(name="Tip").add([1], 1, "REPLACE")
flex.vertex_groups.new(name="Empty")
`);
    const built = await seed.perform("studio_blender_scene", {script:"rig.py"});
    const workspace = path.join(root, "seed");
    await fs.mkdir(workspace);
    await fs.copyFile(path.join(seed.site, built.blend), path.join(workspace, "rig.blend"));
    const names = ["Tip","Empty","Absent"];
    await fs.writeFile(path.join(workspace, "blender-checks.json"), JSON.stringify({
      mode:"repair",stage:"scene",frames:[1,4],checks:names.map(vertexGroup => ({type:"anchor",
        objects:["Flexing collider","Flexing collider"],points:[{vertexGroup},[2.2,0,0]],tolerance:.005})),
    }));
    const worker = {model:"test", async generate({messages}) {
      const [message,image] = messages[1].content;
      const ctx = JSON.parse(message.text);
      assert.equal(image.type, "image_url");
      assert.equal(ctx.meter.turn, 1);
      assert.equal(ctx.history[0].turn, 0);
      const [tip,empty,absent] = ctx.blenderChecks.current.results;
      assert.deepEqual(tip.ranges, [[2,4]]);
      assert.match(empty.firstFinding.error, /Empty evaluated/);
      assert.match(absent.firstFinding.error, /Missing mesh/);
      return {finish:"stop",content:JSON.stringify({observation:"Observed the drifts.",tool:"finish",
        args:{status:"blocked",summary:"Confirmed on the supplied rig."}})};
    }};
    const result = await runStudio({root,workspace,worker,config,task:"Check the three anchors",maxTurns:1});
    assert.equal(result.summary, "Confirmed on the supplied rig.");
    assert.equal(result.steps, 1);
    assert.equal(result.blenderChecks.selectedBlend, result.blenderChecks.best.blend);
  });
