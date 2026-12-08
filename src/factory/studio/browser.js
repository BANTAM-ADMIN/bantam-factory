import { spawn, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { sitePath } from "./files.js";
import fs from "node:fs";

export class StudioBrowser {
  constructor(site) {
    this.site = site;
  }
  async frame(action) {
    if (this.pending) throw Error("A browser action is in progress");
    if (action.action === "open") {
      if (
        !fs
          .statSync(sitePath(this.site, action.entry), {
            throwIfNoEntry: false,
          })
          ?.isFile()
      )
        throw Error("Project entry does not exist");
    } else if (!this.child) throw Error("Open a project entry first");
    if (!this.child) this.launch();
    const child = this.child;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.close();
      }, 30000);
      this.pending = {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      child.stdin.write(JSON.stringify(action) + "\n");
    });
  }
  launch() {
    const name = "bantam-browser-" + randomUUID(),
      image =
        process.env.BANTAM_STUDIO_BROWSER_IMAGE || "bantam/studio-browser:1";
    const child = spawn(
      "docker",
      [
        "run",
        "--rm",
        "--pull=never",
        "--name",
        name,
        "--network",
        "none",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--memory=768m",
        // Chromium threads count toward this limit. A 24-CPU playtest peaked at 177.
        "--pids-limit=256",
        "--tmpfs",
        "/tmp:rw,size=192m",
        "-i",
        "-v",
        this.site + ":/site:ro",
        image,
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    this.name = name;
    this.child = child;
    let stderr = "";
    const fail = (err) => {
      if (this.child !== child) return;
      this.pending?.reject(err);
      this.pending = null;
      this.child = null;
    };
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stderr.on("data", (b) => {
      stderr = (stderr + b).slice(-1400);
    });
    child.on("close", () =>
      fail(Error(stderr.trim() || "Browser cell closed")),
    );
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (this.child !== child || !this.pending) return;
      const p = this.pending;
      this.pending = null;
      try {
        const r = JSON.parse(line);
        if (r.error || (!r.data && !r.frameError)) throw Error(r.error || "Missing screenshot");
        p.resolve(r);
      } catch (e) {
        p.reject(e);
      }
    });
  }
  async close() {
    if (!this.child) return;
    this.pending?.reject(Error("Browser session closed"));
    this.pending = null;
    const child = this.child,
      name = this.name;
    this.child = null;
    child.stdin.end();
    await new Promise((resolve) =>
      execFile("docker", ["rm", "-f", name], { timeout: 6000 }, resolve),
    );
    child.kill();
  }
}
