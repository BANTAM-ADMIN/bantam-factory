# Run a Bantam swarm

## Talk to one lead

Type `:swarm` in your current Factory chat. Or open your project in an
interactive terminal and run `bantamfactory swarm`. From a checkout, use
`./bin/bantamfactory swarm`. Select a running local Qwen4 llama.cpp worker
with native tools, the slots API and at least two slots. The prompt changes
to `bantam swarm ❯`. Describe the work as you normally would.

```text
bantam ❯ :swarm
bantam swarm ❯ Check the parser, command line and tests for inconsistent defaults.
bantam swarm ❯ Fix the mismatches and run the relevant tests.
bantam swarm ❯ What changed in the command line?
bantam swarm ❯ :swarm off
```

Bantam keeps the conversation, workspace and verifier. The lead can answer
on its own or divide work among local specialists. Workers see the current
request and their assignment. They can inspect project files and propose
code. Only the lead can edit the workspace, run commands and ask you for
approval. It releases its model slot while the workers run. You'll see the
assignments and a live count of returned reports, then one answer.

- Type a correction while Bantam works to steer the lead at its next step.
  **Ctrl-C** stops the current request and its workers.
- `:swarm status` shows the current server, the last worker round and the
  last request. A follow-up can say `lead only` even when the previous
  worker round is still visible.
- `:swarm 2` or `:swarm 4` limits the team. Choose any number from 2 to 8.
  `:swarm auto` lets the lead use up to eight slots as needed. The server
  configuration stays the same. A limit is a ceiling, so a brief follow-up
  can use just the lead. `:swarm off` continues in regular chat.
- `:swarm demo` runs the separate eight-owner example below. After a demo,
  start or run, `:swarm workflow` and `:swarm watch` use the most recent
  build in this conversation. `:swarm help` shows the short guide.

For small edits, the cost of assigning and reviewing work can outweigh the
benefit of parallelism. Independent modules with clear contracts and fast
checks are a good fit for a Factory job. Compare elapsed time through the
final check, including time the lead spends integrating results.

### What the workers do

For independent files the lead can queue up to 16 assignments at once.
As soon as a slot frees up, the next file can start. A specialist reads
its assigned file and an optional reference, such as a matching test.
It sends back a finding or a proposed change. A new file uses a single
constrained draft. An edit must match exactly one place in the source.
Broader investigations can still use workers that search and inspect files.

Workers cannot run commands or write to the project. The lead reviews
the proposals, can decline any of them, and can select up to eight edits
at a time. Each selection goes through the normal batch write checks,
approvals and rollback. A changed target invalidates the batch. Set
`BANTAM_WRITE_BATCH=0` to keep edits in the lead's individual edit tools.

The lead normally handles short, related edits and their tests itself.
Ask it to use workers explicitly to make parallel work available on a
small task. With the default thinking setting, routine dispatch and
selection use direct responses. Recovery can use reasoning. An explicit
`--think` setting takes precedence for the lead.

### Share a long reference on a local llama.cpp server

This is optional and off by default. Use it when several file workers need
the same specification, source or test. It also works for structured
`swarm run PLAN.json` jobs with common public requirements. It leaves
the regular chat lead, investigations, planning, `swarm start`, agent loops,
Codex and remote models on their existing paths.

Use a **dedicated loopback server for one trusted user**. Slot save and
restore expose model state to clients with access to the server. Keep the
directory outside the project. Other clients must not use the slots.
The example below uses a private RAM-backed directory on Linux. Choose
a time when the GPU is free and use one server for the whole session.

In the server terminal, add the following setting to your normal launch.
The included launcher passes it to stock llama-server as `--slot-save-path`.
For a manual launch, add `--slot-save-path "$BANTAM_SWARM_SHARE_DIR"`
to your usual command and enable the slots API.

```sh
export BANTAM_SWARM_SHARE_DIR="$(mktemp -d /dev/shm/bantam-slots.XXXXXXXX)"
printf '%s\n' "$BANTAM_SWARM_SHARE_DIR"
# With MODEL and SERVER_BIN already set for your local Qwen4 worker
PORT=8085 SLOTS=8 ./scripts/run-qwen-factory-server.sh
```

In the Factory terminal, set the same absolute path printed above.

```sh
export BANTAM_SWARM_SHARE_DIR=/dev/shm/bantam-slots.REPLACE_ME
./bin/bantamfactory chat --profile qwen4-native --endpoint http://127.0.0.1:8085
```

Type `:swarm` and ask the lead to use parallel workers with a common
reference. For example, ask it to review eight callers against one API
specification and cite the exact lines that need changing. Use
`:swarm status` after the round. For a structured job, use the same
environment with `swarm run PLAN.json --endpoint http://127.0.0.1:8085 --measure --json`.
Unset `BANTAM_SWARM_SHARE_DIR` for ordinary operation. After both processes
exit, remove the empty temporary directory. If a process crashed, inspect
that directory for leftover state before reusing it.

Factory matches **rendered tokens**. It needs at least two concurrently
leased slots and 512 common tokens. It checks the save directory with a
short, harmless prompt before saving a real prefix. If the paths disagree,
the server may leave a probe containing only “Bantam” in its actual slot
directory. Check that directory before retrying. Each worker still
sends the complete prompt, including its own assignment. No generated
answer is reused. Private file overrides stay within their own group.
Temporary copies are removed after restoration. Keep enough free RAM for
one model-dependent slot snapshot. A missing API or failed copy falls
back to full prompts. Short jobs and likely warm slots skip the copy.

The chat report shows the number of workers whose server-reported cache
hits covered the prefix. `warm` means a prior input digest suggested that
ordinary caching would suffice. It does not guarantee a hit. Setup counts
include the directory check and discarded samples. In a structured job,
`result.json` contains `sharing` with token counts, bytes written and
timings in milliseconds. The `setupMs` time covers group preparation.
Use the full job clock for end-to-end comparisons, including scheduling,
rendering, checks and retries. A measured workflow lists prefill requests
separately from writers. For structured jobs, compare the same plan with
and without sharing. Use the workflow's wall time and total fresh tokens,
including prefill. The `model.generate` stage measures just the writer HTTP
requests. Its duration overlaps the enclosing `model.request` stage.

The lead sees a shared reference once when it fits the review budget.
If it does not fit, the lead can read it before selecting drafts.
Changed references or targets invalidate the affected edits. Keep the
usual approval and test process. Changing prompt order or batching can
change the model's answers. Compare time per passing job with the same
server and checks. Long answers or warm prompts may leave little to save.

### Read the timings

Use `:swarm status` after a request.

- **Last request** measures the time inside Bantam, including the worker
  rounds and checks. An external terminal timer also counts input handling
  and returning to the prompt. The last round has its own shorter clock.
- **End to end** divides fresh input and generated tokens from the lead
  and its workers by the full request time. Cache hits are excluded from
  fresh input. Missing cache splits leave the fresh rate blank.
- **Per slot** weights the server's rates by how long each request spent
  in its prefill and generation phases. Concurrent requests overlap.
- **Server** samples busy slots across the endpoint, including other
  clients. Peak, average and time at full capacity are estimates. Very
  short bursts may fall between samples.

For a fair comparison, keep the same model loaded and use separate clean
copies of a task with the same checks. Compare regular chat with
`:swarm 2`, `:swarm 4` and `:swarm 8`. Record which results pass and how
long each takes through verification. More workers can increase output
per second while adding work for the lead.

## Start a separate job and see it run

Use a running local Qwen4 llama.cpp worker with native tools, the slots API
and Docker. For another loopback port, pass `--endpoint http://127.0.0.1:PORT`
to each worker command. The default is `http://127.0.0.1:8080`.
[Local model setup](FIRST-RUN-SETUP.md)

```sh
./bin/bantamfactory swarm status
./bin/bantamfactory swarm demo --job-id metrics
```

The [example](../examples/factory/swarm-metrics/brief.txt) builds eight
reporting functions. Each owner works in a private coding cell and can
inspect its own public check. The assembled library must also pass
`release.check.mjs`. `--reuse-check` allows an eligible unchanged submission
to reuse a successful supervisor check. Factory still verifies the handoff
and runs the release tests. Use a fresh job ID for a new run or omit the ID
to let Factory pick one. For the equivalent explicit command, use

```sh
demo=examples/factory/swarm-metrics
./bin/bantamfactory swarm start --brief-file "$demo/brief.txt" \
  --checks-dir "$demo" --independent --reuse-check --job-id another-run
```

Open another terminal in the same directory. You can attach with `watch`
as soon as planning begins. It follows the job into the build automatically.
While planning, JSON reports sequence zero and no active stations. The
browser floor is available once the route has been created.

```sh
./bin/bantamfactory swarm watch metrics
./bin/bantamfactory swarm watch metrics --once --json
./bin/bantamfactory swarm floor metrics
```

The terminal shows working, checking, queued, waiting, passed and held
owners. The activity column shows the latest tool or unmet dependency.
During a foreground build, the slot meter samples the local server once a
second and includes requests from other jobs. The worker may have fewer
busy slots than owners in flight because some owners are running checks.
The rates divide fresh input and output tokens from finished attempts by
elapsed build time. They exclude planning. Missing measurements stay blank.
Watchers read the job files and never poll the worker.

Use the arrow keys or **j** and **k** to page, **g** to return to the first
page, **d** to hide the live board while the build continues, or **q** to
detach a watcher. **Ctrl-C** stops the foreground command. Stopping a
watcher leaves its job running. The browser floor also replays saved work.

`start`, `run` and `watch` show the board automatically in an interactive
terminal. Use `--no-tui` for plain text, `--tui` to request the board or
`NO_COLOR=1` to omit color. Pipes and `--json` always stay machine-readable.
Inside Factory chat, type `:swarm status`, `:swarm start "your brief"` or
`:swarm watch metrics`. Chat uses the workspace, the current local endpoint
when available and its own Ctrl-C handler. Quote paths with spaces.
Use `bantamfactory swarm --help` for the full command list. The existing
`bantam factory swarm` commands still work. With redirected input or output,
the bare `bantamfactory swarm` prints help.

After a measured run, inspect the job without contacting the model.

```sh
./bin/bantamfactory swarm workflow metrics
./bin/bantamfactory swarm workflow metrics --json
```

Factory saves the plan under `plans/<job-id>/` and the result, workflow
profile and successful candidate under `swarm/<job-id>/` in the Factory
home. The default home is `.bantam/factory` in the working directory.
Use the same `--factory-home DIR` or `BANTAM_FACTORY_HOME` in both terminals.
The workflow report counts tokens from the build, across all slots, divided
by elapsed build time including checks. Planning time is separate. Missing
cache counts leave fresh input throughput unknown.

## Choose the assignments and checks

- **Brief only.** `swarm start "your brief"` plans the work and reviews
  generated examples. A passing candidate is a `completed-unverified`
  preview. Supply a separate `--acceptance-test FILE` for independent release.
- **Named files.** Pass `--checks-dir DIR` with one `<owner>.check.mjs`
  per module and a `release.check.mjs` for the assembled project. Factory
  groups planning requests for large checked briefs, up to 48 owners.
  Use `--acceptance-test FILE` to add a separate private gate.
- **Independent files.** Add `--independent` only when modules need no
  imports from other assigned files. Each line starting with `id.mjs:`
  addresses that owner. Unlabeled lines are shared. Direct assignment
  skips the planner. Omit this switch when files depend on each other.
- **Existing plan.** `swarm run PLAN.json --agent-loop --agent-mode adaptive --measure`
  uses native tools and records workflow timings. Without `--agent-loop`,
  `run` uses the existing structured source writer.

`swarm status` reports server-wide slot usage and context without sending
a prompt. `--slots N` caps concurrency for this job and leaves the worker
configuration alone. By default, `start` uses the smaller of the server's
slot count and the number of owners. Dependencies can limit ready work.
With eight slots and enough independent files, four dispatcher threads
can coordinate up to twelve assignments in flight, including owners in
verification. A slot can start the next model request while a check finishes.
Tune `--in-flight` and `--dispatchers` separately if needed.

## Choose a mode

Choose the mode by the output you need and who should decide the next action.

| Command | Who coordinates | When to use it |
| --- | --- | --- |
| `swarm start` | Factory plans, assigns tool-using owners and measures the job. | You have a brief or a directory of operator checks. |
| `factory swarm run` | Bantam schedules one writer per module as its dependencies pass. | You can specify the exports and test the modules together. Set `--slots 1` to run the owners in sequence. |
| `factory swarm pair` | Bantam starts the owner team and an independent whole-project writer, waits for both, then verifies the handoff. | A second implementation may catch a mistake that spans several otherwise correct modules. |
| `factory swarm studio` | A model chooses the next action. It can delegate files, open the site in Chromium, inspect screenshots and request changes. | You want a playable game or static site and a record of the model exercising it. |
| `factory swarm plan` | A model proposes module ownership, interfaces and dependencies. | You have a task and want a plan to inspect before building. |
| `factory swarm reconcile` | Bantam tests two saved implementations without calling a model. | You want to select or combine existing files, or rerun acceptance after improving a check. |

For a single agent editing an existing repository with its own tools and test commands, use the general build workflow. Module swarms produce standalone JavaScript ES modules. [Build a repository candidate](FACTORY-GETTING-STARTED.md#build-a-candidate)

## Run the same job two ways

From the checkout, start Docker and a local llama.cpp server. The module commands default to `http://127.0.0.1:8080`. For another local port, pass its loopback origin with `--endpoint`. This example needs at least two server slots for pair mode. [Local model setup](FIRST-RUN-SETUP.md)

The box office has three modules. The stock owner tracks seats and the journal owner records receipts. They may work concurrently. Once both pass their checks, the office owner combines them. A caller who repeats an earlier request must receive its original receipt, even if available seats have changed. [Example plan and checks](../examples/factory/swarm-box-office/)

```sh
export BANTAM_FACTORY_HOME="${BANTAM_FACTORY_HOME:-$PWD/.bantam/factory}"
example=examples/factory/swarm-box-office
./bin/bantamfactory factory swarm run "$example/plan.json" \
  --slots 3 --n-predict 5500 --job-id box-team --json
./bin/bantamfactory factory swarm pair "$example/plan.json" \
  --slots 4 --n-predict 5500 --job-id box-pair \
  --acceptance-test "$example/acceptance.mjs" --json
```

Use fresh job IDs on subsequent runs, or omit `--job-id` to generate them. The JSON field `candidate` gives the verified output directory. The commands keep generated files under the factory home.

**Slots and context.** With four server slots, `pair --slots 4` allows one whole-project writer and up to three file owners. The box-office graph has only two independent owners ready initially. The solo writer sees all three assignments in one request. Each file owner sees the shared requirements, its brief and its dependencies’ public interfaces. Each request uses its own context window. The server sets that window size. Selecting one worker on a four-slot server leaves the configured window size in effect. `--n-predict` sets the initial output budget per generation.

## Decide what counts as a passing build

An **owner check** exercises one module with its declared dependencies. An optional `handoffExample` demonstrates an observable behavior that its consumers can rely on. Bantam runs the **release check** on the assembled modules. A pair or offline reconciliation can also run an **acceptance test** you supply on each proposed build that passes release. The verifier runs the checks in Docker. Only the verifier receives the supplementary test body. The example exercises repeated request IDs, cancellations, mutated receipts and two independent offices. [Acceptance test](../examples/factory/swarm-box-office/acceptance.mjs)

Pair prefers the team when it passes. If it fails, Bantam can use passing files from the solo project, select the complete solo project or hold the job. If two complete implementations still fail, a reviewer gets up to two attempts to propose an executable assertion against the public specification. When it fails on the team with an assertion error, Bantam replays it on solo and gives one owner the evidence for a repair. The revised project goes through verification again. A reviewer’s reproduction can pass after repair while a broader acceptance test still fails.

| Where to look under the factory home | What it tells you |
| --- | --- |
| `swarm/box-team/result.json` and `attempts/` beside it | Owner results, dependencies still waiting, failed checks and per-attempt prompts and replies. |
| `pairs/box-pair/result.json` | Both arms’ elapsed times and model calls, the final candidate, and review or repair details when applicable. |
| The file named by `handoff.receipt` | Checks for the candidates evaluated. The selection is `base`, `peer` or `mixed`. The `adopted` list names modules with different bytes from the preferred build. A supplied acceptance test has an `acceptanceSha256` fingerprint. |

For `run`, success is `released`. For `pair` and `reconcile`, it is `verified`. Exit code 0 signals success, 1 indicates a held result and 2 indicates a command or setup error. Start with the first failing assertion in the receipt. A missing candidate means there is no verified output to use.

## Recheck or revise a saved build

To compare the two arms of the example again, use the pair’s saved plan and acceptance test. Read `solo.files` from its result because the solo drafts and attempts can vary. The example below uses `jq` to read that field and assumes both arms produced all modules. Use a fresh output directory each time.

```sh
pair_dir="$BANTAM_FACTORY_HOME/pairs/box-pair"
solo_dir=$(jq -er '.solo.files' "$pair_dir/result.json")
./bin/bantamfactory factory swarm reconcile "$pair_dir/plan/plan.json" \
  "$pair_dir/swarm/team" "$solo_dir" --output "$pair_dir/recheck" \
  --acceptance-test "$pair_dir/acceptance.test.mjs" --json
```

The first input is preferred. Supply either a directory containing exactly the plan’s named modules or a finished team job in its original store with all owners accepted. Omitting `--acceptance-test` runs the plan’s ordinary checks. An extra test used in a previous job must be supplied again for offline reconciliation.

To revise one owner, describe the public behavior in a feedback file and reuse the previous team job. Compatible owners can be rechecked from their saved files. The integration check still runs.

```sh
printf '%s\n' 'Exercise a repeated request after the caller changes the first receipt.' > box-review.txt
./bin/bantamfactory factory swarm run "$example/plan.json" \
  --reuse-from box-team --review-owner office --review-file box-review.txt \
  --slots 3 --n-predict 5500 --job-id box-revision --json
```

## Plan a new job or direct a web project

By default, the planner looks for permitted built-ins and existing exports before
adding code. It checks how callers use arguments, results and failure cases.
This also applies to repository plans and replans. Peer review and self-review
look for a concrete failure and the smallest complete fix. For example, if
the contract says `record(receipt)`, a caller cannot assume that
`record(id, receipt)` works or that the method returns the receipt.

Set `BANTAM_REUSE_FIRST=0` for one command to restore the previous prompts.
Use `BANTAM_REUSE_FIRST=1` to enable the guidance explicitly. The switch
does not change saved plans, module writer instructions, scheduling, code
reuse from previous builds or verification gates. A plan generated with the
guidance can change the brief that a writer receives.

Two failures in the supplied examples motivated this guidance. In the box
office, passing an ID as the first argument of `journal.record` broke receipt
replay. In copydesk, counting UTF-16 units in one module and code points in
another broke edits after an emoji. In two local trials of the three example
briefs with three seed offsets, each setting passed 17 of 18 builds. The
guided peer reviewer repaired the Unicode case on replay. Both reviewers
missed the empty booking name and declined booking cases. This small
comparison gives no evidence of a higher overall build pass rate.

To compare prompts yourself, run the following plan command once per
setting, save each plan separately and run both against the same operator
checks. Changing the switch only when running a saved plan skips the
planner comparison.

For a new module swarm, give the planner the public behavior, name the exported functions and specify what callers should observe across files. The example writes a proposed plan. Review its interfaces and supply the test files it names before building. To use existing checks, put `<owner>.check.mjs` for each owner and `release.check.mjs` in a dedicated directory and pass `--checks-dir` with its path. [Plans, shared examples and owner reuse](FACTORY-GETTING-STARTED.md#build-several-javascript-modules-in-parallel)

```sh
./bin/bantamfactory factory swarm plan "Build a shift calculator with clock, label and shift modules" \
  --shared-example "23:59 to 00:01 lasts two minutes" > shift-plan.json
```

For a static site or game, Studio’s coordinator assigns file work and sees the result of browser actions. Build the browser image once. The example uses no generated media. A `reviewed` result records the model’s own playtest. Inspect the returned site, screenshots and event journal to judge what it covered. [Studio setup, image workers and MCP](FACTORY-STUDIO.md)

```sh
docker build -t bantam/studio-browser:1 docker/studio
./bin/bantamfactory factory swarm studio \
  "Build a two-player memory game. Play a match and verify the restart button." \
  --image-worker off --job-id memory-game
```

## What the fourth slot bought in local trials

One RTX 4090 served Qwen4-35B-A3B-Unbound Q4_K_M through llama.cpp with four 65,536-token slots. Times below are wall-clock seconds from CLI start to exit, including the checks each command runs.

| Task | Three-slot owner run | Four-slot pair | What changed |
| --- | --- | --- | --- |
| Ranges, cache and retry utility | 8/8 in 31.2 s | 8/8 in 46.8 s | The pair selected solo after its own team failed on a negative range. The standalone team passed independently. |
| Async keyed queue | 2/5 in 30.3 s, held | 5/5 in 54.5 s | The team inside the pair scored 3/5. An extra check covering 128 timing and duplicate-key combinations rejected it and selected solo. |
| Box office in this guide | 4/4 in 22.4 and 27.7 s | 4/4 in 37.9 and 47.0 s | Both pairs kept the team. Serial owners also scored 4/4 in 19.4 and 25.1 s. |

The queue scores are from the independent five-test contract suite. On a separate replay of two failing queue builds, a reviewer reproduced a team failure and an owner repair raised its score from 3/5 to 5/5. The 128-case check still caught a wrong result for keys A, A, B, so the handoff stayed held. This is a reason to include a check that exercises the *whole* operation. [Queue contract suite](../gauntlet/fixtures/keyed-task-pool-strong/grader/contract.test.cjs)

The box-office grader groups 1,372 seven-request histories into four tests, one per capacity. Each history interleaves two offices and mutates returned receipts. The first trial ran the three-slot team, pair and serial team in that order. The repeat reversed the order and used the packaged checks. The plan was the same. Owner-only times exclude the separate acceptance replay. Pair times include it. On the batch task, separately reverifying the standalone team with the extra check brought its time to 40.8 s. These small trials give examples of the latency and coverage trade-off. [Box-office acceptance test](../examples/factory/swarm-box-office/acceptance.mjs) · [Grading manifest](../examples/factory/swarm-box-office/instrument.json)
