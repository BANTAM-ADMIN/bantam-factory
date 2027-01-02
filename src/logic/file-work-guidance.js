// Both the timing advice and the optional offline checker rely on the
// original request. A tool result cannot opt a project into either one.
function preservePythonBehavior(task) {
  return typeof task === "string" && task.length <= 12000 && /\bpython3?\b|\.py\b/i.test(task)
    && /\b(?:optimi[sz]e|speed up|make (?:[\w.-]+ ){0,3}faster|reduce (?:runtime|latency))\b/i.test(task)
    && /\b(?:identical|unchanged|preserv\w*|equivalent|same|without changing)\b/i.test(task)
    && /\b(?:outputs?|behaviou?r|results?|return values?|semantics)\b/i.test(task)
    && !/\b(?:do not|don['’]t|never|skip|no|without|avoid)\s+(?:\w+\s+){0,3}(?:optimi[sz]\w*|profil\w*|execut\w*|run\w*|benchmar\w*|test\w*|verif\w*|import\w*|check\w*|python3?|shell|tools?)\b/i.test(task);
}

export function pythonComparisonRequest(task) {
  return preservePythonBehavior(task) && /\b(?:test|verify|check)\b[^\n.]{0,50}\bpython3?\b/i.test(task);
}

// Optional advice after the first successful edit. Never substitute a
// generated probe for an existing check or affect verification credit.
export function focusedCheckHint(task, path) {
  if (typeof task !== "string" || !task.trim() || task.length > 12000
      || typeof path !== "string" || !/\.(?:py|json)$/.test(path)) return "";
  if (/\b(?:docstrings?|doctests?|worked examples?|print\w*|display|terminal|shell|command\w*|execute|run|tests?|testing|pytest|unittest|do not (?:check|verify)|skip (?:checks?|verification)|no (?:checks?|verification))\b/i.test(task)) return "";
  if (path.endsWith(".py") && pythonComparisonRequest(task)) {
    return "Shell starts in the workspace root. Use relative paths. Import the edited function and assert expected results. "
      + "Unless requested, use tiny inputs for every call to the slow original, even equality assertions. "
      + "For a large test, run just the optimized version.";
  }
  return "For a custom check, assert expected results directly so a mismatch fails on the first run. Shell starts in the workspace root. Use relative paths.";
}

// Only offer a terse default for a straightforward batch repair. Extra
// checks, deliverables and reply constraints take precedence. Inspect the
// original task only, never command output, examples or project files.
export function exampleReplyStyle(task) {
  if (typeof task !== "string" || task.length > 12000) return null;
  if (!/\b(?:fix|repair|correct)\b/i.test(task) || !/\bfiles\b/i.test(task)
      || !/\b(?:docstrings?|doctests?)\b/i.test(task) || !/\bexamples?\b/i.test(task)) return null;
  const requested = /\b(?:answer|reply|respond|return only|report|describe|detail\w*|explain\w*|explanation|summari[sz]\w*|summary|format\w*|list|name|show|include|mention|print|output|table|json|markdown|checklist|diff|write|save|create|generate|also|before|after|then|run|execute|verify|test\w*|suite|pytest|unittest|compile\w*)\b/i;
  return requested.test(task) || task.includes("`") ? "requested" : "counts";
}

// Shape the initial plan for data jobs. Never grant progress or verification
// credit from a prompt, a file name or an agent's description of its work.
export function fileWorkGuidance(task) {
  if (typeof task !== "string") return "";
  const text = task.slice(0, 12000);
  if (/\brenam(?:e|ing)\b/i.test(text)
      && /\b(?:whole|entire|across|throughout|every|all)\b/i.test(text)
      && /\b(?:callers?|imports?|references?|occurrences?|call sites?)\b/i.test(text)) {
    return "For one project-wide symbol rename, inspect the definition and representative uses. "
      + "Use a single scoped refactor with a project tool or small script when available. Avoid repeating one patch per file. Match identifier boundaries, "
      + "skip unrelated paths and search for leftover references. Check that the behavior is unchanged.";
  }
  const reply = exampleReplyStyle(task);
  if (reply) {
    return "Inspect related modules together. Prefer short exact replacements in large batches. "
      + "Verify shared behavior with one parameterized check. "
      + (reply === "counts" ? "Keep the final answer to a count, checks and any exceptions."
        : "Honor any additional requirements for testing, reporting and answer format.");
  }
  // Authority matters when different revisions state different values.
  // These cues do not satisfy an instruction to read a source in full.
  if (/\b(?:docs|documentation|manuals?|specifications?|reference guides?|release notes)\b/i.test(text)
      && /\b(?:set|update|implement|fill|configure|replace|fix|choose|use|select)\b/i.test(text)
      && /\b(?:values?|constants?|defaults?|parameters?|thresholds?|settings?)\b/i.test(text)
      && /\b(?:current|latest|effective|active|superseded|deprecated|obsolete|historical|version|revision)\b/i.test(text)) {
    return "Locate the requested settings in the documentation before editing. When permitted, search that directory for a shared phrase or key names together. "
      + "Read surrounding lines where needed, reconcile versions and confirm a source for every value. Honor any required full reads. Check the result against the requested revision.";
  }
  // An expensive reference is useful for small comparisons. Avoid spending
  // minutes on a quadratic stress test just to show that it is slow.
  if (preservePythonBehavior(task)) {
    return "Keep the original input domain. If introducing hashing, handle previously accepted unhashable values too. "
      + "When testing, assert agreement with the original on small varied cases. Include degenerate records, duplicates and unusual ordering. "
      + "On a mismatch, shrink one failing input by removing elements while the discrepancy persists. Fix and rerun before timing. "
      + "Unless requested, call the original only on tiny inputs (e.g. 128 records) for both assertions and timing. "
      + "Stress only the optimized code. Claim a speedup only for the same workload.";
  }
  // A familiar replacement can collapse a sequence of transformations.
  // E.g. two normalization passes can act on text introduced by the first.
  if (task.length <= 12000 && /\bpython3?\b|\.py\b/i.test(text)
      && /\b(?:remove|drop|replace|eliminate|reimplement|migrate)\b/i.test(text)
      && /\b(?:dependenc(?:y|ies)|vendored|third[- ]party|external (?:library|module))\b/i.test(text)
      && /\b(?:identical|unchanged|equivalent|preserve|without changing|byte[- ]for[- ]byte)\b/i.test(text)
      && !/\b(?:do not|don['’]t|never|skip|no|avoid)\s+(?:(?:any|all|the|further|actually|even)\s+){0,2}(?:remov\w*|replac\w*|edit\w*|chang\w*|test\w*|verif\w*|execut\w*|run\w*|import\w*|check\w*|python3?|shell|tools?)\b/i.test(text)) {
    return "Read the dependency and its caller. Preserve the original sequence of operations and type conversions. "
      + "A one-step substitute can change how later operations process earlier results. "
      + "Follow the requested order of work. Check a normal input and one where an earlier result triggers a later operation.";
  }
  if (!/\b(?:run|execute|write|save|create|generate|produce|export|output)\b/i.test(text)) return "";
  const stages = text.match(/^\s*\d+[.)]\s+\S+/gm);
  if (stages?.length >= 2 && /\b(?:workflow|pipeline|in order|in sequence|step[- ]by[- ]step)\b/i.test(text)) {
    return "Run dependent steps in order with &&. Fix the first failure, then resume from the last valid input. "
      + "Use one short, separate read-only check to verify all required outputs and assert key invariants against the source. Avoid reimplementing the workflow.";
  }
  const files = text.match(/[\w.-]+\.(?:csv|tsv|log|txt|ndjson|jsonl?|xml|parquet)\b/gi);
  if (!files || new Set(files).size < 2) return "";
  const exactLines = /\bexactly (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten) lines?\b/i.test(text);
  if (!exactLines && !/\b(?:count|counts|total|totals|summari[sz]\w*|aggregate|distinct|frequen\w*|median|average|percentile\w*)\b/i.test(text)) return "";
  const lines = exactLines
    ? " Use one record per line and check splitlines(), even when the examples are separated by commas." : "";
  return "Use one pass over the original input. Compute related values together and save the result directly with a short script. Apply the requested tie-breaker, if any. "
    + "Run one separate read-only assertion comparing the saved values and format against the original data. Avoid repeated previews. Summarize briefly." + lines;
}
