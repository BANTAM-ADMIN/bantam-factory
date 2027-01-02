// Plain prompt templates, outside the project. Only an explicit run expands
// one into a user request. No background execution, interpolation or discovery.
import fs from "node:fs";
import path from "node:path";
import { bantamConfigDirectory } from "./config-directory.js";

const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const VALID = /^[a-z][a-z0-9-]{0,39}$/;
const LIMIT = 8192;
const usage = [
  "  /workflow list",
  "  /workflow save <name> <instructions>",
  "  /workflow show <name>",
  "  /workflow run <name> [input for this run]",
  "  /workflow remove <name>",
].join("\n");

function checkedName(value) {
  if (typeof value !== "string" || !VALID.test(value) || RESERVED.test(value))
    throw new Error(
      "Use a name of up to 40 lowercase letters, digits and hyphens, starting with a letter.",
    );
  return value;
}
function checkedText(value) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    !value.isWellFormed() ||
    Buffer.byteLength(value) > LIMIT ||
    /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value)
  )
    throw new Error(
      "Enter plain instructions up to 8 KiB, without control characters.",
    );
  return value.trim();
}

export function workflowStore(root = bantamConfigDirectory()) {
  const dir = path.join(root, "workflows");
  function folder(create) {
    if (create) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    if (create) {
      try {
        fs.mkdirSync(dir, { mode: 0o700 });
      } catch (e) {
        if (e.code !== "EEXIST")
          throw new Error("Cannot create the workflow folder.");
      }
    }
    let info;
    try {
      info = fs.lstatSync(dir);
    } catch (e) {
      if (!create && e.code === "ENOENT") return false;
      throw new Error("Cannot open the workflow folder.");
    }
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("Workflows require a local directory without links.");
    return true;
  }
  function list() {
    if (!folder(false)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".txt"))
      .map((d) => d.name.slice(0, -4))
      .filter((name) => VALID.test(name) && !RESERVED.test(name))
      .sort();
  }
  function file(name) {
    return path.join(dir, checkedName(name) + ".txt");
  }
  function save(name, value) {
    const dst = file(name),
      text = checkedText(value);
    folder(true);
    if (list().length >= 100)
      throw new Error("Remove a workflow to save another. The limit is 100.");
    try {
      fs.writeFileSync(dst, text, { flag: "wx", mode: 0o600 });
    } catch (e) {
      if (e.code === "EEXIST")
        throw new Error("That name is in use. Choose another name.");
      throw new Error("Cannot save the workflow.");
    }
    return { name, text };
  }
  function show(name) {
    const src = file(name);
    if (!folder(false)) throw new Error("Workflow not found.");
    let fd;
    try {
      const stat = fs.lstatSync(src);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > LIMIT)
        throw new Error();
      fd = fs.openSync(
        src,
        fs.constants.O_RDONLY |
          fs.constants.O_NOFOLLOW |
          fs.constants.O_NONBLOCK,
      );
      const current = fs.fstatSync(fd);
      if (
        current.dev !== stat.dev ||
        current.ino !== stat.ino ||
        !current.isFile() ||
        current.nlink !== 1
      )
        throw new Error();
      const buf = Buffer.alloc(LIMIT + 1);
      const size = fs.readSync(fd, buf, 0, buf.length, 0);
      if (size !== stat.size || size > LIMIT) throw new Error();
      return {
        name,
        text: checkedText(
          new TextDecoder("utf-8", { fatal: true }).decode(
            buf.subarray(0, size),
          ),
        ),
      };
    } catch (e) {
      if (e.code === "ENOENT") throw new Error("Workflow not found.");
      throw new Error("Cannot read this workflow as a small, plain text file.");
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  function remove(name) {
    show(name);
    fs.unlinkSync(file(name));
    return { name };
  }
  return { list, show, save, remove };
}

export function expandWorkflow({ name, text }, input = "") {
  return (
    "Saved workflow (" +
    checkedName(name) +
    ")\n" +
    checkedText(text) +
    (input.trim() ? "\n\nInput for this run\n" + input.trim() : "")
  );
}

export function workflowCommand(line, store) {
  const match =
    /^[:/]workflow(?:\s+([a-z]+)(?:\s+(\S+)(?:\s+([\s\S]+))?)?)?$/i.exec(line);
  if (!match)
    return /^[:/]workflow(?:\s|$)/i.test(line) ? { message: usage } : null;
  const [, verb = "list", name, extra = ""] = match;
  try {
    store ??= workflowStore();
    switch (verb.toLowerCase()) {
      case "list": {
        if (name) break;
        const all = store.list();
        return {
          message:
            (all.length
              ? "  Saved workflows\n  " + all.join("\n  ")
              : "  No saved workflows yet.") +
            "\n\n" +
            usage,
        };
      }
      case "save":
        if (!name || !extra) break;
        store.save(name, extra);
        return {
          message:
            "  Saved " + name + ". Use /workflow run " + name + " when ready.",
        };
      case "show":
        if (!name || extra) break;
        return { message: "  " + name + "\n" + store.show(name).text };
      case "remove":
        if (!name || extra) break;
        store.remove(name);
        return { message: "  Removed " + name + "." };
      case "run":
        if (!name) break;
        return { request: expandWorkflow(store.show(name), extra) };
    }
    return { message: usage };
  } catch (e) {
    return {
      message:
        "  " + (e.code ? "Cannot access the workflow folder." : e.message),
    };
  }
}
