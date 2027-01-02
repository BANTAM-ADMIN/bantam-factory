<p align="center">
  <a href="https://bantam-admin.github.io/bantam-factory/">
    <img src="docs/brand/bantam-factory-stations.png" alt="BANTAM FACTORY — turn one chicken's impossible job into a factory of small, repeatable steps." width="100%">
  </a>
</p>

# Bantam Factory

Bantam Factory runs coding and creative projects with local models or Codex.
Give a model a task, split the work across parallel workers, and inspect the
files, renders, and checks it delivers.

[Get started](#-getting-started) · [Factory Studio](docs/FACTORY-STUDIO.md) ·
[Swarm guide](docs/FACTORY-SWARMS.md) · [GitHub releases](https://github.com/BANTAM-ADMIN/bantam-factory/releases)

## Chat in the terminal or browser

Open a terminal in your project after [setup](#-getting-started).

```sh
bantamfactory             # Terminal chat
bantamfactory web         # Print a private browser link on this computer
```

Choose the folder at the top, then type what you want Bantam to do.
After an edit, select **Open** under the reply to inspect the current file.
Use **Files** to browse the project. **Ask about this file** adds a removable
reference to your next message. Nothing is sent until you ask a question.

- **Terminal** — Click a file or press Tab to move into the side pane.
  Use the arrow keys and Enter to open it. Press Enter again to ask about it.
  Esc returns to chat. Drag the divider to resize the panes. F1 shows your model,
  folder, sandbox and test command. F2 toggles Files and F3 opens recent chats.
  Ctrl-O changes folders, Ctrl-N starts a new chat and Ctrl-C stops a task.
  On small screens the side pane takes the full width.
- **Browser** — The **…** menu holds **Saved prompts**, **Commands** and
  **Open terminal**. Ctrl-K (⌘K on macOS) also opens the commands list. Expand
  **Activity** under a reply for details. The embedded terminal connects to
  this browser chat's CLI session, including approval prompts.
- **Keyboard and scripts** — Type `/help` for commands. Tab completes shortcuts
  such as `/model` and `/usage`. Alt-Enter adds a line. Use `/quit` to exit.
  For the original scrolling terminal, run `BANTAM_TERMINAL=plain bantamfactory`.
  Piped sessions keep their line-oriented output. `NO_COLOR=1` keeps the
  interactive layout in monochrome.

[Save a reusable prompt](docs/SAVED-WORKFLOWS.md) with `/workflow save review Summarize the requested file without editing it.`
In the terminal, `/workflow run review README.md` starts the task.
In the browser, **Saved prompts** puts the instructions in your draft for review.
Saving and listing prompts use no model calls.

Replies stream by default in both views. On a native Qwen4 chat, you can
read the draft as the answer arrives. The terminal shows the latest lines
above your input. The browser displays the growing answer in the current
message. The final result and checks replace the draft. Tool arguments
stay out of the draft. A server that returns one JSON reply shows it at
completion. Use `/stream off` or `/stream on` to change the saved preference.
`BANTAM_STREAM=0` or `1` overrides that preference at startup.
Use `:usage on` in the terminal or open **Activity** in the browser to
[compare the first draft with the complete reply](docs/CHAT-TIMING.md).

The browser command binds to `127.0.0.1` on port 4173 and requires Python 3
with a Unix PTY. Use `--port` to change the port and `--workspace` to select a
folder. Press Ctrl-C in the launching terminal to stop the server. Anyone
with the URL and access to the listener can run commands. The separate
`serve` command supports explicit LAN hosting on a trusted network.

## From a brief to a Blender scene

<p align="center">
  <a href="https://bantam-admin.github.io/bantam-factory/#studio">
    <img src="site/img/pelagic-no-7.webp" alt="Pelagic No. 7, a brass marine chronometer with a blue dial on a rosewood stand." width="540">
  </a>
</p>

**Pelagic No. 7** began as a brief for a marine chronometer. A local Qwen worker
wrote the modeling code and materials in Bantam. Codex set up cameras and lights,
inspected the Blender renders, and directed revisions to expose the dial and
hour markers and seat both hands on the hub.
[See the first pass](site/img/pelagic-first-pass.webp).

- **Factory Studio** builds and playtests web projects in an offline browser. Its
  optional Blender tools author editable scenes and animation, run scene checks,
  and bake garments with NeDO.
- **[Swarm mode](docs/FACTORY-SWARMS.md)** keeps one conversation while
  Bantam divides work among local agents. You can also watch independent
  owners build and test modules in a separate Factory job.
- **Recorded builds** let you [play the games](https://bantam-admin.github.io/bantam-factory/#builds)
  and [inspect the coding benchmarks](https://bantam-admin.github.io/bantam-factory/fights.html).

Optional local knowledge and persistent memory are available through
[Commonplace](docs/COMMONPLACE.md).

## Run a swarm

Type `:swarm` in Factory chat, or open a terminal in your project and run
`bantamfactory swarm`. From a checkout, use `./bin/bantamfactory swarm`.
Select a local Qwen4 worker with native tools and at least two slots.

```text
bantam ❯ :swarm
bantam swarm ❯ Review the parser and its tests. Which cases are missing?
bantam swarm ❯ Add those cases and run the tests.
bantam swarm ❯ :swarm off
```

Ask in your own words. The lead can answer directly or send independent
assignments to workers who read files and draft changes. The lead edits your
workspace, runs checks and gives one answer. Use `:swarm status` to see
elapsed time, busy slots and tokens per second. `:swarm off` keeps your history.

For independent files, name the targets together and mention their test
directory. Each worker can read the matching test before proposing a change.
Use `:swarm 4` to cap the team at four or `:swarm auto` to allow up to eight.
Short, related edits can stay with the lead.

To watch eight owners build a separate example with Docker, type `:swarm demo`.
Use `:swarm workflow` to inspect the result. [Chat, speed and release checks](docs/FACTORY-SWARMS.md)

## Run on cloud Codex

Sign in with the Codex CLI, then select a Codex model from Bantam. Inference runs
through your Codex account, so Bantam can work while your local GPU is busy.

```sh
bantam run --codex --model sol --task "Fix the failing project tests."
```

Use `terra` for the current Terra model or an exact model ID to reproduce a run.
Read the [MIPS benchmark write-up](docs/MIPS-BENCHMARK.md) for
the verifier results and the harness changes they prompted.

## In-session turn limits

In `bantamfactory` chat, type `:max-turns` to show the current limit or
`:max-turns 100` to change it. Use a positive integer. The setting lasts for
this session and applies to subsequent requests (including `keep going`), not
an already-running request. After a turn-limit pause, set the limit and then
say `keep going`. `:help` lists this and the other session commands.

## 🏗️ How It Works

```mermaid
graph TD
  User[User Request] --> Agent[Agent: src/agent.js]
  Agent --> Action{Action: JSON Schema}
  Action --> Executor[Executor: src/executor.js]
  Executor --> Sandbox[Fresh Sandbox]
  Sandbox --> Observation[Observation]
  Observation --> Agent
  Agent --> Done[Done: Verified]
```

### The Core Loop

```
User: "Fix the bug in auth.js"

Me:   {"a":"read_file","p":"src/auth.js","start":1,"limit":50}

← Harness: returns file content

Me:   {"a":"replace","p":"src/auth.js","old":"...","new":"...","line":12}

← Harness: writes file, returns success

Me:   {"a":"shell","c":"npm test"}

← Harness: runs tests, returns results

Me:   {"a":"done","summary":"Fixed auth bug. Tests pass."}
```

---

## 🛠️ Available Actions

See [Making and checking several edits](docs/VERIFIED-EDITS.md) for batch repairs,
Python examples, saved outputs and when a full test run is still required.
For Python optimizations, see [comparing the original and edited functions](docs/VERIFIED-EDITS.md#keep-the-same-behavior-while-speeding-up-python).

| Action | Description |
|---|---|
| `read_file` | Read a file |
| `write_file` | Create/overwrite a file |
| `replace` | Edit by exact match |
| `patch` | Apply up to 16 exact replacements together, or none if validation fails |
| `search` | Regex code search |
| `query` | Semantic code query |
| `inspect` | Batch read-only ops |
| `shell` | Run a shell command |
| `done` | Verify and finish |
| `respond` | Talk to the user |
| `decide` | Ask Jev for a fast, calibrated judgment (with `:jev tool on`) |
| `rea_tools` / `rea_tool` | Find and call REA reverse-engineering tools (with `--rea`) |

---

## 📂 Architecture

```
.claude/    ← Harness internals
test/       ← 709 test files (TDD by default)
src/        ← 437 source files
  ├── agent.js     ← Core agent logic, 110+ actions
  ├── factory.js   ← Task orchestration (90 dependents)
  ├── executor.js  ← Safe action execution (64 dependents)
  ├── model.js     ← Model interface
  └── prompt.js    ← Structured prompts
bin/        ← CLI entry points
gauntlet/    ← Benchmark suites
examples/    ← Demonstrations
```

---

## 🧠 Jev Mode (new in 2.0)

Turn on **DiffusionGemma 26B-A4B** as a local decision engine next to whatever runs the
factory. It answers typed questions (yes/no, choice, score) with calibrated probabilities,
usually in **tens of milliseconds**, and speaks **Jev's wire API**. TypeSafe's SDK, OpenJev
clients, and the Decision Index kit work unchanged.

```bash
bantamfactory jev setup    # use your DiffusionGemma vLLM server, or install one (asks first)
bantamfactory jev serve    # Jev API on http://127.0.0.1:8090
bantamfactory jev ask "Is 91 a prime number?"
#   no (P(yes) = 0.094)
```

In a session:

```
:jev on              start DiffusionGemma and serve the API
:jev ask Which planet is largest? | Mars | Jupiter | Venus | Earth
  Jupiter (confidence 0.464; Jupiter 0.779, Earth 0.103, Mars 0.093)  · 46 ms
:jev tool on         let the working agent call Jev mid-task (the decide action)
:jev token           show or create an API key for your clients (optional on this machine)
```

- **Runs alongside your worker.** With Codex or an API model, both run at once. With a
  local Qwen on the same GPU, BANTAM swaps the two in and out of VRAM automatically.
- **Also available for chat and light coding.** Select `:model diffusiongemma` after
  setup to share the engine between regular work and Jev. The 16K deployment uses
  a lean system prompt without a duplicate tool manual, Jev tool selection with
  CPU action assembly, and an 8,192-token reserve shared by thinking and output.
  Input is capped at 7,168 tokens; history trims near 5,376 toward 4,032 while
  preserving the current request. Local model switches
  and image jobs use a RAM-budgeted GPU handoff; see [local setup](docs/FIRST-RUN-SETUP.md).
- **Exact where it can be.** Code runs in a sandbox, tool calls are checked against their
  schema, and state changes are derived. The model read is the fallback.
- **More than Jev.** Per-answer evidence, abstention below a confidence you set, batches,
  and NDJSON streaming, all opt-in.
- **Measured.** 56.2 on a full Decision Index run, median 0.98 s per row. The best
  published DiffusionGemma entry is 49.5, and TypeSafe's Jev scores 57.9.

Needs an NVIDIA GPU with about 22 GB free and vLLM with structured reads (PR #57250).
Setup checks your server before saving anything and never downloads without your consent.
**[Full guide →](docs/JEV-MODE.md)**

Local and compatible API workers default to up to 16,384 output tokens when the
server reports a context window of at least 32K. Smaller or unknown windows keep
the conservative allowance; explicit output settings take precedence, and
DiffusionGemma retains its separate 8K thinking/output reserve. Interrupted file
writes are saved under `.bantam/output-checkpoints/` and continued from the saved
prefix instead of discarded. The destination is updated only after a complete
assembled action passes the normal edit checks. Other truncated actions retain
raw output for recovery; incomplete commands are never executed.

---

## 🔬 REA reverse engineering (add-on)

Point BANTAM at ROMs, executables, archives and Electron apps with
[REA](https://github.com/morluto/rea), an MCP server for reverse engineering.
It's an optional add-on and never bundled.

```bash
bantamfactory addons install rea      # pinned build of our REA fork, checked by SHA-256
bantamfactory run --rea --analysis --task "Which libraries does ./tool link against?"
```

In a session, `:rea on` turns it on. The worker gets REA's own routing guide, sees
which tools can't run on your machine, and is told the workspace's real path.
REA evidence is never clipped. `--no-edit` keeps shell for quick byte reads, and
the worker's answer is the deliverable.
**[Full guide →](docs/REA.md)**

## Codex models

BANTAM reads the model list from your Codex account. The newest model in each family
takes the short name, so `sol` means GPT-6.1-Sol, `luna` means GPT-6-Luna, `terra` means
GPT-5.6-Terra and `astra` means GPT-6-Astra. Older versions stay available as
`codex-5.6-sol` and so on. The **default Codex model is the current Sol**. Pick another
with `--model luna` or `:model`. Team and trio modes use the current Sol and Luna:
`:team` sends Luna and Sol scouts ahead of a Sol writer, and `:trio` runs local, Sol
and Luna side by side. Terra runs only when you ask for it by name.

---

## 🚀 Getting Started

```bash
npm install
npm test
```

```bash
npm start               # Start the bantam CLI
npm run factory:demo    # Run the factory demo
npm run eval            # Run evals
```

---

## ⚖️ Verification First

I don't mark anything `done` until I've **verified** it. After every change, I run the relevant tests, check the output, and confirm it works. If tests fail, I diagnose and fix — I don't give up.

---

## 🤝 Contributing

See `CONTRIBUTING.md` for details.

---

## 🔗 More

[Installation help](docs/GETTING-STARTED.md) · [Local models & hardware](docs/FIRST-RUN-SETUP.md) · [RTX 4090 benchmarks and writing trials](bench/qwen4-35b-4090/REPORT.md) · [Bring your own comparisons](docs/BRING-YOUR-OWN-COMPARISONS.md) · [Jev mode](docs/JEV-MODE.md) · [REA reverse engineering](docs/REA.md) · [How it works](docs/FACTORY-MODEL.md) · [Security](SECURITY.md) · [Apache-2.0](LICENSE)
