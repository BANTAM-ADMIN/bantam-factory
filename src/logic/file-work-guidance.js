// Shape the initial plan for data jobs. Never grant progress or verification
// credit from a prompt, a file name or an agent's description of its work.
export function fileWorkGuidance(task) {
  if (typeof task !== "string") return "";
  const text = task.slice(0, 12000);
  if (!/\b(?:run|execute|write|save|create|generate|produce|export|output)\b/i.test(text)) return "";
  const stages = text.match(/^\s*\d+[.)]\s+\S+/gm);
  if (stages?.length >= 2 && /\b(?:workflow|pipeline|in order|in sequence|step[- ]by[- ]step)\b/i.test(text)) {
    return "Run dependent steps in order with && so failures stop the chain. Fix the first failure and resume from the required inputs. "
      + "After generation, run one separate read-only check that loads all requested outputs and asserts their contents against the source. A directory listing cannot verify values.";
  }
  const files = text.match(/[\w.-]+\.(?:csv|tsv|log|txt|ndjson|jsonl?|xml|parquet)\b/gi);
  if (!files || new Set(files).size < 2 || !/\b(?:count|counts|total|totals|summari[sz]\w*|aggregate|distinct|frequen\w*|median|average|percentile\w*)\b/i.test(text)) return "";
  return "Compute related statistics together in one pass over the original input with a short script. Handle ties explicitly. "
    + "Write the requested result once. Then run a separate read-only assertion comparing the saved values and format against the original data before finishing.";
}
