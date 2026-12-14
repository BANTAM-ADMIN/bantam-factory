# Run a Bantam swarm

Choose the mode by the output you need and who should decide the next action.

| Command | Who coordinates | When to use it |
| --- | --- | --- |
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
