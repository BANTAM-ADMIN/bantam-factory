import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  listWorkspaceFiles,
  readWorkspaceFile,
  saveWorkspaceImage,
} from "../src/web-files.js";

test("workspace inspection reads real files and blocks traversal and symlink escapes", (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-web-files-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "workspace");
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(root, "images"));
  fs.mkdirSync(path.join(root, ".bantam"));
  fs.writeFileSync(path.join(root, "hello.txt"), "Hello, factory.");
  fs.writeFileSync(path.join(base, "outside.txt"), "private");
  fs.symlinkSync(path.join(base, "outside.txt"), path.join(root, "escape.txt"));
  const listing = listWorkspaceFiles(root, ".");
  assert.equal(listing.entries[0].name, "images");
  assert.equal(listing.entries.some((entry) => entry.name === ".bantam"), false);
  assert.equal(
    listing.entries.some((e) => e.name === "escape.txt"),
    false,
  );
  assert.equal(
    readWorkspaceFile(root, "hello.txt").data.toString(),
    "Hello, factory.",
  );
  assert.throws(
    () => readWorkspaceFile(root, "../outside.txt"),
    /inside the current workspace/,
  );
  assert.throws(
    () => readWorkspaceFile(root, "escape.txt"),
    /inside the current workspace/,
  );
  assert.equal(listWorkspaceFiles(root, "images").parent, ".");
});

test("browser image intake validates bytes, preserves images, and rejects external upload directories", (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-web-images-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "workspace");
  fs.mkdirSync(root);
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  const saved = saveWorkspaceImage(root, image, "image/png");
  assert.deepEqual(fs.readFileSync(saved.path), image);
  assert.match(saved.relative, /\.bantam\/web-uploads\/.*\.png/);
  assert.equal(readWorkspaceFile(root, saved.relative).type, "image/png");
  assert.throws(
    () =>
      saveWorkspaceImage(
        root,
        Buffer.from("<script>bad</script>"),
        "image/png",
      ),
    /valid PNG/,
  );
  fs.rmSync(path.join(root, ".bantam"), { recursive: true });
  fs.mkdirSync(path.join(base, "external"));
  fs.symlinkSync(path.join(base, "external"), path.join(root, ".bantam"));
  assert.throws(
    () => saveWorkspaceImage(root, image, "image/png"),
    /inside the current workspace/,
  );
  assert.deepEqual(fs.readdirSync(path.join(base, "external")), []);
});
