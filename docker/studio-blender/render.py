"""Execute a scene recipe inside the offline Studio container and return camera frames."""
import json
import os
from pathlib import Path
import runpy
import sys

import bpy
from PIL import Image, ImageDraw

options = json.loads(sys.argv[-1])
frames = options["frames"]
out = Path("/tmp/result")
out.mkdir()
os.chdir("/project")
sys.path.insert(0, "/project")
if sys.argv[-2] == "recipe":
    bpy.ops.wm.read_factory_settings(use_empty=True)
    runpy.run_path("/in/recipe.py", run_name="__main__")
else:
    runpy.run_path("/opt/bantam/cloth.py")["bake"](json.loads(sys.argv[-2]))
scene = bpy.context.scene
if scene.camera is None:
    raise ValueError("Assign a camera to bpy.context.scene.camera before requesting a preview")
frames = frames or [scene.frame_start]
if any(frame < scene.frame_start or frame > scene.frame_end for frame in frames):
    raise ValueError(f"Preview frames must lie in the scene interval {scene.frame_start}..{scene.frame_end}")
scene.render.engine = "CYCLES" if options["renderer"] == "cycles" else "BLENDER_EEVEE"
scene.eevee.taa_render_samples = 24
scene.cycles.device = "CPU"
scene.cycles.samples = 8
scene.cycles.use_denoising = False
width, height = scene.render.resolution_x, scene.render.resolution_y
scale = min(1.0, 768 / max(width, height))
scene.render.resolution_x = max(4, round(width * scale))
scene.render.resolution_y = max(4, round(height * scale))
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGB"
scene.render.use_sequencer = False
scene.frame_set(frames[0])
scene.render.filepath = "//render.png"
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type == "VIEW_3D":
            space = area.spaces.active
            space.region_3d.view_perspective = "CAMERA"
            space.shading.color_type = "MATERIAL"
bpy.ops.file.pack_all()
bpy.ops.wm.save_as_mainfile(filepath=str(out / "scene.blend"), compress=False)
tiles = []
for frame in frames:
    scene.frame_set(frame)
    scene.render.filepath = str(out / "frame.png")
    bpy.ops.render.render(write_still=True)
    with Image.open(scene.render.filepath) as im:
        tile = im.convert("RGB")
        tile.thumbnail((512, 512))
        tiles.append(tile)
if len(tiles) == 1:
    tiles[0].save(out / "preview.png")
else:
    cols = 2
    width, height = tiles[0].size
    sheet = Image.new("RGB", (cols * width, ((len(tiles) + 1) // 2) * (height + 22)), "#17212c")
    labels = ImageDraw.Draw(sheet)
    for i, tile in enumerate(tiles):
        x, y = i % cols * width, i // cols * (height + 22)
        sheet.paste(tile, (x, y))
        labels.text((x + 6, y + height + 4), f"Frame {frames[i]}", fill="white")
    sheet.save(out / "preview.png")
(out / "info.json").write_text(json.dumps({
    "frames": frames, "range": [scene.frame_start, scene.frame_end],
    "objects": len(scene.objects),
    "armatures": {o.name: len(o.data.bones) for o in scene.objects if o.type == "ARMATURE"},
    "skinnedMeshes": [o.name for o in scene.objects if any(m.type == "ARMATURE" for m in o.modifiers)][:64],
}))
