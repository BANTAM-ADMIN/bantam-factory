"""Import a Studio-generated GLB, frame it, render on CPU and save the editable scene."""
import math
from pathlib import Path
import sys
import sysconfig

import bpy
from mathutils import Vector

dest = Path.cwd()
view = sys.argv[-1]
bpy.ops.wm.read_factory_settings(use_empty=True)
# Some distribution builds omit their own Python installation's package directory.
try:
    import numpy
except ModuleNotFoundError:
    sys.path.append(sysconfig.get_path("platlib"))
    import numpy

bpy.ops.import_scene.gltf(filepath=str(dest / "model.glb"))
meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
if not meshes:
    raise ValueError("The GLB contained no mesh objects")
points = [obj.matrix_world @ Vector(corner) for obj in meshes for corner in obj.bound_box]
low = Vector([min(p[i] for p in points) for i in range(3)])
high = Vector([max(p[i] for p in points) for i in range(3)])
center = (low + high) / 2
radius = max((high - low).length / 2, 1e-8)
directions = {"iso": (4, -6, 3), "front": (0, -1, 0), "back": (0, 1, 0),
              "right": (1, 0, 0), "left": (-1, 0, 0), "top": (0, 0, 1)}
scene = bpy.context.scene
camera = bpy.data.cameras.new("Studio Camera")
eye = bpy.data.objects.new(camera.name, camera)
scene.collection.objects.link(eye)
eye.location = center + Vector(directions[view]).normalized() * (4 * radius)
eye.rotation_euler = (center - eye.location).to_track_quat("-Z", "Y").to_euler()
camera.type = "ORTHO"
camera.ortho_scale = radius * 2.25
camera.clip_start, camera.clip_end = radius * .001, radius * 10
scene.camera = eye
world = bpy.data.worlds.new("Studio World")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (.22, .25, .3, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = .65
scene.world = world
for name, direction, strength in [("Key", (3, -4, 6), 1.9), ("Fill", (-4, -2, 3), 1.0), ("Rim", (1, 4, 3), 1.2)]:
    light = bpy.data.lights.new(name, "SUN")
    light.energy, light.angle = strength, math.radians(18)
    lamp = bpy.data.objects.new(name, light)
    scene.collection.objects.link(lamp)
    lamp.rotation_euler = (-Vector(direction)).to_track_quat("-Z", "Y").to_euler()
scene.render.engine = "CYCLES"
scene.cycles.device, scene.cycles.samples = "CPU", 24
scene.cycles.use_denoising = False
scene.render.resolution_x = scene.render.resolution_y = 512
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = "//blender.png"
bpy.ops.wm.save_as_mainfile(filepath=str(dest / "scene.blend"))
bpy.ops.render.render(write_still=True)
