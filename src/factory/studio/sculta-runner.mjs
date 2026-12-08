// Only Sculta-Pipe runs in WASM. File paths are supplied by the parent Studio session.
import fs from "node:fs";
import path from "node:path";

let engine;
// A union of visible components exports alongside its operands in scene mode.
// Report this common source of coincident faces while preserving the author's scene.
function assemblyWarnings(source, parts) {
  const visible = new Set(parts.map(([name]) => name));
  const warnings = [];
  for (const match of source.matchAll(/^\s*(\w+)\s*=\s*(\w+)((?:\s*\|\s*add\(\s*\w+\s*\))+)[ \t]*(?:#[^\n]*)?$/gm)) {
    const [, assembled, first, operations] = match;
    const operands = [first, ...Array.from(operations.matchAll(/add\(\s*(\w+)/g), m => m[1])];
    if (visible.has(assembled) && operands.every(name => visible.has(name) && name !== assembled)) {
      warnings.push(assembled + " is a union of separately exported meshes including " + operands.slice(0, 3).join(", ") +
        ". Check for coincident surfaces. For editable components remove the redundant union; for a single solid prefix construction parts with _.");
    }
  }
  return warnings;
}
process.on("message", async ({ dir, view }) => {
  let session;
  try {
    engine ??= await (await import("sculta-3d")).loadSculta();
    if (view === "guide") {
      process.send({ result: { guide: engine.spec({}), assembly: "Every named mesh is rendered and exported together. Prefix construction-only meshes with _ to hide them. A combined union beside its visible component meshes will double their surfaces.", example:
        'base = box(2, 2, 0.3) | bevel(all, 0.06) | mat("brass", color=(0.8, 0.45, 0.12))\nball = sphere(0.45) | move(0, 0, 0.6) | color(0.05, 0.6, 0.55)' } });
      return;
    }
    session = engine.createSession();
    const source = fs.readFileSync(path.join(dir, "source.sculta"), "utf8");
    const result = session.eval(source, { strict: true });
    if (!result.ok) throw Error(result.text || "Sculta rejected the model");
    const parts = Object.entries(result.parts).filter(([name]) => !name.startsWith("_"));
    if (!parts.length) throw Error("Define at least one named output part");
    const glb = session.exportSceneBytes("glb");
    if (glb.byteLength > 32 * 1024 * 1024) throw Error("Model exceeds the 32 MiB Studio asset limit");
    fs.writeFileSync(path.join(dir, "model.glb"), glb);
    fs.writeFileSync(path.join(dir, "preview.png"), session.exportScenePngBytes(512, view));
    process.send({ result: {
      partCount: parts.length,
      parts: parts.slice(0, 48).map(([name, p]) => ({ name, size: p.size, watertight: p.watertight, triangles: p.tris })),
      warnings: [...assemblyWarnings(source, parts), ...(result.warnings ?? []),
        ...session.lint().findings.map(f => f.part + ": " + f.message)].slice(0, 8),
    } });
  } catch (error) {
    let message = error.code === "ERR_MODULE_NOT_FOUND" ? "Install Bantam’s optional dependencies with npm ci --include=optional" : error.message;
    if (message?.includes("mat(): expected mesh"))
      message += '. Apply mat to each mesh in its pipeline, e.g. body = box(1,1,1) | mat("blue", color=(0.1,0.3,0.9)). Share a color tuple between parts if needed.';
    process.send({ error: String(message).slice(0, 1800) });
  } finally { session?.free(); }
});
