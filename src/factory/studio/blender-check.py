"""Check an exported .blend in a fresh Blender process, independently of its recipe."""
from dataclasses import dataclass
import json
import math
from pathlib import Path

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import intersect_ray_tri
from PIL import Image, ImageDraw


@dataclass
class Patch:
    offset: int
    tree: BVHTree
    minimum: tuple
    maximum: tuple


def surface(obj):
    if obj.type != "MESH":
        raise ValueError(f"{obj.name} is not a mesh")
    mesh = obj.data
    mesh.calc_loop_triangles()
    if not 0 < len(mesh.loop_triangles) <= 100_000:
        raise ValueError(f"{obj.name} needs 1–100,000 evaluated triangles")
    points = [obj.matrix_world @ vertex.co for vertex in mesh.vertices]
    if any(not all(math.isfinite(x) for x in p) for p in points):
        raise ValueError(f"{obj.name} has non-finite geometry")
    faces = [tuple(tri.vertices) for tri in mesh.loop_triangles]
    if not any((points[b] - points[a]).cross(points[c] - points[a]).length_squared for a, b, c in faces):
        raise ValueError(f"{obj.name} has no nondegenerate triangles")

    # Blender returns every overlap as a Python pair. Bound that allocation even
    # when two dense, nearly coincident surfaces have many thousands of hits.
    patches = []
    for start in range(0, len(faces), 192):
        batch = faces[start:start + 192]
        vertices = sorted({i for face in batch for i in face})
        local = {idx: i for i, idx in enumerate(vertices)}
        coords = [points[idx] for idx in vertices]
        tree = BVHTree.FromPolygons(coords, [tuple(local[i] for i in face) for face in batch], all_triangles=True)
        axes = list(zip(*coords))
        patches.append(Patch(start, tree, tuple(map(min, axes)), tuple(map(max, axes))))
    return patches, faces, points


def contact_point(a, b):
    for edges, triangle in ((a, b), (b, a)):
        for start, end in zip(edges, edges[1:] + edges[:1]):
            delta = end - start
            if delta.length_squared:
                hit = intersect_ray_tri(*triangle, delta.normalized(), start)
                if hit is not None and 0 <= (hit - start).dot(delta) <= delta.length_squared:
                    return hit
    # Coplanar faces can share an area, with no unique edge crossing.
    return Vector([(max(min(p[i] for p in a), min(p[i] for p in b))
                    + min(max(p[i] for p in a), max(p[i] for p in b))) / 2 for i in range(3)])


def intersection(first, second):
    patches, faces, points = first
    same = first is second
    for left_index, left in enumerate(patches):
        for right in second[0][left_index if same else 0:]:
            if any(left.maximum[i] < right.minimum[i] or right.maximum[i] < left.minimum[i] for i in range(3)):
                continue
            for a, b in left.tree.overlap(right.tree):
                a += left.offset
                b += right.offset
                if same and (a >= b or not set(faces[a]).isdisjoint(faces[b])):
                    continue
                witness = contact_point([points[i] for i in faces[a]],
                                        [second[2][i] for i in second[1][b]])
                return {"triangles": [a, b]}, witness
    return None


def anchor(obj, selector):
    if isinstance(selector, list):
        return obj.matrix_world @ Vector(selector)
    name = selector["vertexGroup"]
    if obj.type != "MESH" or (group := obj.vertex_groups.get(name)) is None:
        raise ValueError(f"Missing mesh vertex group {obj.name} / {name}")
    center = Vector((0, 0, 0))
    count = 0
    for vertex in obj.data.vertices:
        if any(member.group == group.index and member.weight > 0 for member in vertex.groups):
            center += vertex.co
            count += 1
    if not count:
        raise ValueError(f"Empty evaluated vertex group {obj.name} / {name}")
    return obj.matrix_world @ (center / count)


def mesh_info(obj):
    keys = obj.data.shape_keys
    return {"object": obj.name, "vertices": len(obj.data.vertices),
            "shapeKeys": len(keys.key_blocks) if keys else 0,
            "modifiers": [m.type for m in obj.modifiers][:16]}


def finding(check, scene, graph, cache):
    a, b = check["objects"]
    objects = []
    for name in (a, b):
        obj = scene.objects.get(name)
        if obj is None:
            raise ValueError(f"Missing object {name}")
        objects.append(obj.evaluated_get(graph))
    if check["type"] == "anchor":
        p, q = (anchor(obj, selector) for obj, selector in zip(objects, check["points"]))
        distance = (p - q).length
        if not math.isfinite(distance):
            raise ValueError("Non-finite anchor distance")
        if distance > check["tolerance"]:
            return {"distance": distance}, (p + q) / 2
        return None
    for obj in objects:
        if obj.name not in cache:
            cache[obj.name] = surface(obj)
    return intersection(cache[a], cache[b])


def detail(scene, frame, point, check, out):
    scene.frame_set(frame)
    scene.render.filepath = str(out / "witness.png")
    bpy.ops.render.render(write_still=True)
    camera = world_to_camera_view(scene, scene.camera, point)
    with Image.open(scene.render.filepath) as witness, Image.open(out / "preview.png") as preview:
        panel = witness.convert("RGB")
        w, h = panel.size
        if camera.z > 0 and 0 <= camera.x <= 1 and 0 <= camera.y <= 1:
            side = max(1, min(w, h) // 2)
            x = max(0, min(w - side, round(w * camera.x) - side // 2))
            y = max(0, min(h - side, round(h * (1 - camera.y)) - side // 2))
            panel = panel.crop((x, y, x + side, y + side)).resize((320, 320))
        else:
            panel.thumbnail((320, 320))
        overview = preview.convert("RGB")
        overview.thumbnail((680, 680))
        sheet = Image.new("RGB", (overview.width + 320, max(overview.height, panel.height + 40)), "#17212c")
        sheet.paste(overview, (0, 0))
        sheet.paste(panel, (overview.width, 40))
        draw = ImageDraw.Draw(sheet)
        draw.text((overview.width + 5, 4), f"Check {check + 1}, frame {frame}", fill="white")
    sheet.save(out / "preview.png")
    Path(scene.render.filepath).unlink()


def run():
    scene = bpy.context.scene
    spec = json.loads(Path("/in/checks.json").read_text())
    out = Path("/tmp/result")
    first, last = spec["frames"]
    rows = [dict(type=c["type"], objects=c["objects"], failedFrames=0, ranges=[]) for c in spec["checks"]]
    witness = None
    for frame in range(first, last + 1):
        inside = scene.frame_start <= frame <= scene.frame_end
        if inside:
            scene.frame_set(frame)
            graph = bpy.context.evaluated_depsgraph_get()
        cache = {}
        for i, (check, row) in enumerate(zip(spec["checks"], rows)):
            try:
                if not inside:
                    raise ValueError("Frame outside the delivered timeline")
                result = finding(check, scene, graph, cache)
            except ValueError as exc:
                result = {"error": str(exc)}, None
            if result is None:
                continue
            evidence, point = result
            row["failedFrames"] += 1
            if row["ranges"] and row["ranges"][-1][1] == frame - 1:
                row["ranges"][-1][1] = frame
            else:
                row["ranges"].append([frame, frame])
            if "firstFinding" not in row:
                row["firstFinding"] = {"frame": frame, **evidence}
                if point is not None:
                    row["firstFinding"]["worldPoint"] = list(point)
                    if check["type"] == "surfaces":
                        row["firstFinding"]["meshes"] = [mesh_info(scene.objects[n]) for n in check["objects"]]
            if witness is None and point is not None:
                witness = (frame, point, i)
    if witness:
        detail(scene, *witness, out)
    (out / "checks.json").write_text(json.dumps(rows))


run()
