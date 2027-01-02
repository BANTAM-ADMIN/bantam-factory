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
  if (/\b(?:fix|repair|correct)\b/i.test(text) && /\bfiles\b/i.test(text)
      && /\b(?:docstrings?|doctests?)\b/i.test(text) && /\bexamples?\b/i.test(text)) {
    return "Inspect related modules together. Prefer short exact replacements in large batches. "
      + "Verify shared behavior with one parameterized check. Keep the final answer to a count, checks and any exceptions.";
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
