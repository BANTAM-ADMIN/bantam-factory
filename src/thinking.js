// Optional thinking mode.
//
// Most turns ride the fast no-think rail: the model emits one grammar-constrained
// JSON action directly. But at genuine problem-solving moments a ~27B model is far
// stronger when it can reason first. Thinking mode does two-phase generation:
//
//   Phase 1 (reason): prompt ends with an OPEN <think> block, NO grammar, stop at
//                     </think> — the model reasons freely.
//   Phase 2 (act):    the reasoning is sealed into a closed <think>…</think> block
//                     and the grammar-constrained action is generated as usual.
//
// The action is still structurally guaranteed valid; the reasoning just informs it.
// Thinking is spent only when it earns its latency (see shouldThink).

const DEFAULT_THINK_MARKERS = Object.freeze({ open: "<think>\n", close: "</think>" });

export const ACTION_DECISION_CONTEXT = '[action decision]\nUse the latest observation and current files to choose ONE next executable action. Resolve only the uncertainty needed for that action; this is not a rehearsal of the entire project. Put implementation code in the file-writing action, rather than drafting the full program privately and then replanning it. When the relevant source bytes are already present, use them to implement or test. If a fact is missing, choose one discriminating lookup or check. Carry confirmed facts forward; do not restart intake or restate the whole task and turn budget.';

// Derive the open/close think prefills from a profile's assistant prefill.
// The marker pair comes from the profile's template, so a family whose
// reasoning channel is spelled differently rides the same rail:
//   qwen  prefill: "<|im_start|>assistant\n<think>\n</think>\n\n"
//   gemma prefill: "<|turn>model\n<|channel>thought\n<channel|>"
// Both are an empty CLOSED reasoning block; splitting on the pair yields the
// open form (phase 1) and a sealer for the reasoning text (phase 2).
export function deriveThinkPrefills(assistantPrefill = "", markers = DEFAULT_THINK_MARKERS) {
  const openMarker = markers?.open ?? DEFAULT_THINK_MARKERS.open;
  const closeMarker = markers?.close ?? DEFAULT_THINK_MARKERS.close;
  // Recipient-based templates open a self message only on reasoning turns.
  const prefill = markers?.prefill ?? assistantPrefill;
  const openIdx = prefill.indexOf(openMarker);
  const closeIdx = prefill.indexOf(closeMarker);
  if (openIdx === -1 || closeIdx === -1) {
    return { canThink: false, openThink: null, closeThink: null, stop: [], cleanReasoning: (r) => r };
  }
  const openThink = prefill.slice(0, openIdx + openMarker.length);  // "…<think>\n"
  const tail = prefill.slice(closeIdx);                             // "</think>\n\n"
  return {
    canThink: true,
    openThink,
    closeThink: (reasoning) => `${openThink}${String(reasoning).trim()}${markers?.separator ?? "\n"}${tail}`,
    // Phase 1 runs ungrammared, so it needs an explicit stop at the reasoning
    // terminator. Callers add the turn terminator too, in case the model closes
    // the whole turn instead of just the channel.
    stop: markers?.stops ?? [closeMarker],
    // Defensive: phase 1 hands the model an already-open block, but if it ever
    // re-emits the opener that echo must not get sealed into the closed block.
    cleanReasoning: (reasoning) => {
      const text = String(reasoning ?? "");
      const trimmed = text.trimStart();
      return (trimmed.startsWith(openMarker) ? trimmed.slice(openMarker.length) : text).trim();
    },
  };
}

/**
 * Keep the two-phase action request focused without discarding the full private
 * reasoning from the run artifact. The head retains the plan and the tail keeps
 * the final decision; repetitive middle simulation is the least authoritative
 * portion and the largest avoidable action-prompt/cache-miss payload.
 */
export function compactActionReasoning(reasoning, maxChars = 0) {
  const text = String(reasoning ?? "").trim();
  const limit = Number(maxChars);
  if (!Number.isInteger(limit) || limit < 200 || text.length <= limit) return text;
  const marker = `\n...[decision capsule omitted ${text.length - limit} reasoning chars]...\n`;
  const available = Math.max(1, limit - marker.length);
  const head = Math.max(1, Math.floor(available * 0.35));
  const tail = Math.max(1, available - head);
  // Prefer a semantic boundary for the tail. Keeping the start of the last
  // paragraph preserves labels such as "Decision"/"Next action" that would be
  // severed by a blind character slice.
  const rawTailStart = Math.max(head, text.length - tail);
  const paragraphStart = text.lastIndexOf("\n", rawTailStart);
  const tailStart = paragraphStart >= head ? paragraphStart + 1 : rawTailStart;
  let tailText = text.slice(tailStart).trimStart();
  if (tailText.length > tail) {
    const label = /^([^\n:]{1,80}:)/.exec(tailText)?.[1] ?? "";
    const separator = label ? "..." : "";
    tailText = `${label}${separator}${tailText.slice(-(tail - label.length - separator.length))}`;
  }
  return `${text.slice(0, head).trimEnd()}${marker}${tailText}`;
}

// Signals that the last observation was a failure worth reasoning about.
const FAILURE_RE = /(^|\n)\s*(ERROR|Traceback|FAIL|AssertionError)|escapes workspace|refusing to write|exit [1-9]/i;
const COMPLETION_AUDIT_RE = /\[completion-audit\]/;
// A whole-document read puts the exact assignment beside the current draft.
// That is the document equivalent of a green-suite phase boundary: reason
// about any remaining semantic mismatch before editing or declaring done.
const DOCUMENT_REVIEW_RE = /Document review context:/;
// The harness just corrected the model's move (redirected a read, masked a
// verb, reverted an edit, rewrote a command). A correction means the plan was
// wrong, not just the action — reason before the next one instead of firing
// off the next reflex.
const STEER_RE = /\[(open_files|paging|reverted|pipe-guard|api-check|regression-guard|repetition|test-runner|progress-awareness|progress-record|dup-def|trusted-review-evidence|implementation-response)\]/;
// A phase boundary: the suite just came back green. This is where a multi-part
// task turns to its NEXT obligation — the moment the self-hosting runs sailed
// past, finishing code and never starting the docs.
const GREEN_RE = /^#\s*fail\s+0\s*$/m;

// A verifier's output format must not decide whether the worker reconsiders
// its next milestone. Use the controller receipt for non-TAP runners too.
// This schedules reasoning only; it supplies no verification/completion credit.
export function successfulVerificationBoundary(receipt, generation) {
  return receipt?.schema === 1 && receipt.status === 'pass' && receipt.exitCode === 0
    && Number.isSafeInteger(generation) && generation >= 0 && receipt.generation === generation
    && ['shell','automatic','scoped','landing','completion'].includes(receipt.source)
    && /^[a-f0-9]{64}$/.test(receipt.outputSha256 ?? '')
    && receipt.statusScope === 'execution'
    && receipt.counts?.total !== 0 && !(receipt.counts?.failed > 0)
    && !['invalidated','blocked','interrupted','aborted','timedOut','bufferExceeded','error','signal','uncertainty']
      .some(key => Boolean(receipt[key]));
}

// A long specification can produce a stream of valid next-page actions with
// no decision boundary. This opt-in checkpoint spends thought, not read or
// completion authority. Any edit, execution, or intervening thought resets it.
export function inspectionCheckpointDue(turns, interval = 0) {
  if (!Number.isInteger(interval) || interval < 2 || turns.length < interval) return false;
  return turns.slice(-interval).every(turn => {
    const action = turn.action ?? turn.parsedAction;
    return ['read_file', 'inspect', 'search', 'list_dir', 'query'].includes(action?.a)
      && !String(turn.reasoning ?? '').trim()
      && !/^(?:ERROR:|\[(?:repetition|progress-awareness|paging|grounding)\b)/i.test(String(turn.observation ?? ''));
  });
}

export function inspectionCheckpointText(interval) {
  return `[work-checkpoint]\nYou have made ${interval} inspection actions without reconsidering the milestone. Briefly reconcile the user's deliverable, the current files, and your progress record. Identify what is already built, what remains, and the next small implementation milestone. Preserve necessary decisions in the task's existing progress record when needed. Then implement that milestone, or read the exact missing prerequisite. Respect mandatory prereads; do not restart an entire specification scan just because its older pages left context. This checkpoint neither verifies work nor permits early completion.`;
}

// A visual observation needs interpretation before choosing the next action.
// Its natural-language verdict need not contain ERROR/FAIL to invalidate an
// asset hypothesis. This schedules reasoning only, never verification credit.
export function visualReviewBoundary(turn) {
  const action = turn?.action ?? turn?.parsedAction;
  return action?.a === 'query'
    && /^(?:view_image|preview)(?:\s|$)/i.test(String(action.q ?? '').trim())
    && Boolean(String(turn?.observation ?? '').trim());
}

/**
 * Decide whether to spend a thinking phase on this attempt.
 * @param {"off"|"auto"|"always"} mode
 * @param {{turnIndex:number, lastObservation:?string, lastWasInvalid:boolean, preEditSynthesis?:boolean}} ctx
 */
export function shouldThink(mode, ctx = {}) {
  if (mode === "always") return true;
  if (mode !== "auto") return false;
  if (ctx.toolResultReady) return true;
  // LEAN gate (BANTAM_THINK_LEAN=1): fire only on problem-solving moments that carry a signal the
  // reasoning is needed — a repair, a harness correction, an audit, or a failed/erroring action.
  // A measured 8-task spread (2026-07-20) showed the turn-0 and clean-green thinks — the two that
  // fire on well-specified tasks that never go wrong — cost 35% of output and 27% of wall time for
  // ZERO correctness change (identical 7/8, same task failed). Dropping them keeps reasoning exactly
  // where hard-tier repair loops need it while making a clean run think-free. Guarded so the default
  // auto behavior is unchanged until the wider A/B clears.
  // Two dial settings, both measured (2026-07-20, easy + hard spreads):
  //   lean  — drop BOTH turn-0 and clean-green think. Free on well-specified tasks (-37% output, same
  //           correctness) but cost a PLANNING task on the hard spread (plan-cache 6/6 -> 5/6): turn-0
  //           reasoning is load-bearing where the opening move must be planned.
  //   trim  — keep the turn-0 plan, drop only the clean-green "what's next after tests pass" think
  //           (which fires repeatedly on near-done easy runs and is the wasteful one). The safe middle.
  const flag = (v) => /^(1|true|yes|on)$/i.test(String(v ?? ""));
  const env = ctx.env ?? process.env;
  const lean = typeof ctx.lean === "boolean" ? ctx.lean : flag(env.BANTAM_THINK_LEAN);
  const trim = typeof ctx.trim === "boolean" ? ctx.trim : flag(env.BANTAM_THINK_TRIM);
  if (ctx.lastWasInvalid) return true;                  // a repair attempt — reason about the miss
  if (ctx.assertionRecovery) return true;               // an unexecuted check needs reconsideration, not blind replay
  if (ctx.preEditSynthesis) return true;                // source is now present; synthesize before first mutation
  if (ctx.inspectionCheckpoint) return true;            // reconcile a long inspection sequence with its milestone
  if (ctx.visualReview) return true;                    // interpret visual evidence before proceeding
  if (ctx.lastObservation && COMPLETION_AUDIT_RE.test(ctx.lastObservation)) return true;
  if (ctx.lastObservation && DOCUMENT_REVIEW_RE.test(ctx.lastObservation)) return true;
  if (ctx.lastObservation && FAILURE_RE.test(ctx.lastObservation)) return true; // an action failed/erred
  if (ctx.lastObservation && STEER_RE.test(ctx.lastObservation)) return true;   // the harness corrected the plan
  if (lean) return false;                               // lean: no turn-0, no clean-green think
  if (ctx.turnIndex === 0) return true;                 // plan the opening move (trim keeps this)
  if (trim) return false;                               // trim stops here: turn-0 yes, clean-green no
  if (ctx.verifiedGreen === true) return true;           // actual passing execution, independent of stdout format
  if (ctx.lastObservation && GREEN_RE.test(ctx.lastObservation)) return true;   // phase boundary: what is the next obligation?
  return false;
}

export const THINK_MODES = new Set(["off", "auto", "always"]);
export function normalizeThinkMode(m) {
  const v = String(m ?? "off").toLowerCase();
  return THINK_MODES.has(v) ? v : "off";
}
