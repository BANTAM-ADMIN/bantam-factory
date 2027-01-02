// A small native spelling for an ordinary shell check. Only offer it in
// offline Docker after successful edits and a task that mentions examples.
// Execution, visibility, timeouts, rollback and verification stay with shell.
import { editPaths, turnEditApplied } from "../edit-actions.js";

const eligiblePath = p => typeof p === "string" && p.length <= 180
  && /^(?:[\w][\w.-]*\/)*[\w][\w-]*\.py$/.test(p)
  && p.split("/").every(part => part[0] !== "." && part !== "__pycache__");

export function pythonExamplePaths(task, turns, executor) {
  if (executor?.shellSandbox !== "docker" || executor.shellNetwork !== false
      || !/\b(?:docstrings?|doctests?|worked examples?)\b/i.test(task)) return null;
  const edited = new Set();
  for (const turn of turns) {
    const action = turn.action ?? turn.parsedAction;
    if (!turnEditApplied(turn) || turn.editOutcome?.applied === false) continue;
    if (action.a === "delete_file") { edited.delete(action.p); continue; }
    if (action.a === "move_file") {
      if (edited.delete(action.from)) edited.add(action.to);
      continue;
    }
    for (const p of editPaths(action)) if (typeof p === "string" && p.endsWith(".py")) edited.add(p);
  }
  const paths = [...edited];
  if (!pythonExampleCommand(paths)) return null;
  return paths;
}

export const examplesTool = {
  type: "function",
  function: {
    name: "check_python_examples",
    description: "After editing Python modules, check literal docstring examples across every edited module in one sandboxed run. Supports f(args) == value, f(args) is True and simple >>> examples. Runs the edited code. Still run any required test suite.",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
};

// Read literal operands from Python syntax. Never run a docstring as source.
// Each target has to supply at least one supported case. Unsupported expressions
// are counted and reported, never converted into green assertions.
const runner = String.raw`import ast, pathlib, re, runpy, sys
total = skipped = 0
paths = sys.argv[1:]
for rel in paths:
    path = pathlib.Path(rel)
    if path.resolve() != path.absolute() or not path.is_file() or path.stat().st_size > 262144:
        raise ValueError("unsupported example path: " + rel)
    tree = ast.parse(path.read_bytes(), filename=rel)
    cases = []
    for node in tree.body:
        if not isinstance(node, ast.FunctionDef):
            continue
        lines = (ast.get_docstring(node) or "").splitlines()
        for i, line in enumerate(lines):
            for hit in re.finditer(r"(?<![\w.])" + re.escape(node.name) + r"\s*\(", line):
                try:
                    raw = line[hit.start():].strip().removesuffix(".")
                    item = ast.parse(raw).body[0]
                    if not isinstance(item, ast.Expr):
                        raise ValueError
                    expr = item.value
                    if isinstance(expr, ast.Compare) and len(expr.ops) == 1 and isinstance(expr.ops[0], (ast.Eq, ast.Is)):
                        call, want = expr.left, ast.literal_eval(expr.comparators[0])
                        identity = isinstance(expr.ops[0], ast.Is)
                    elif line[:hit.start()].strip() == ">>>" and i + 1 < len(lines):
                        call, want, identity = expr, ast.literal_eval(lines[i+1].strip()), False
                    else:
                        raise ValueError
                    if not isinstance(call, ast.Call) or not isinstance(call.func, ast.Name) or call.func.id != node.name:
                        raise ValueError
                    if any(k.arg is None for k in call.keywords):
                        raise ValueError
                    args = [ast.literal_eval(x) for x in call.args]
                    kwargs = {k.arg: ast.literal_eval(k.value) for k in call.keywords}
                    cases.append((node.name, args, kwargs, want, identity))
                except (SyntaxError, ValueError, TypeError, IndexError):
                    skipped += 1
    if not cases:
        raise ValueError("no supported examples in " + rel)
    try:
        scope = runpy.run_path(rel)
        for name, args, kwargs, want, identity in cases:
            actual = scope[name](*args, **kwargs)
            if not (actual is want if identity else actual == want):
                raise AssertionError(f"{rel} {name} expected {want!r}, got {actual!r}")
            total += 1
    except SystemExit as err:
        raise ValueError("example run exited early in " + rel) from err
print(f"Checked {total} literal examples in {len(paths)} edited modules. Skipped {skipped} unsupported calls.")
if not skipped:
    print("The parameterized check passed for these examples. Run any other required tests, then summarize briefly. Avoid duplicating the same cases in another script.")
    if len(paths) > 1:
        print(f'Suggested summary when complete: "{total} documented examples passed across {len(paths)} edited modules." Include other test results, exceptions and requested details. Avoid estimating groups or listing individual edits unless requested.')`;

export function pythonExampleCommand(paths) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 64 || !paths.every(eligiblePath)) return null;
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
  const cmd = "python3 -I -B -c " + quote(runner) + " " + paths.map(quote).join(" ");
  return cmd.length <= 12000 ? cmd : null;
}
