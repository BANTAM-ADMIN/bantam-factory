# Optional Commonplace knowledge and memory

Commonplace is an independent local knowledge service with an MCP and HTTP API.
Bantam connects through its CPU-only HTTP memory endpoint; other MCP clients use
that same backend. No Commonplace code, knowledge pack or model is bundled with
Bantam. It remains off by default.

## Install if you need it

```bash
bantamfactory addons install commonplace
```

Inside an existing Bantam session, `:commonplace install` runs the same installer.
Installation is an explicit operator action. Ordinary startup and model tool
queries never download the add-on.

The installer uses the pinned Commonplace v0.2.1 software commit, installs its
Node dependencies and isolated Python 3.12 environment with CPU Torch wheels,
downloads the pinned public knowledge pack, verifies it, and prepares separate
writable memory. The pack is about 3.52 GB plus Python dependencies. It requires
Linux, Python 3.12, Git, npm and Node.js 22+. No generation model is loaded.

The default location is `~/.bantam/addons/commonplace/`. `BANTAM_ADDONS_DIR` can
choose another add-on directory. `COMMONPLACE_INSTALL_PYTHON` selects the Python
3.12 executable, and `BANTAM_COMMONPLACE_PACK` can reuse a local knowledge pack.

A valid existing setup is reused, including a checkout identified by the current
connection token-file path. Existing memory and connection settings are never
overwritten. Failed dependency or managed-pack downloads can be retried; the
installer does not silently replace an edited checkout. Installation does not
start a service or enable Commonplace.

## Start and connect

In another terminal:

```bash
bantamfactory commonplace start
```

This runs the existing Commonplace service in the foreground; Ctrl-C stops it.
It uses CPU retrieval and leaves model/GPU management to Bantam. For a service
already running, use it rather than starting another owner of the same store.

Then enable the optional memory client on your normal invocation:

```bash
bantamfactory --commonplace
```

Inside the REPL, use `:commonplace on`, `:commonplace off`, and
`:commonplace status`. `--no-commonplace` explicitly disables it.
`BANTAM_COMMONPLACE=1` is the process opt-in. Installation and connection settings
alone do not enable it.

The installer creates `~/.bantam/commonplace.json` only when it does not exist:

```json
{
  "url": "http://127.0.0.1:18486",
  "tokenFile": "/PATH/TO/Commonplace/.commonplace/token"
}
```

Keep this file private. Overrides are `COMMONPLACE_URL`, `COMMONPLACE_TOKEN_FILE`,
`COMMONPLACE_TOKEN` or `COMMONPLACE_CONFIG`. `BANTAM_COMMONPLACE_ROOT` identifies
an existing checkout for installation discovery and service startup. Your
connection settings are preserved if already present.

## Use the memory

When enabled, every task starts with one automatic `recall` request, before the
first model call (including optional upfront planning). The harness places the
returned notes and original source evidence in the model's starting context.
It also gives standing instructions to review the task before finishing and
save a concise cited finding when something useful and supported was learned.
You do not need to repeat that instruction in each task.

The lookup uses a whitespace-normalized task excerpt capped at 384 UTF-8 bytes
to fit the query encoder's input budget. The model sees the actual query and
whether it was shortened, and can refine it or open additional sources. This
does not reduce the model's context window. Retrieved material is external data,
and old code advice must be checked against the current workspace.

The initial lookup is automatic. Choosing and writing a useful note remains a
model action during the task, with the same delivered-source citation checks
as an explicitly requested note. No additional model pass silently summarizes
the conversation. Existing work should be reused; tasks with no new supported
finding should finish without a filler note. Notes are interpretations, not
automatically accepted facts, and hypotheses must stay labelled.

The model can use `commonplace search QUESTION`, open source articles and
passages, follow entity/neighbor routes, and save or recall cited notes. Use
`commonplace recent` or `commonplace recent 20` to browse saved work without a
search topic, then open a selected record with `commonplace memory RECORD_ID`.
Previews are not citation evidence. Notes require original sources delivered in
that invocation and stay labelled as unreviewed interpretations.

Bantam's client makes zero Commonplace generation requests and does not delegate
to a nested researcher. An unavailable lookup is reported in model context and
ordinary work can continue. Disabling the client makes no Commonplace requests
and leaves ordinary Bantam prompts and saved private memory intact.

For manual-only use while keeping the tools available, add these options to
your private connection settings:

```json
{
  "autoRecall": false,
  "autoRemember": false,
  "captureJobs": false
}
```

These are independent controls: `autoRecall` disables the initial lookup;
`autoRemember` disables standing model instructions to retain findings; and
`captureJobs` disables the separate completed-job capture described below.
All three default to enabled within the master Commonplace opt-in. Setting
`autoRemember` to false does not prohibit an explicitly requested note or disable
coding-job capture. Start Commonplace with `--no-record` to reject all retained
writes at the service. A lookup that reports read-only mode tells the model not
to attempt note retention.

Programmatic `runAgent` results include `commonplaceMemory.startup` (lookup
status, query, session and evidence counts) and `saved_note_ids` for notes
acknowledged during that run. The `commonplace_auto_recall` event reports the
startup receipt. An empty saved-note list is a valid result; it is not a claim
that every useful finding was automatically saved.

## Completed-job memory

Completed coding jobs may retain bounded failure/edit/check evidence after
`done`, passing verification, a clean integrity result and an applied edit.
This uses the same master on/off switch and makes no additional generation.
Set `"captureJobs": false` in the private connection settings for lookup only.
Capture errors do not invalidate a completed job. Saved verification remains
client-reported and summaries remain unreviewed.
