# Build. Inspect. Apply.

For a conversation in your current project, type `:swarm` in Factory chat
and describe the work. One lead can coordinate local workers, apply edits
and run your checks. [How swarm chat works](FACTORY-SWARMS.md#talk-to-one-lead)

Want to review the result before it lands in your project? The factory build
command works in a separate workspace, checks the candidate, and saves a report.
You apply it after review.

For browser games and other static web projects, Qwen can commission images,
delegate source files, and play the candidate in Chromium. See [Factory Studio](FACTORY-STUDIO.md).

## Build a candidate

First [install BANTAM FACTORY](GETTING-STARTED.md) and your project's dependencies.
Use a local llama.cpp endpoint for this example; `factory --help` also lists
the Codex option. An explicit model option selects the worker for this build.
With no model override, a workspace with a saved local picker selection uses
that registered endpoint and profile.

```bash
cd /path/to/your/project
export BANTAM_FACTORY_HOME="$PWD/.bantam/factory"

bantamfactory factory build "Fix the failing parser test" \
  --workspace . --endpoint http://localhost:8085 --profile qwen \
  --focused-verify "npm test" --verify "npm test" \
  --max-turns 30 --job-id first-repair
```

For the local Qwen4-35B-A3B server on port 8080, use
`--endpoint http://127.0.0.1:8080 --profile qwen4-native --think auto`.
This adapter sends the tools allowed for the current turn to the native chat
endpoint. Independent reads can share one turn. Bantam executes the tools,
enforces workspace scope, and checks the result. Auto mode allows 1,536
reasoning tokens per action. `--think always` allows 4,096, and `--think off`
requests direct tool calls. The model returns the completed tool selection
in one response.

Use `--profile qwen4` to replay the separate reasoning and grammar-constrained
action path. Both profiles support the model's native thought boundaries.
The Qwen 27B launchers use `--profile qwen`.

To use a task container's own interpreters, libraries, and PATH for worker
commands and final verification, set `BANTAM_DOCKER_IMAGE` to the installed
image and `BANTAM_SHELL_IMAGE_TOOLS=1`. Worker commands share a private
`/tmp` across turns by default.

For a bounded coding job whose complete deliverable is one file, add
`--handoff-file loader.mjs`, a public `--focused-verify` command, and a
separate `--verify` command that checks the complete contract. Once the worker
edits that file and the public check passes on the current tree, the supervisor
can submit through the usual completion gates. Final inspection still runs
independently before release. The traveler records who requested completion.
For a known edge case, `--handoff-probe orders.mjs` nominates an existing public
JavaScript check in the input workspace. When a focused assertion is required,
the supervisor can execute that check with its original bytes through the
ordinary shell and assertion checks. A failed check returns to the worker.

Pass `--editable src` to limit a general build to that directory, or
`--editable src/lib.js,tests/lib.test.js` to name individual files.
The worker sees the permitted paths and can run inline checks. Final inspection
compares the candidate with the starting tree before running the verifier.
Add `--preserve-tests` when a general build may create source files but must
preserve the test suite. It protects conventional test paths, including new
test files inside an editable directory, and works without `--editable`.

For a reported bug, put the caller's failing assertion in a script such as
`repro.mjs` at the workspace root. Run it against the starting code to confirm
the failure. Pick a nearby behavior callers depend on and check that it
already passes on the same code. For example, a caller may catch an exception
at the call site or await a rejected promise. A test that only checks the
error message can miss a change between those two interfaces.

```bash
bantamfactory factory build "Repair the failure in repro.mjs and preserve the existing caller behavior" \
  --workspace . --editable src --preserve-tests \
  --focused-verify "node repro.mjs" \
  --verify "npm test && node repro.mjs && node compatibility.mjs"
```

Here `compatibility.mjs` is the passing check from the starting project.
Keeping both scripts outside the editable directory gives the worker a fixed
target while it locates the implementation.

General builds also check one common JavaScript caller regression automatically.
When an edited ES module forwards an optional object argument to an unchanged
local dependency, Factory can exercise the export on the starting and candidate
revisions. It checks that the default call succeeds and that an invalid input
actually reaches a dependency error on the starting revision. If the same call
changes from throwing synchronously to rejecting a promise (or the reverse),
the worker receives the input and the two outcomes. Final inspection and
`factory apply` independently enforce the comparison. Coverage is limited to
exports and arguments Factory can exercise. Keep project-specific checks in
the final verifier. For an intentional change to how callers receive errors,
pass `--allow-error-channel-change` when starting that build.

During a completion audit, Factory can rerun a focused check on its own after
the worker runs several checks with `&&`. This gives the reviewer that check's
exit status on the current files. The run history identifies the supervisor's
command and records its output.

Use your project's test command. `--focused-verify` gives the worker feedback;
`--verify` checks the final candidate. The factory copies existing project
inputs and a real `node_modules` directory; it does not install the project's
whole environment for you.

A successful build prints `released`, a job ID, and the baseline and candidate
tree IDs. That means the candidate passed the configured check. Your original
source has not been updated.

## Inspect it

```bash
bantamfactory factory show first-repair
bantamfactory factory audit first-repair
bantamfactory factory report first-repair --output .bantam/first-repair.html
```

Open the HTML report. Review the changes, checks, and any incomplete work.
For the source diff, use the tree IDs printed by the build:

```bash
git --git-dir "$BANTAM_FACTORY_HOME/workspace-store/store.git" \
  diff BASELINE_TREE CANDIDATE_TREE
```

These inspection commands do not call a model. Use `factory watch first-repair`
for terminal progress or `factory floor first-repair` for the local browser view.

When an independent grader rejects a candidate, replay its failing case against
the recorded candidate tree. In the job journal, find the first turn where the
observed result diverged from the worker's claim. Inspect the task text, tool
output, and controller feedback the worker had at that turn. Check what the
configured verifier actually exercised. For a harness defect, reproduce that
decision in a regression test, fix the feedback or control, and rerun a fresh
worker against the original task and independent grader. Keep the original
failure and the rerun as separate measurements.

Keep benchmark-specific inputs, expected answers, and reproductions in the
evaluation fixtures. In Factory, fix the shared behavior that produced the
failure, such as how a worker sees tool errors, imports its own code, or
verifies a source-derived value. Exercise the same change on an unrelated
task before drawing a conclusion about the harness.

## Apply it

```bash
bantamfactory factory apply first-repair --yes
```

Apply checks that your source still matches the baseline, re-verifies the
candidate, installs it, and checks the installed result. Detected failures
trigger rollback. If you edited the source since the build, start a new job
from that version instead. Choose a new job ID for each attempt.

## Build several JavaScript modules in parallel

Run `./bin/bantamfactory swarm status` to inspect the local model, slot count
and context. Start a job with `./bin/bantamfactory swarm start "your brief"`
or use `--brief-file FILE`. Factory opens a live terminal view and saves the
plan and candidate separately. Supply release checks for a verified build.
The shorter `swarm` command and `factory swarm` share the same job store.

To choose between serial owners, a parallel team, an independent solo build alongside the team, and Studio, see the [swarm guide](FACTORY-SWARMS.md).

Use the swarm command when you can name the files, describe what each exports,
and supply tests for the pieces and their integration. From the Bantam checkout,
try the three-file shift calculator with a running local llama.cpp server and Docker.

```bash
./bin/bantamfactory factory swarm run examples/factory/swarm-shift/plan.json \
  --endpoint http://127.0.0.1:8080 --slots 4 --job-id shift-first
./bin/bantamfactory factory show shift-first
```

Bantam assigns one writer per file. Independent modules run together up to the
smaller of the requested width and the slots on the server. The shift worker
starts after the clock and label modules pass. The plan's optional `handoff`
field gives dependent writers a short description of a module's public interface.
The fallback is its full brief. Workers receive their assignment, their direct
dependencies' descriptions and, after a failed public check, the relevant output.
Keep project-wide requirements in the brief for the worker that integrates them.

To have the local model propose the owners, run
`./bin/bantamfactory factory swarm plan "Your JavaScript task" > plan.json`.
The generated plan retains the original public task for every owner. Use
`--shared-example "…"` to pin a worked example from your specification.
Review the proposed exports, dependency order, and who updates shared state
after success and failure. Then supply the listed
owner checks and the independent release check alongside the plan before
running it. The optional top-level `sharedExample` travels to every owner.
The planner also proposes a runnable `handoffExample` for each module. Review
these examples with the public specification. Handwritten plans can add an
example as a JavaScript test body with `api` bound to the owner's ES module
and `assert` bound to Node's strict assertions. For example, a Unicode locator
can use `assert.deepEqual(api.locate("a🦊z", "🦊"), {start: 1, end: 2})`.
For an asynchronous callback, check the values the caller actually receives.
For independent instances, make calls on both before awaiting their results.

If your project already has standalone Node checks, put the checks for this
job in a dedicated directory. Name each owner check `<owner>.check.mjs` and
the independent release check `release.check.mjs`. The planner supports 1 to
16 owners. Each owner id starts with a lowercase letter and uses lowercase
letters, digits or hyphens.

```sh
./bin/bantamfactory factory swarm plan "Your JavaScript task" --checks-dir ./checks > plan.json
./bin/bantamfactory factory swarm run plan.json
```

Each owner check requires its own module in the plan. The planner proposes
responsibilities, exported interfaces and dependencies for every owner. Bantam
accepts the plan only when each owner appears exactly once and all owner and
release checks can be read. It records their absolute paths. You can save
the plan anywhere on the same machine. Keep the checks at those paths when
running it. The plan uses the existing checks as its executable tests. Use
`--shared-example` to pass a worked interaction to every owner.

To give the team product feedback, pass a public review when planning. For
example, a reviewer might report that new users found the first action but
could not tell when it finished. A review can include observations, evidence
from user testing, or creative goals. Use nonempty UTF-8 text up to 16 KiB.

```sh
./bin/bantamfactory factory swarm plan "Your JavaScript task" --review-file review.txt --checks-dir ./checks > plan.json
```

The coordinator writes a short `sharedDirection` and gives each owner
specific responsibilities in its brief. The plan embeds the full review as
`publicReview`. Every worker receives both sections when the saved plan runs,
including after the review file moves. Changing either section requires fresh
work for every owner. The existing owner checks and independent release check
determine release.

If you already have a known-good standalone public module, pass its file to
`swarm plan` with `--reference-module /path/to/loader.mjs`. Bantam runs the
proposed example for that module against the reference in Docker. A failed
example gets one focused correction and a second reference check. The rest
of the proposed plan stays in place.
Only the named file is mounted as the reference implementation.

After the owner's public check passes, Bantam runs its example in a fresh
Docker workspace with its actual dependencies. A failing example goes back to
that owner. Dependent writers receive the passing example alongside the
interface description. The attempt record contains both check results.

Use the shared example for an input and expected output that crosses an interface, such as
replacing the fox in `a🦊z` to produce `aQz`. Changing this example updates
every assignment and invalidates their cached generations.

Write each public check and the final release check as a standalone Node test.
Test paths in the plan are relative to the plan file. The verifier starts the
test with the candidate directory as its working directory. Checks can import
candidate modules directly, for example with `import { shift } from "./shift.mjs"`.
Docker mounts the check and its allowed modules read-only with networking disabled. Only a passing final check
produces a `candidate` directory. Review those files at the path printed by
the command. This mode produces standalone ES modules.

A confirmed generation cutoff gets one fresh attempt with more output space.
When a revision is cut off or malformed, the retry keeps the complete file
under review and any public check diagnostic. Bantam discards the partial reply.
A failed public test gets one repair using the previous source and the diagnostic.
For public checks up to 6,000 characters the repair also receives the fixture
when its contents differ from the independent release test. If the full-file
repair still fails, Qwen4 gets one attempt to edit exact passages in that
file. Bantam accepts unique, non-overlapping replacements and runs the public
checks again before admitting the result.
Inspect the per-attempt prompts, answers and checks under
`$BANTAM_FACTORY_HOME/swarm/<job-id>/attempts/`. To continue from a previous
run or revise a plan, choose a new job ID and name the earlier one.

```bash
./bin/bantamfactory factory swarm run examples/factory/swarm-shift/plan.json \
  --reuse-from shift-first --job-id shift-rechecked
```

To build the whole project independently alongside its file owners, use
`swarm pair`. One local model slot writes all the modules. The team uses the
remaining slots as dependencies become ready. The default total is four.
The server must offer at least two slots.

```sh
./bin/bantamfactory factory swarm pair examples/factory/swarm-shift/plan.json \
  --slots 4 --job-id shift-pair --json
```

Bantam checks both builds and prefers the team when it passes. It can adopt
individual solo files or select the whole solo project. Supply
`--acceptance-test path/to/check.mjs` to run an additional Node integration
test on each proposed handoff that passes the ordinary release suite.
Only the verifier receives this test. When two complete projects produce a
held handoff, a reviewer compares their source against the public assignment
and proposes an executable assertion. Bantam runs it against the team. If it
reproduces a failure, Bantam also tries it on the solo build, gives one team
owner the test and its observed result, and checks the revised handoff. The
original owner, integration and optional acceptance tests decide release.

The JSON result gives each build’s elapsed time, model calls, selected files,
and verification receipts. A verified handoff sets `candidate` to the output
directory. A held run exits with status 1. Records and a snapshot of the plan
and supplied tests are under
`$BANTAM_FACTORY_HOME/pairs/<job-id>/`. The ordinary team job lives under
`swarm/team/` within that directory and can be used in later runs.

To compare two completed implementations of the same plan, give the preferred
candidate first and the alternative second. Each input can be a directory with
exactly the plan’s named `.mjs` files, or a finished `swarm/<job-id>/` directory
in its original factory store. A job held at integration can contribute its files
once every owner has passed. Bantam reads the accepted files from the job journal
and verifies their content hashes before running the current checks. Use a fresh
output directory under an existing parent. Reconciliation uses Docker and can
run with the model offline.

Pass `--acceptance-test FILE` to include an additional integration check during
offline selection. To reproduce a pair handoff, give the command the saved
`plan/plan.json` and `acceptance.test.mjs` from that pair's directory.
The handoff receipt records the acceptance test's SHA-256 fingerprint.

```sh
./bin/bantamfactory factory swarm reconcile plan.json ./team/candidate ./solo/candidate \
  --output ./handoff --json
```

Bantam checks the base candidate first. If it fails, Bantam tries peer files
with passing owner checks, processing dependencies before their consumers.
A check that exceeds its time or output limit counts as a failed check for
that candidate. An interrupted run or unavailable verifier stops reconciliation.
The assembled candidate must pass every owner check, runnable handoff example,
and the release check. If the combination fails and the entire peer passes,
Bantam selects the peer. If both builds still fail owner checks, Bantam can
try one changed upstream file at a time from the peer. The file must pass its
own checks and belong to the dependency chain of every failing owner in the
assembled build. Bantam reruns a failing consumer first and verifies the full
combination before selecting it. A verified result is written to `handoff/candidate/`.
`handoff/result.json` records the checks, selected strategy, adopted owners,
and SHA-256 hashes of the verified files. Exit code 0 means verified, 1 means
held, and 2 means an input or verification error.

For feedback on one module, pass its owner id and a nonempty UTF-8 file of
up to 16 KiB when running the saved plan.

```sh
./bin/bantamfactory factory swarm run plan.json --reuse-from first-run \
  --review-owner display --review-file display-feedback.txt --job-id display-revision
```

The selected writer receives its feedback in a labeled section. When the
assignment changes and the earlier job accepted that owner's source, the
writer also receives its previous implementation. Existing owner checks,
dependency rechecks and the release check still run.

For a narrow revision, add `--review-edits` to that command. A worker with
exact-edit support starts with up to six replacements against the owner's
verified prior source. Bantam requires each original passage to occur once.
If the edits cannot be applied, the next scheduled attempt receives the
accepted file and requests a complete revision. The usual attempt limit and
verification still apply. Omitting the flag keeps the full-file workflow.

With `--reuse-from`, the selected writer also receives a bounded summary of
public exports from compatible peers accepted in the previous job. This
includes peers supplied by a caller. The summary identifies export names,
function parameters and shallow literal shapes. For example, a writer can see
that `LABELS` has `pending` and `complete` arrays of strings. The plan still
determines which modules import one another. When a later revision of the
same owner would receive a different summary, Bantam calls that writer again.

A job records its effective feedback by owner in `owner-reviews.json`.
Further runs using `--reuse-from` carry each owner's current note when its
underlying assignment and dependency interfaces match. You can target a
different owner on each run. A new file for a previously reviewed owner
replaces that owner's note. Identical feedback allows normal reuse. If the
underlying assignment changes, the run drops the old note for that owner.
The source plan stays at its original revision throughout these runs.

Bantam rechecks the accepted file on an ordinary `--reuse-from` run when
only its public test changes. A passing file can ship again without a model call.
If the check fails, the first repair request includes the prior source and the new
diagnostic. The attempt receipt records `changed-public-check`.
Older receipts gain this capability when replayed against their original plan.

When an owner’s instructions change during reuse, its next generation receives
its own earlier implementation alongside the current requirements. It must pass
the current owner and integration checks. A held worker can also resume
from its last runnable source that failed a public check when all its inputs
match. Bantam checks that source again in an isolated workspace and gives the
writer the fresh failure. Earlier jobs without a retained failed candidate
start that owner from its brief.

Bantam checks saved source against its digest, reruns its public test, and runs
the final integration test again. A changed brief, public check, or dependency
interface calls the affected writer back. When only dependency source bytes
change, Bantam tests the existing module against the new dependencies first.
It calls the writer for repair if that check fails. Ctrl-C stops scheduling and preserves verified owners for a
subsequent run.

The [copy editor example](../examples/factory/swarm-copydesk/plan.json) exercises
find-and-replace, undo and redo across four modules. Run it with the same swarm
command and a fresh job ID. To try a controlled integration failure, copy the
example directory and change only the locator brief from “Unicode code points”
to “UTF-16 code units”. Leave every check in place. The owner tests cover ASCII
lookups and the release checks also edit text containing emoji. The job reports
the failing check names. Restore the original brief and use `--reuse-from`
to regenerate the locator and retest the other three modules.

## Make acceptance meaningful

Tests should check the behavior you want, including edge cases. You can use a
separate acceptance script you control:

```bash
--verify 'CANDIDATE_ROOT="$PWD" node /absolute/path/to/acceptance.cjs'
```

Use that option in the build command. The script is mounted read-only; adjacent
files are not mounted automatically. Final acceptance also mounts the candidate
read-only, so tests should write temporary output under `/tmp`.

The default execution boundary is Docker. Setting `BANTAM_SHELL_SANDBOX=host`
explicitly gives executed code your host user's access. Hosted model selection
sends model inputs to that provider.

**[The factory formula](FACTORY-MODEL.md) · [Self-improvement](SELF-IMPROVEMENT.md) · [Docs](README.md)**
