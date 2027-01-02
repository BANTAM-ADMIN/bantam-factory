// Local, explicit previews. No shell, model requests, snapshots or recursive indexing.
import fs from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

const maxBytes = 96 * 1024;
const maxEntries = 1500;
const controls = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u;
export const plain = (text) =>
  stripVTControlCharacters(String(text ?? ""))
    .replace(/\r\n/g, "\n")
    .replaceAll("\t", "  ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, "");
export const single = (text) => plain(text).replace(/\n/g, " ");

function allowed(name) {
  return (
    !!name &&
    !name.startsWith(".") &&
    !controls.test(name) &&
    !/[\\/]/.test(name) &&
    !/^(node_modules|__pycache__|id_(rsa|dsa|ed25519|ecdsa))$|\.(pem|key|pfx|p12|kdbx)$/i.test(name)
  );
}

export function projectFiles(workspace) {
  const root = fs.realpathSync(workspace);
  function locate(relative, dir) {
    const parts = relative === "" && dir ? [] : relative.split("/");
    if (parts.some((n) => !allowed(n))) throw Error("Unavailable path");
    let current = root;
    for (const p of parts) {
      current = path.join(current, p);
      if (fs.lstatSync(current).isSymbolicLink()) throw Error("Link");
    }
    if (fs.realpathSync(current) !== current) throw Error("Link");
    const stat = fs.lstatSync(current);
    if (dir ? !stat.isDirectory() : !stat.isFile()) throw Error("Unavailable");
    return { current, stat };
  }
  return {
    list(relative = "") {
      const entries = [];
      let handle;
      try {
        handle = fs.opendirSync(locate(relative, true).current);
        let entry;
        for (let count = 0; (entry = handle.readSync()); count++) {
          if (count === maxEntries) {
            entries.push({ name: "More entries omitted", disabled: true });
            break;
          }
          const { name } = entry;
          if (!allowed(name) || !(entry.isFile() || entry.isDirectory())) continue;
          entries.push({ name, dir: entry.isDirectory(), path: relative ? relative + "/" + name : name });
        }
        entries.sort(
          (a, b) =>
            Number(!!a.disabled) - Number(!!b.disabled) ||
            Number(!!b.dir) - Number(!!a.dir) ||
            a.name.localeCompare(b.name, undefined, { numeric: true }),
        );
      } catch {
        return [{ name: "Folder unavailable", disabled: true }];
      } finally {
        handle?.closeSync();
      }
      return entries;
    },
    preview(relative) {
      let fd;
      try {
        const { current, stat } = locate(relative, false);
        fd = fs.openSync(
          current,
          fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
        );
        const check = fs.fstatSync(fd);
        if (!check.isFile() || check.dev !== stat.dev || check.ino !== stat.ino)
          throw Error("File changed");
        const buf = Buffer.alloc(Math.min(maxBytes, check.size));
        const data = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0));
        if (data.includes(0)) return { error: "Binary file" };
        const clipped = check.size > data.length;
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(data, { stream: clipped });
        const text = plain(decoded).replace(/\n$/, "");
        return { text, clipped, size: check.size };
      } catch (err) {
        return {
          error: err.code === "ERR_ENCODING_INVALID_ENCODED_DATA" ? "No UTF-8 preview" : "File unavailable",
        };
      } finally {
        if (fd != null) fs.closeSync(fd);
      }
    },
  };
}
