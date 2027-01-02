import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { saveExamples } from "../src/save-examples.js";

const cli = fileURLToPath(new URL("../bin/bantam.js", import.meta.url));
const hasPython = spawnSync("python3", ["-V"]).status === 0;
const py = { skip: !hasPython && "Python unavailable" };
function project(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "example-test-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const workspace = path.join(home, "a project");
  fs.mkdirSync(workspace);
  const file = p => path.join(workspace, p);
  const write = (p, data) => fs.writeFileSync(file(p), data);
  const save = (files, options = {}) => saveExamples({ _: ["save-examples", ...files], workspace, ...options });
  const run = (...args) => spawnSync("python3", ["-I", "-B", ...args], { cwd: workspace, encoding: "utf8" });
  const command = (...args) => spawnSync(process.execPath, [cli, ...args], {
    env: { PATH: process.env.PATH, HOME: home, BANTAM_HOME: path.join(home, ".bantam"),
      BANTAM_GPU_HANDOFF: "off", BANTAM_ENDPOINT: "http://127.0.0.1:1" },
    cwd: workspace, encoding: "utf8", timeout: 20000,
  });
  return { file, write, workspace, save, run, command };
}
const source = `def scale(a, factor=2):
    """scale(3) == 6
    scale(4, factor=3) == 12
    >>> scale(8)
    16
    scale(open('unwanted','w')) == 2
    """
    return a * factor
`;

test("capture is static, and test expectations survive changes to code and documentation", py, t => {
  const { file, write, save, run } = project(t);
  fs.mkdirSync(file("lib"));
  write("unit.py", source + "raise RuntimeError('must not import during export')\n");
  write("lib/check.py", 'def accepts(xs):\n    """accepts([]) is False"""\n    return bool(xs)\n');
  const files = ["unit.py", "lib/check.py", "unit.py"];
  const out = "test_units.py";
  const { preview } = save(files);
  assert.ok(!fs.existsSync(file(out)));
  assert.match(preview, /omitted during capture: 1/);
  assert.doesNotMatch(preview, /must not import|unwanted/);
  assert.match(save(files, { out }).message, /4 examples from 2 modules\. Skipped 1/);
  assert.equal(fs.readFileSync(file(out), "utf8"), preview);
  write("unit.py", source);
  const result = run(out);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /OK/);
  assert.ok(!fs.existsSync(file("unwanted")));
  write("unit.py", "def scale(a, factor=2): return a\n");
  write("lib/check.py", "def accepts(xs): return 0\n");
  const failed = run(out);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /failures=4/);
  assert.match(failed.stderr, /scale/);
  assert.match(failed.stderr, /accepts/);
});

test("data in literal arguments is never pasted as a statement", py, t => {
  const { file, write, save, run } = project(t);
  write("say.py", `def say(*args):
    """say("') ; open('unwanted','w') #", {"\\u00e9": b'hi'}) == "yes" """
    return "yes"
`);
  assert.match(save(["say.py"], { out: "test_say.py" }).message, /1 example from 1 module\. Skipped 0/);
  const result = run("test_say.py");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!fs.existsSync(file("unwanted")));
});

test("an unsupported module fails the whole export without touching existing files", py, t => {
  const { file, write, save } = project(t);
  const out = "test_old.py";
  write("unit.py", source);
  write("blank.py", "def none(): pass");
  assert.throws(() => save(["unit.py", "blank.py"], { out }), /no supported examples/);
  assert.ok(!fs.existsSync(file(out)));
  write(out, "mine\n");
  assert.throws(() => save(["unit.py"], { out }), /EEXIST/);
  assert.equal(fs.readFileSync(file(out), "utf8"), "mine\n");
  fs.symlinkSync("unit.py", file("link.py"));
  assert.throws(() => save(["link.py"]), /unsupported example path/);
  assert.throws(() => save(["unit.py"], { out: "link.py" }), /EEXIST/);
  assert.equal(fs.readFileSync(file("unit.py"), "utf8"), source);
  for (const name of ["../outside.py", "a/../unit.py", "-q.py", ".hidden.py", "/tmp/foreign.py"]) {
    assert.throws(() => save([name]));
    assert.throws(() => save(["unit.py"], { out: name }));
  }
  assert.throws(() => save([]));
  assert.throws(() => save(["unit.py"], { out: true }));
  assert.throws(() => save(["unit.py"], { output: "mistake.py" }));
});

test("CLI previews, large piped output and no-clobber export work with an offline endpoint", py, t => {
  const { file, write, command, run } = project(t);
  const body = Array.from({ length: 700 }, (_, n) => "    twice(" + n + ") == " + (2 * n)).join("\n");
  write("f.py", 'def twice(x):\n    """\n' + body + '\n    """\n    return 2*x\n');
  const preview = command("save-examples", "f.py");
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(preview.stdout.length > 16384);
  assert.ok(preview.stdout.endsWith("    unittest.main()\n"));
  assert.doesNotMatch(preview.stderr, /model:|not reachable/i);
  const dest = "test_examples.py";
  const generated = command("save-examples", "f.py", "--out", dest);
  assert.equal(generated.status, 0, generated.stderr);
  assert.match(generated.stdout, /700 examples from 1 module/);
  assert.equal(fs.readFileSync(file(dest), "utf8"), preview.stdout);
  assert.equal(run(dest).status, 0);
  assert.equal(command("save-examples", "f.py", "--out", dest).status, 2);
});

test("an explicit workspace is used for both reading and saving", py, t => {
  const { command, write, file } = project(t);
  fs.mkdirSync(file("other project"));
  write("other project/scale.py", source);
  const result = command("save-examples", "scale.py", "--workspace", "other project", "--out", "test_it.py");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.existsSync(file("other project/test_it.py")));
  assert.ok(!fs.existsSync(file("test_it.py")));
  assert.equal(command("save-examples", "scale.py", "--workspace", "other project", "--out").status, 2);
});

test("run browsing and reports work with no model endpoint", t => {
  const { command, file, write } = project(t);
  fs.mkdirSync(file(".bantam/runs"), { recursive: true });
  assert.equal(command("runlens", "--help").status, 0);
  assert.equal(command("runlens").status, 2);
  const name = ".bantam/runs/exercise.json";
  write(name, JSON.stringify({ task: "Read one page", turns: [], done: true }));
  for (const args of [["runs"], ["runs", "--chat-storage", "home"], ["runlens", name, "--json"]]) {
    const result = command(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /model:|not reachable/i);
    if (args.length === 1) assert.match(result.stdout, /exercise\.json/);
    if (args.includes("home")) assert.doesNotMatch(result.stdout, /exercise\.json/);
    if (args[0] === "runlens") assert.ok(JSON.parse(result.stdout));
  }
});

test("local reports skip model discovery even without a configured endpoint", t => {
  const { workspace, file, write } = project(t);
  write("record-requests.mjs", [
    'import fs from "node:fs";',
    'globalThis.fetch = async () => {',
    '  fs.appendFileSync("unexpected-fetch", "request");',
    '  throw new Error("No model");',
    '};',
  ].join("\n"));
  write("log.json", JSON.stringify({ task: "Check units", turns: [], done: true }));
  write("units.py", source);
  const commands = [["runs"], ["runlens", "log.json", "--json"]];
  if (hasPython) commands.push(["save-examples", "units.py"]);
  for (const args of commands) {
    const result = spawnSync(process.execPath, ["--import", "./record-requests.mjs", cli, ...args], {
      env: { PATH: process.env.PATH, HOME: workspace, BANTAM_HOME: file(".bantam"), BANTAM_GPU_HANDOFF: "off" },
      cwd: workspace, encoding: "utf8", timeout: 20000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!fs.existsSync(file("unexpected-fetch")), args[0]);
  }
});
