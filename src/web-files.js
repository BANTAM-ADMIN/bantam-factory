// Workspace file viewing and image intake for the browser. No agent changes.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const IMAGE_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
};
export function workspaceFile(root, relative = ".") {
  if (typeof relative !== "string" || relative.includes("\0"))
    throw new Error("Invalid file path.");
  const realRoot = fs.realpathSync(root);
  const target = fs.realpathSync(path.resolve(realRoot, relative));
  const rel = path.relative(realRoot, target);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
    throw new Error("Choose a file inside the current workspace.");
  return { target, root: realRoot };
}
export function listWorkspaceFiles(root, relative) {
  const file = workspaceFile(root, relative);
  if (!fs.statSync(file.target).isDirectory())
    throw new Error("Choose a directory.");
  const entries = fs
    .readdirSync(file.target, { withFileTypes: true })
    .filter(
      (entry) => ![".git", ".bantam", "node_modules", "__pycache__"].includes(entry.name) &&
        !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(entry.name),
    )
    .flatMap((entry) => {
      try {
        const relative = path.relative(
          file.root,
          path.join(file.target, entry.name),
        );
        const { target } = workspaceFile(file.root, relative);
        const stat = fs.statSync(target);
        if (!stat.isDirectory() && !stat.isFile()) return [];
        return [
          {
            name: entry.name,
            path: relative,
            directory: stat.isDirectory(),
            size: stat.size,
          },
        ];
      } catch {
        return [];
      }
    })
    .sort(
      (a, b) =>
        Number(b.directory) - Number(a.directory) ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 1000);
  return {
    path: path.relative(file.root, file.target) || ".",
    parent:
      file.target === file.root
        ? null
        : path.relative(file.root, path.dirname(file.target)) || ".",
    entries,
  };
}
export function readWorkspaceFile(root, relative) {
  const { target } = workspaceFile(root, relative);
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw new Error("Choose a regular file.");
  if (stat.size > 20_000_000)
    throw new Error(
      "Browser file inspection is limited to 20 MB. Inspect larger files through the CLI.",
    );
  return {
    data: fs.readFileSync(target),
    type:
      IMAGE_TYPES[path.extname(target).toLowerCase()] ||
      "application/octet-stream",
    name: path.basename(target),
  };
}
export function saveWorkspaceImage(root, data, type) {
  let extension;
  if (
    type === "image/png" &&
    data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    extension = ".png";
  if (
    type === "image/jpeg" &&
    data[0] === 255 &&
    data[1] === 216 &&
    data[2] === 255
  )
    extension = ".jpg";
  if (
    type === "image/webp" &&
    data.subarray(0, 4).toString() === "RIFF" &&
    data.subarray(8, 12).toString() === "WEBP"
  )
    extension = ".webp";
  if (
    type === "image/gif" &&
    /^GIF8[79]a$/.test(data.subarray(0, 6).toString())
  )
    extension = ".gif";
  if (!extension)
    throw new Error("Choose a valid PNG, JPEG, WebP, or GIF image.");
  const realRoot = fs.realpathSync(root);
  const directory = path.join(realRoot, ".bantam", "web-uploads");
  // Validate existing ancestors before creating anything; reject symlinks outside the workspace.
  if (fs.existsSync(path.join(realRoot, ".bantam")))
    workspaceFile(realRoot, ".bantam");
  if (fs.existsSync(directory)) workspaceFile(realRoot, ".bantam/web-uploads");
  fs.mkdirSync(directory, { recursive: true });
  const target = path.join(directory, randomUUID() + extension);
  fs.writeFileSync(target, data, { flag: "wx", mode: 0o600 });
  return {
    path: target,
    relative: path.relative(realRoot, target),
    size: data.length,
  };
}
