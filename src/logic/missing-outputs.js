// The task names the files it wants. Check they are there.
//
// TB2 rstan-to-pystan (2026-08-21). The task lists four outputs by absolute path
// under "Save the results to these files:". The run converted the R script, ran
// the sampler, and then — visibly, in its own stream —
//
//     ls -la /app/alpha_est.csv /app/sigma_est.csv …
//
// and called done three times anyway. None of the four files existed. It used
// 21 minutes of a 120-minute budget, so nothing cut it short; it simply stopped.
// The grader's very first assertion is that those files exist.
//
// `verify-outputs` is a prompt RULE that says exactly this, and it was in the
// rule set. The 2026-07-30 poka-yoke table already recorded the general finding
// that the advisory form of a fact fires and is ignored while the gate form is
// acted on — the same reason task-coverage ships only as a gate. This is the
// enforced half.
//
// Deliberately narrow, in the spirit of task-coverage: the obligation comes from
// the task's OWN literal text, never from classification. A path is required
// only when the task states it with an extension AND states it in an output
// context — after a write/save/produce verb, or in a bullet list introduced by
// one. Input paths the task merely mentions create no obligation.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

// "write it to X", "save the results to these files:", "produce Y", "output to Z"
// `output` as a bare word is too weak: dna-insert says "a desired output
// plasmid", which is a noun about biology, and matching it dragged the INPUT
// sequences.fasta in as a deliverable. Require it to be followed, in the same
// sentence, by something that makes it about a FILE.
// A method call such as invoice.generate() describes an API. It is
// independent of any actual write instruction later in the sentence.
const OUTPUT_VERB = /(?<!\.)\b(?:writ(?:e|ing|ten)|sav(?:e|ing|ed)|stor(?:e|ing|ed)|produc(?:e|ing|ed)|creat(?:e|ing|ed)|emit|generat(?:e|ing|ed)|dump|export)\b(?!\s*\(\s*\))|(?<!\.)\boutput\b(?=[^.]*\b(?:file|to|as|into|titled|named)\b)/i;
// A path with a file extension: /app/alpha_est.csv, ./out/result.txt, answer.txt
const PATH_RE = /(?:^|[\s'"`(=])((?:\/|\.\/)?(?:[\w.-]+\/)*[\w-]+(?:\.[\w-]+)*\.[A-Za-z0-9]{1,8})(?=$|[\s'"`),.;:])/g;
const BULLET = /^\s*(?:[-*+•]|\d+[.)])\s/;
// The author DESCRIBING what they handed you, not asking you for anything.
// query-optimize (2026-08-21) says "I implemented a sql query but it is not
// optimized. I have saved it in /app/my-sql-query.sql." — "saved" is an output
// verb and that path is an INPUT. Without this, the gate demands the run rewrite
// the file it was given to optimize, and blocks a correct done twice.
const PROVIDED = /\b(?:I|we)\s+(?:have\s+)?(?:saved|placed|put|stored|written|created|provided|implemented|included|added)\b|\bI've\b|\bwe've\b|\byou\s+are\s+given\b|\bis\s+(?:located|provided|saved|stored|included)\b|\bhas\s+been\s+(?:saved|placed|provided)\b|\bI\s+have\b|\bcontain(?:s|ing)\b|\bthe\s+file\s+titled\b/i;

/**
 * Paths the task literally demands as OUTPUT. Narrow by construction: a line
 * must either carry an output verb itself, or be a bullet under a line that did.
 */

// A curated extension whitelist is silent on anything it has not seen, and a
// missed deliverable costs a WHOLE RUN rather than two rejections.
//
// write-compressor (2026-08-22): the task says "Write me data.comp ... running
// cat data.comp | /app/decomp gives exactly data.txt". `.comp` is not on the
// list, so the required output was invisible while data.txt -- an INPUT -- was
// demanded in its place. The run spent 48 turns and never created data.comp;
// nothing ever said so, because the done-gate that would have caught it is only
// reached by runs that call done, and this one timed out.
//
// So accept a bare token when the task's OWN text uses it as a file: as the
// operand of a file command, piped from, or under a directory. That keeps the
// module's rule (obligation comes from literal text, never classification)
// while removing the whitelist's silence.
const FILE_COMMAND = /(?:^|[\s(`'"])(?:cat|ls|rm|cp|mv|head|tail|wc|chmod|touch|gzip|gunzip|open|read|write|source)\s+(?:[^\s|;]*\/)?/;
// A shell pipeline uses a single bar. A logical OR such as
// "export function f(p) { return p.items || [] }" gives no file evidence.
function usedAsFile(text, token) {
  const t = String(token).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${FILE_COMMAND.source}${t}(?![\\w.])`).test(text)
    || new RegExp(`\\b${t}\\s*\\|(?!\\|)`).test(text)
    || new RegExp(`\\/${t}(?![\\w.])`).test(text);
}

// A software interface's effects are not build-time deliverables. Keep this
// distinction local to the output clause/paragraph: merely mentioning a CLI
// elsewhere in a task must not excuse an explicitly requested result file.
// In particular, no filename/placeholder spelling (NAME, name, etc.) decides
// whether a file is owed.
function runtimeOutputClaim(scope, paragraph, pathIndex = scope.length) {
  // A coordinated, independent instruction starts a new actor scope. The CLI
  // in "... when invoked, and also write README.md" does not own the README.
  const beforePath = scope.slice(0, pathIndex)
    .split(/(?:[,;]\s*(?:and|but|also|then)\b|\band\s+(?:also|then)\b)/i).at(-1);
  const verbs = [...beforePath.matchAll(new RegExp(OUTPUT_VERB.source, "gi"))];
  const verb = verbs.at(-1);
  if (!verb) return false;
  const beforeVerb = beforePath.slice(0, verb.index);
  // "Build a CLI that must write ...", "the function should save ...".
  // An initial "Write a script at script.js" does NOT have a runtime actor
  // before its output verb and remains an explicit source-file obligation.
  if (/\b(?:cli|command|program|script|function|method|constructor|service|endpoint|handler)(?:\s+(?:in|at|called|named)\s+\S+)?\s+(?:(?:that|which)\s+)?(?:must|should|will|shall|to)\s*(?:(?:always|also|only|automatically|durably)\s+)?$/i.test(beforeVerb)) return true;
  if (/\b(?:when|whenever|upon|during|on)\b[^.!?\n]{0,100}\b(?:invoked|called|executed|startup|requests?|invocation)\b[^.!?\n]*$/i.test(beforeVerb)) return true;

  // Some interface specifications use imperatives in a paragraph defining the
  // command's output: "Store each snapshot at ... . A successful `snapshot`
  // prints ... on stdout and exits 0." Both the instance quantifier and the
  // explicit command/result contract are required; an unrelated direct ask
  // such as "Also write README.md" in the same paragraph still counts.
  return /^\s*(?:[-*+•]|\d+[.)])?\s*(?:store|save|write|create|produce|emit|generate)\s+(?:each|every)\b/i.test(beforePath)
    && /\b(?:successful|failed)\s+`[^`\n]+`[^.\n]{0,200}\b(?:stdout|stderr|exits?\s+\d+)\b/i.test(paragraph);
}

// "Write X containing ..." describes X, even if the description mentions
// other files. Resume at a separate output request, never at a reference.
const NEXT_OUTPUT = new RegExp(
  "(?:[,;]\\s*|\\band\\s+)(?:(?:also|then)\\s+)?(?=(?:" + OUTPUT_VERB.source + ")\\s)", "i",
);

function outputScopes(sentence) {
  if (!OUTPUT_VERB.test(sentence)) return [];
  if (!/\bcontaining\b/i.test(sentence)) return PROVIDED.test(sentence) ? [] : [sentence];
  const scopes = [];
  for (const clause of sentence.split(NEXT_OUTPUT)) {
    const before = clause.split(/\bcontaining\b/i, 1)[0];
    if (!OUTPUT_VERB.test(before) || PROVIDED.test(before)) continue;
    // A location qualifier belongs to the output, even when its
    // description starts with "containing" and mentions other files.
    const target = before.replace(/\s+in (?:the )?(?:(?:project|repository|repo|workspace) )?root\s*$/i, "");
    if (before === clause || /\.[a-z0-9]{1,8}[`"')]*\s*$/i.test(target)) scopes.push(target);
  }
  return scopes;
}

// Only the operand of an explicit instruction is a source. Preserve passive
// output requests such as "labels.csv should be written" and output lists.
function inputOperand(scope, start, link) {
  const lead = scope.slice(0, start).slice(-240);
  // A leading source also precedes the output verb in "From X, create Y".
  // An input must never count as evidence of a requested shell output.
  if (/^\s*(?:(?:please|first)\s+)?(?:from|using|read|load|parse)\s+(?:(?:the|input|source|file|supplied|provided)\s+)*['`"(]*$/i.test(lead)) return true;
  // Run a supplied program, then save its output. An output verb later
  // in this instruction cannot make the executable another deliverable.
  if (/\b(?:run|execute|invoke)\s+[`"']?(?:(?:python(?:[23](?:\.\d+)?)?|node|ruby|bash|sh|deno(?:\s+run)?)\s+(?:-[a-zA-Z]+\s+)*)?[`"']?$/i.test(lead)) return true;
  // A qualifier can intervene between the artifact and the input
  // ("write X for <target> using Y"). Do not swallow a new output clause.
  if (link && /^[`"')]*\s+for\s+[^,;.!?\n]{1,90}?\s+(?:using|from)\s+(?:(?:the|input|source|file|supplied|provided)\s+)*[`"'(]*$/i.test(link)
      && !OUTPUT_VERB.test(link)) return true;
  return /^[`"')]*\s+(?:for|from|using)\s+(?:(?:the|input|source|file|supplied|provided)\s+)*[`"'(]*$/i.test(link);
}

// Never ask for a deletion operand to be recreated. This only classifies
// a mention. It neither deletes files nor treats a missing file as proof.
// An explicit request to recreate the very same path still counts.
function removalOperand(lead, link, continuing) {
  if (/\b(?:delet(?:e|ing)|remov(?:e|ing)|unlink(?:ing)?)\s+(?:(?:the|old|obsolete|unused|vendored|file|files|module|modules)\s+){0,5}['`"(]*$/i.test(lead)) return true;
  return continuing && /^[`"')]*\s*(?:,\s*(?:and\s+)?|and\s+)['`"(]*$/i.test(link);
}

export function requiredOutputPaths(task) {
  const text = String(task ?? "");
  if (!text) return [];
  const out = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    let inOutputList = false;
    for (const line of paragraph.split("\n")) {
      const isBullet = BULLET.test(line);
      const hasVerb = OUTPUT_VERB.test(line);
      // A bullet inherits the list context; any non-bullet line resets it unless
      // it opens a new one.
      if (!isBullet) inOutputList = hasVerb && /:\s*$/.test(line.trim())
        && !runtimeOutputClaim(line, paragraph);
      const collect = hasVerb || (isBullet && inOutputList);
      if (!collect) continue;
      // Scope to the SENTENCE that carries the verb, not the whole line. tune-mjcf
      // says "The initial model is at /app/model_ref.xml and should remain
      // unchanged. Tuned mjcf should be saved as /app/model.xml." — line scope
      // would demand the input file too. A bullet under an output list is already
      // scoped by its list, so it keeps the whole line.
      // A period inside "e.g." or "vs." is not a sentence end. count-dataset-tokens
      // writes `(e.g. "1000000") to the file /app/answer.txt`, and splitting there
      // severed the verb from the path, so require a capital letter after the break.
      const sentences = line.split(/(?<=\.)\s+(?=[A-Z])/);
      const scopes = (isBullet && inOutputList && !hasVerb)
        ? [line]
        : sentences.flatMap(outputScopes);
      for (const scope of scopes) {
        PATH_RE.lastIndex = 0;
        let removing = false;
        let m, previousPathEnd = null;
        while ((m = PATH_RE.exec(scope)) !== null) {
          const p = m[1];
          if (runtimeOutputClaim(scope, paragraph, m.index)) continue;
          // A bare extension-looking token that is really a module or a command
          // ("numpy.random", "pip.conf") is not a deliverable path; require either
          // a directory separator or a plainly file-ish extension.
          // A BARE filename (no directory) needs a plainly file-ish extension, or
          // "numpy.random" and "os.path" become deliverables. Kept as a curated
          // whitelist rather than a pattern: a missed detection is silent, a false
          // one costs a correct run two rejections.
          if (!p.includes("/")
            && !/\.(?:csv|tsv|txt|json|jsonl|xml|md|html|png|jpe?g|svg|yaml|yml|toml|ini|cfg|conf|log|out|bin|pdf|zip|gz|tar|parquet|sqlite|db|wav|mp4|fasta|fa|fastq|sql|tex|gcode|stl|obj|c|h|py|js|sh)$/i.test(p)
            && !usedAsFile(text, p)) continue;
          const start = PATH_RE.lastIndex - p.length;
          const link = previousPathEnd === null ? "" : scope.slice(previousPathEnd, start);
          previousPathEnd = PATH_RE.lastIndex;
          removing = removalOperand(scope.slice(Math.max(0, start - 240), start), link, removing);
          if (removing) continue;
          if (inputOperand(scope, start, link)) continue;
          if (!out.includes(p)) out.push(p);
        }
      }
    }
  }
  return out;
}

// In the arena the workspace IS /app, so "/app/out.csv" and "out.csv" name the
// same file. Anywhere else they do not, and a task that says "/app/out.csv" is
// satisfied by the run writing out.csv into whatever workspace it was given —
// which is exactly what the harness tells it to do. So an absolute path under a
// container root is also tried relative to the workspace before it is called
// missing. Checking only the literal absolute path would make this gate fire on
// every correctly-finished run outside a container.
const CONTAINER_ROOTS = new Set(["app", "workspace", "work", "srv", "data", "home"]);

function candidates(p, workspace) {
  const ws = workspace || ".";
  const out = [];
  if (path.isAbsolute(p)) {
    out.push(p);
    const parts = p.replace(/^\/+/, "").split("/");
    if (parts.length > 1 && CONTAINER_ROOTS.has(parts[0])) {
      out.push(path.resolve(ws, parts.slice(1).join("/")));
    }
    out.push(path.resolve(ws, parts.join("/")));
  } else {
    out.push(path.resolve(ws, p));
  }
  return out;
}

// Only a real current workspace file can establish authorship. A tool's text,
// a matching basename, or the contents of an old read are insufficient.
function matchesFileReceipt(turn, target, samePath) {
  const fingerprints = turn.workspaceCoherence?.fingerprints;
  if (!fingerprints || typeof fingerprints !== "object" || Array.isArray(fingerprints)) return false;
  const matching = Object.entries(fingerprints).filter(([file]) => samePath(file));
  if (matching.length !== 1 || !/^file:\d+:\d+:[a-f0-9]{64}$/.test(matching[0][1])) return false;
  const stat = fs.lstatSync(target);
  if (!stat.isFile() || stat.size === 0 || stat.size > 64 * 1024 * 1024) return false;
  const bytes = fs.readFileSync(target);
  const current = `file:${stat.mode}:${bytes.length}:${crypto.createHash("sha256").update(bytes).digest("hex")}`;
  return current === matching[0][1];
}

// Count a named shell output for the empty-work gate. Command success is
// evidence of authorship here, never a passing verification. A shell edit
// invalidates prior checks by design. Its original completion is still known.
export function hasCurrentShellOutput(turns, task, workspace) {
  if (!workspace || !Array.isArray(turns) || !turns.some(t => t?.shellChangedPaths?.length)) return false;
  try {
    const root = fs.realpathSync(workspace);
    for (const file of requiredOutputPaths(task)) {
      const rel = file.replace(/^\/(?:app|workspace)\//, "");
      if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes("..")) continue;
      const target = path.resolve(root, rel);
      const samePath = name => typeof name === "string" && name.length > 0
        && path.resolve(root, name) === target;
      for (let i = turns.length - 1; i >= 0; i--) {
        const turn = turns[i];
        if (turn?.workspaceCoherence?.pendingPaths?.some(samePath)) break;
        if (!turn?.shellChangedPaths?.some(samePath)) continue;
        const exec = turn.shellExecution;
        if (exec?.exitCode !== 0 || exec.error || exec.blocked || exec.timedOut || exec.interrupted
            || exec.bufferExceeded || exec.workspaceReadOnly || turn.controllerStop
            || turn.shellScopeRollback?.violations?.length || turn.shellScopeRollback?.restored?.some(samePath)) break;
        if (fs.realpathSync(target) === target && matchesFileReceipt(turn, target, samePath)) return true;
        break;
      }
    }
  } catch { /* Missing or uninspectable files cannot establish a current write. */ }
  return false;
}

// Resume starts a new wall clock, not a new authorship history. Reuse the
// controller's successful edit outcome plus its SAME-turn byte fingerprint;
// an action, a claimed write, or a later read snapshot does not establish this.
// This is only an old-mtime exception, never correctness/verification proof.
function recordedCurrentEdit(turns, full, workspace) {
  if (!Array.isArray(turns)) return false;
  try {
    const root = fs.realpathSync(workspace), target = path.resolve(full);
    const relative = path.relative(root, target);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
        || fs.realpathSync(target) !== target) return false;
    const samePath = candidate => typeof candidate === "string" && candidate.length > 0
      && path.resolve(root, candidate) === target;
    for (let index = turns.length - 1; index >= 0; index--) {
      const turn = turns[index];
      if (turn?.shellChangedPaths?.some(samePath) || turn?.workspaceCoherence?.pendingPaths?.some(samePath)) return false;
      const edit = turn?.editOutcome;
      if (!edit?.applied || !Array.isArray(edit.paths) || !edit.paths.some(samePath)) continue;
      if (edit.applied !== true || edit.reason !== "applied" || turn.editApplied === false
          || turn.controllerStop || turn.shellScopeRollback?.violations?.length
          || edit.invalidated || edit.blocked) return false;
      return matchesFileReceipt(turn, target, samePath);
    }
  } catch { /* Unknown provenance cannot waive the old-mtime finding. */ }
  return false;
}

/**
 * Returns "missing" | "empty" | "untouched" | null.
 *
 * "untouched" is the case query-optimize (2026-08-21) exposed: the grader reads
 * /app/my-sql-query.sql, the image SHIPS that path as a stub, and the run was
 * developing in sol.sql. The file exists and is non-empty, so an existence check
 * passes while the deliverable was never written. A required output older than
 * the run that was asked to produce it is not a deliverable.
 */
function problem(p, workspace, runStartedAt, turns) {
  try {
    let sawEmpty = false;
    let sawStale = false;
    for (const full of candidates(p, workspace)) {
      if (!fs.existsSync(full)) continue;
      const st = fs.statSync(full);
      if (st.isDirectory()) return null;
      if (st.size === 0) { sawEmpty = true; continue; }
      // Allow a second of slack: mtime resolution and the clock read are not
      // the same instant, and a false "untouched" is worse than a missed one.
      if (runStartedAt && st.mtimeMs < runStartedAt - 1000
          && !recordedCurrentEdit(turns, full, workspace)) { sawStale = true; continue; }
      return null;                     // present, non-empty, written by this run
    }
    if (sawStale) return "untouched — it predates this run, so you never wrote it";
    return sawEmpty ? "empty" : "missing";
  } catch {
    return null;                       // unknowable is not a finding
  }
}

// Validate only a literal count attached to a named output. A list of
// values in prose can be comma-separated even when the file must be lines.
const LINE_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
function requestedLines(task, file) {
  if (!/\bexactly\s+\w+\s+lines?\b/i.test(task)) return null;
  const counts = new Set();
  for (const hit of task.matchAll(new RegExp(PATH_RE.source, "g"))) {
    if (hit[1] !== file) continue;
    const tail = task.slice(hit.index + hit[0].length, hit.index + hit[0].length + 148);
    const count = /^[`"')]*(?:\s+in (?:the )?(?:(?:project|repository|repo|workspace) )?root)?\s+(?:with|containing|must contain)\s+exactly\s+(\w+)\s+lines?\b(?!\s+(?:per|each|of code|starting|beginning|matching|for each)\b)/i.exec(tail)?.[1];
    if (!count) continue;
    const n = /^[1-9]\d{0,4}$/.test(count) ? Number(count) : LINE_WORDS.indexOf(count.toLowerCase());
    if (n > 0) counts.add(n);
  }
  return counts.size === 1 ? [...counts][0] : null;
}

// Text-only and bounded. Never follow a link or read outside this workspace
// to decide whether a closing summary needs a correction.
function observedLines(workspace, file) {
  if (path.isAbsolute(file) || file.split("/").includes("..")) return null;
  let fd;
  try {
    const root = fs.realpathSync(workspace);
    const full = path.resolve(root, file);
    const rel = path.relative(root, full);
    if (rel.startsWith("..") || path.isAbsolute(rel) || fs.realpathSync(full) !== full) return null;
    const max = 128 * 1024;
    if (!fs.lstatSync(full).isFile()) return null;
    fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > max || st.size === 0) return null;
    const data = Buffer.alloc(st.size + 1);
    if (fs.readSync(fd, data, 0, data.length, 0) !== st.size) return null;
    const text = data.subarray(0, st.size);
    if (text.includes(0)) return null;
    return text.toString("utf8").replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n").length;
  } catch { return null; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

/**
 * Refuse a done while a file the task named as output is absent or empty.
 * Bounded like every gate; a task that names no output path never evaluates.
 */
export function missingOutputsObjection(turns, alreadyRejected = 0, opts = {}) {
  const { maxRejections = 2, task = "", workspace = null, runStartedAt = null } = opts;
  if (alreadyRejected >= maxRejections) return null;
  if (!workspace) return null;

  const required = requiredOutputPaths(task);
  if (!required.length) return null;

  const bad = [];
  for (const p of required) {
    const why = problem(p, workspace, runStartedAt, turns);
    if (why) bad.push(`${p} (${why})`);
  }
  if (!bad.length) {
    for (const file of required) {
      const n = requestedLines(String(task), file);
      if (n === null) continue;
      const actual = observedLines(workspace, file);
      if (actual !== null && actual !== n) {
        return `${file} contains ${actual} line${actual === 1 ? "" : "s"}. The request requires exactly ${n}. `
          + "Correct the line breaks in the saved file. Verify its contents and count the lines before finishing.";
      }
    }
    return null;
  }
  // If EVERY named path is missing the task may simply not be output-shaped and
  // the extraction may have misread it; still worth saying, but say it softly.
  const all = bad.length === required.length;

  return (
    `You called done, but ${bad.length === 1 ? "a file" : "files"} the task names as output `
    + `${bad.length === 1 ? "is" : "are"} not there:\n  ${bad.join("\n  ")}\n`
    + `These paths are explicitly requested as outputs. Computing the answer, or launching the job that would write it, is not the `
    + `deliverable — the file is. Write ${bad.length === 1 ? "it" : "them"} now at exactly the path the task gives, `
    + `then \`ls -la\` each one and read its contents back before calling done again.`
    + (all ? ` (If the task genuinely asks for no files, ignore this and say so in your summary.)` : "")
  );
}
