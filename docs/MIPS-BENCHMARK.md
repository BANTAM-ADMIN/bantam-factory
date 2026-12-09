# MIPS interpreter benchmark investigation

Bantam Factory ran the Terminal-Bench `make-mips-interpreter` task with
GPT-6.2-Sol through the signed-in Codex app-server. The task asks for a
JavaScript MIPS interpreter that boots the supplied DOOM ELF and saves the first
rendered frame. The worker used a local CPU sandbox and the original verifier
ran in the task's Docker image with one CPU and no GPU.

## Results

| Run | Starting point | Result |
| --- | --- | --- |
| Qwen4 Heretic swarm | Original task inputs | Stopped before grading. The draft failed on a read inside an ELF segment's zero-fill region. |
| Codex repair | Saved Heretic draft and the observed boot error | Official reward 1 after a follow-up repair. All three verifier checks passed, including first-frame similarity. |
| Codex clean run | Original task inputs and an empty interpreter workspace | Official reward 0. The worker rendered a valid numbered BMP, but the verifier timed out waiting for `/tmp/frame.bmp`. |

The clean run used the benchmark instruction with the absolute input path made
workspace-relative. The worker received neither the earlier implementation nor
repair notes. A separate container ran the official verifier against the
submitted `vm.js`. The clean worker finished in 27 turns and about 7 minutes
55 seconds. Its own check matched all 256,000 output pixels against a decode
of the supplied WAD. Its numbered BMP still did not satisfy the verifier's
output path. This is a local reproduction and does not represent a
leaderboard entry or a controlled comparison between Qwen and Codex.

## What changed in Bantam

- The Heretic worker received a concrete failure report but spent later turns
  paging through source. The latest supervisor note now survives history
  trimming alongside independent reviewer evidence. Node source dumps can no
  longer earn verification credit through a formatting pipeline. Diagnostic
  programs and direct boot checks can still run.
- A boot check that exits nonzero, times out, or never executes leaves
  verification pending. A duplicate of a known green check can preserve the
  existing progress-counter behavior without supplying a fresh verification
  result.
- The repaired interpreter initially wrote numbered BMPs while redirecting the
  guest's advertised `/tmp/frame.bmp`. The verifier waited for that file and
  timed out. Publishing the first complete BMP at the advertised path and
  preserving the numbered archives passed all three checks. Bantam's smoke
  check now preserves literal Node invocations, distinguishes debug variants
  from the named command, and asks the worker to check observable output paths.
- The Heretic trace showed prefix-cache misses before its first context trim.
  Factory now records server-rendered common-prefix length and reported cache
  hits alongside trims and rebases. The clean Codex run reported 95% prefix reuse. The cause of the earlier
  Heretic misses remains unconfirmed.

Cloud workers can be selected with `--codex --model sol` or
`--codex --model terra`. Headless run, exec, and Factory use the signed-in live
catalog for these aliases. An exact ID pins the model for repeat runs.
