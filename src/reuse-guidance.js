// A box-office build called journal.record(id, receipt) instead of record(receipt).
// Check contracts before handoff. Extra prose can break code-only worker replies.
const guidance = {
  plan: "Trace affected callers and tests. Look for existing helpers and platform features before adding code. Plan the smallest complete change that preserves validation, error handling and required behavior.",
  swarm: "Prefer permitted built-ins and existing exports. Keep briefs short. Match helper calls to the stated arguments, returns and failure behavior. Avoid redundant wrappers.",
  review: "Trace callers against the public contract. Check helper arguments, units, returns and errors. For state changes, follow each call and stop at the first wrong result. Prefer the smallest complete fix. Skip changes for style alone unless required.",
};

export function reuseGuidance(stage) {
  return /^(0|false|off|no)$/i.test(process.env.BANTAM_REUSE_FIRST ?? "") ? "" : guidance[stage] + " ";
}
