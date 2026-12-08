"""Exchange Y-up metre geometry between Blender and a NeDO recorded-body sequence."""
import json
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils.bvhtree import BVHTree

work = Path("/tmp")


def geometry(obj, graph, triangulate=True):
    evaluated = obj.evaluated_get(graph)
    mesh = evaluated.data
    xyz = np.empty(3 * len(mesh.vertices), np.float32)
    mesh.vertices.foreach_get("co", xyz)
    mat = np.asarray(evaluated.matrix_world)
    world = xyz.reshape(-1, 3) @ mat[:3, :3].T + mat[:3, 3]
    # Blender Z-up to solver Y-up, preserving face orientation.
    coords = world[:, [0, 2, 1]].astype(np.float32)
    coords[:, 2] *= -1
    if triangulate:
        mesh.calc_loop_triangles()
        faces = np.empty(3 * len(mesh.loop_triangles), np.int32)
        mesh.loop_triangles.foreach_get("vertices", faces)
        return coords, faces.reshape(-1, 3)
    return coords, None


def connectivity(mesh):
    # Blender can flip the tessellation diagonal of a bent quad between poses.
    # Validate the authored polygon loops and reuse the first pose's triangles.
    sizes = np.empty(len(mesh.polygons), np.int32)
    loops = np.empty(len(mesh.loops), np.int32)
    mesh.polygons.foreach_get("loop_total", sizes)
    mesh.loops.foreach_get("vertex_index", loops)
    return len(mesh.vertices), sizes.tobytes(), loops.tobytes()


def prepare(args):
    scene = bpy.context.scene
    if abs(scene.unit_settings.scale_length - 1.0) > 1e-6:
        raise ValueError("Use one Blender unit per metre for the NeDO solver")
    garment = scene.objects[args["garment"]]
    group = garment.vertex_groups[args["pins"]].index
    colliders = sorted((o for o in bpy.data.collections[args["colliders"]].all_objects if o.type == "MESH"), key=lambda o: o.name)
    if not colliders or garment in colliders:
        raise ValueError("Choose a collection of body collision meshes separate from the garment")
    start, end = scene.frame_start, scene.frame_end
    fps = scene.render.fps / scene.render.fps_base
    if not (1 <= end-start <= 479 and 1 <= fps <= 60):
        raise ValueError("Use 2–480 timeline frames and 1–60 fps for a clothing bake")
    scene.frame_set(start)
    graph = bpy.context.evaluated_depsgraph_get()
    rest, faces = geometry(garment, graph)
    if len(rest) != len(garment.data.vertices) or not 3 <= len(rest) <= 6000:
        raise ValueError("Use a single-layer simulation mesh with stable vertex order and at most 6,000 vertices")
    if len(rest) * (end-start+1) > 720000:
        raise ValueError("Reduce garment resolution or duration to at most 720,000 vertex samples")
    if not len(faces) or not np.isfinite(rest).all():
        raise ValueError("The garment must have finite triangle geometry")
    pins = np.array([v.index for v in garment.data.vertices if any(g.group == group and g.weight > 0 for g in v.groups)], dtype=np.int32)
    if not len(pins) or len(pins) >= len(rest):
        raise ValueError("Give the attachment group at least one vertex and leave some fabric free")
    bodies = []
    bind_topology = {}
    for frame in range(start, end+1):
        scene.frame_set(frame)
        points, triangles = [], []
        offset = 0
        for obj in colliders:
            topology = connectivity(obj.evaluated_get(graph).data)
            if not bodies:
                bind_topology[obj.name] = topology
            elif topology != bind_topology[obj.name]:
                raise ValueError("Collider topology changed during the clip")
            pos, tri = geometry(obj, graph, triangulate=not bodies)
            points.append(pos)
            if tri is not None:
                edges = np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]])
                _, counts = np.unique(np.sort(edges, axis=1), axis=0, return_counts=True)
                if not len(counts) or np.any(counts != 2):
                    raise ValueError(f"Use a closed manifold collision proxy for {obj.name}; open or non-manifold skin makes inside/outside contacts unreliable")
                triangles.append(tri + offset)
            offset += len(pos)
        coords = np.concatenate(points)
        if not bodies:
            body_faces = np.concatenate(triangles)
            if len(coords) * (end-start+1) > 1440000:
                raise ValueError("Reduce collider resolution or duration to at most 1,440,000 vertex samples")
        if not 3 <= len(coords) <= 12000 or not len(body_faces) or not np.isfinite(coords).all():
            raise ValueError("Use finite, low-poly body colliders with up to 12,000 total vertices")
        bodies.append(coords)
    body = bodies[0]
    tree = BVHTree.FromPolygons(body.tolist(), body_faces.tolist(), all_triangles=True)
    body_ids, barycentrics, offsets = [], [], []
    for p in rest[pins]:
        contact, _, index, _ = tree.find_nearest(p)
        tri = body_faces[index]
        a, b, c = body[tri]
        u, v = b-a, c-a
        normal = np.cross(u, v)
        if np.linalg.norm(normal) < 1e-10:
            raise ValueError("Degenerate body triangle at an attachment")
        normal /= np.linalg.norm(normal)
        axis = u / np.linalg.norm(u)
        s, t = np.linalg.lstsq(np.stack([u,v], axis=1), np.asarray(contact)-a, rcond=None)[0]
        body_ids.append(tri)
        barycentrics.append([1-s-t, s, t])
        offsets.append(np.stack([axis, np.cross(normal,axis), normal]) @ (p-np.asarray(contact)))
    np.savez(work/"garment.npz", rest=rest, cloth_positions=rest, triangles=faces, cloth_velocities=np.zeros_like(rest),
             component_id=np.zeros(len(rest), dtype=np.int32), cloth_vertex_ids=pins, body_vertex_ids=body_ids,
             barycentric=barycentrics, local_offset=offsets)
    np.savez(work/"body.npz", vertices=np.asarray(bodies), body_triangles=body_faces, timestamps=np.arange(len(bodies))/fps)
    (work/"timing.json").write_text(json.dumps(dict(start=start, end=end, fps=fps, pins=len(pins), vertices=len(rest))))


def bake(args):
    scene = bpy.context.scene
    scene.frame_set(scene.frame_start)
    graph = bpy.context.evaluated_depsgraph_get()
    source = scene.objects[args["garment"]]
    rest, faces = geometry(source, graph)
    with np.load("/in/solve/rollout.npz", allow_pickle=False) as data:
        pos = data["positions"]
        if pos.shape != (scene.frame_end-scene.frame_start+1, len(rest), 3) or not np.isfinite(pos).all():
            raise ValueError("Incomplete or nonfinite cloth rollout")
        if not np.array_equal(data["faces"], faces) or not np.allclose(pos[0], rest, atol=1e-5):
            raise ValueError("The rollout does not match the source mesh")
        local = pos[:, :, [0, 2, 1]].copy()
        local[:, :, 1] *= -1
    original = source.evaluated_get(graph)
    mesh = bpy.data.meshes.new_from_object(original, preserve_all_data_layers=True, depsgraph=graph)
    mesh.transform(original.matrix_world)
    obj = bpy.data.objects.new(source.name + " [NeDO]", mesh)
    scene.collection.objects.link(obj)
    source.hide_render = True
    source.hide_viewport = True
    obj.shape_key_add(name="Rest")
    for i, coords in enumerate(local):
        key = obj.shape_key_add(name=f"Frame {i+scene.frame_start}")
        key.data.foreach_set("co", coords.ravel())
        frame = scene.frame_start + i
        for delta, value in ((-1,0.0), (0,1.0), (1,0.0)):
            key.value = value
            key.keyframe_insert(data_path="value", frame=frame+delta)
    for curve in mesh.shape_keys.animation_data.action.fcurves:
        for point in curve.keyframe_points:
            point.interpolation = "LINEAR"
    scene.frame_set(scene.frame_start)


if __name__ == "__main__":
    prepare(json.loads(sys.argv[-1]))
