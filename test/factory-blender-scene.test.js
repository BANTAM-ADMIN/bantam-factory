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
