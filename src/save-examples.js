// Turn the same literal examples used by the offline checker into a portable
// unittest. No model, project import, shell or generated program runs on export.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { exampleDiscovery, pythonExampleCommand } from "./logic/python-examples.js";

export const usage = `bantam save-examples <module.py> ... [--workspace .] [--out test_examples.py]
  Preview a Python unittest made from literal examples in function docstrings.
  --out creates one new file at the project root. Existing files are never replaced.
  The saved test runs project code. Review it before running in a trusted workspace.`;

// Run the parser in isolated mode. Only serialize Python literals whose
// representation round trips. Keep the exported runner independent of future
// changes to the source docstrings.
const collect = String.raw`import ast, json, pathlib, re, sys
skipped = 0
found = []
size = 0
for rel in sys.argv[1:]:
    path = pathlib.Path(rel)
    if path.resolve() != path.absolute() or not path.is_file() or path.stat().st_size > 262144:
        raise ValueError("unsupported example path: " + rel)
    size += path.stat().st_size
    if size > 4194304:
        raise ValueError("example sources exceed 4 MiB")
${exampleDiscovery}
    literals = []
    for case in cases:
        encoded = ascii(case)
        if ast.literal_eval(encoded) != case:
            raise ValueError("unsupported literal in " + rel)
        literals.append(encoded)
    found.append([rel, literals])
print(json.dumps({"files": found, "skipped": skipped}))`;

function render(files, skipped) {
  const modules = files.map(([rel, cases]) => {
    const rows = cases.map(line => `        ${line},`).join("\n");
    return `    (${JSON.stringify(rel)}, [\n${rows}\n    ]),`;
  }).join("\n");
  return `"""Regression checks captured by Bantam. Running this file executes project code."""
from pathlib import Path
import runpy
import unittest


# Each row contains the function name, arguments, keyword arguments,
# expected value and whether to compare by identity.
# Unsupported examples omitted during capture: ${skipped}
EXAMPLES = [
${modules}
]


class TestExamples(unittest.TestCase):
    def test_saved_examples(self):
        root = Path(__file__).resolve().parent
        for rel, cases in EXAMPLES:
            module = root / rel
            if module.resolve() != module:
                self.fail("A module now uses a symlink: " + rel)
            functions = runpy.run_path(str(module))
            for name, args, kwargs, expected, identity in cases:
                with self.subTest(module=rel, function=name, arguments=args, keywords=kwargs):
                    result = functions[name](*args, **kwargs)
                    if identity:
                        self.assertIs(result, expected)
                    else:
                        self.assertEqual(result, expected)


if __name__ == "__main__":
    unittest.main()
`;
}

export function saveExamples(args) {
  const files = [...new Set(args._.slice(1))];
  const out = args.out;
  if (!pythonExampleCommand(files) || Object.keys(args).some(k => !["_", "workspace", "out"].includes(k))) {
    throw new Error(usage);
  }
  if (args.workspace !== undefined && (typeof args.workspace !== "string" || !args.workspace)) {
    throw new Error("--workspace needs a directory.");
  }
  if (out !== undefined && (typeof out !== "string" || !/^[a-zA-Z_]\w{0,158}\.py$/.test(out))) {
    throw new Error("--out needs a Python filename at the project root, such as test_examples.py.");
  }
  const cwd = fs.realpathSync(args.workspace ?? ".");
  const p = spawnSync("python3", ["-I", "-S", "-B", "-c", collect, ...files], {
    cwd, timeout: 15000, encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
  });
  if (p.error?.code === "ENOENT") throw new Error("Install Python 3.9 or newer to save examples.");
  if (p.error) throw p.error;
  if (p.status !== 0) {
    const reason = p.stderr?.trim().split("\n").at(-1) || "";
    throw new Error(/^ValueError: (?:no supported|unsupported|example sources)/.test(reason)
      ? reason.slice(12) : "Could not parse the selected Python sources.");
  }
  const rows = JSON.parse(p.stdout);
  const content = render(rows.files, rows.skipped);
  if (out === undefined) return { preview: content };
  // Write only after every requested module was parsed successfully.
  fs.writeFileSync(path.join(cwd, out), content, { flag: "wx", mode: 0o600 });
  const count = rows.files.reduce((n, [, cases]) => n + cases.length, 0);
  const examples = count === 1 ? "1 example" : `${count} examples`;
  const modules = files.length === 1 ? "1 module" : `${files.length} modules`;
  return { message: `Saved ${out} with ${examples} from ${modules}. Skipped ${rows.skipped}. Review before running. Tests have not run.` };
}
