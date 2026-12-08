import fs from "node:fs";
import path from "node:path";

const textTypes = new Set([".html", ".css", ".js", ".mjs", ".json", ".svg", ".sculta", ".py"]);
const types = new Set([
  ...textTypes,
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".avif",
  ".gif",
  ".woff",
  ".woff2",
  ".mp3",
  ".wav",
  ".ogg",
  ".mp4",
  ".webm",
  ".wasm",
  ".glb",
  ".blend",
  ".txt",
]);
export function sitePath(root, name, { textOnly = false } = {}) {
  if (typeof name === "string") name = name.replace(/^\.\//, "");
  if (
    typeof name !== "string" ||
    name.length > 240 ||
    !name
      .split("/")
      .every(
        (s) => /^[a-z0-9_][a-z0-9_. -]*$/i.test(s) && s !== "node_modules",
      ) ||
    !(textOnly ? textTypes : types).has(path.extname(name).toLowerCase())
  )
    throw Error("Expected a relative public project filename");
  const target = path.join(root, name);
  let cur = root;
  for (const part of name.split("/")) {
    cur = path.join(cur, part);
    if (fs.lstatSync(cur, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error("Project symlinks are unsupported");
  }
  return target;
}
export function projectFiles(root) {
  const names = [];
  function walk(dir) {
    for (const e of fs.readdirSync(path.join(root, dir), {
      withFileTypes: true,
    })) {
      if (
        !/^[a-z0-9_][a-z0-9_. -]*$/i.test(e.name) ||
        e.name === "node_modules"
      )
        continue;
      const name = path.posix.join(dir, e.name);
      if (e.isDirectory()) walk(name);
      else if (e.isFile() && types.has(path.extname(name).toLowerCase()))
        names.push(name);
    }
  }
  walk("");
  return names.sort();
}
export function seedSite(source, dest) {
  if (path.resolve(source) === path.resolve(dest))
    throw Error("Seed and candidate must differ");
  const files = projectFiles(source);
  let total = 0;
  for (const name of files) {
    const original = sitePath(source, name),
      target = sitePath(dest, name);
    total += fs.statSync(original).size;
    if (total > 512 * 1024 * 1024 || files.length > 8192)
      throw Error("Supply a smaller public project directory");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(original, target, fs.constants.COPYFILE_EXCL);
  }
}
