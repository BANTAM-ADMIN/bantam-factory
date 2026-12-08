# Factory Studio

For a module build with executable release checks or an independent second implementation, see the [swarm guide](FACTORY-SWARMS.md).

Qwen coordinates a static web project, delegates source files to parallel model
slots, commissions assets, and playtests the result. It sees the pixels after
each browser action and can use them to decide what to change.
A browser probe evaluates JavaScript in the candidate page and returns the value
of the last expression. It can import a project module or wait for an observable
change, such as a receipt appearing after a form submission.

A probe waits up to three seconds on its first call by default. For a known
delay, set `probeWaitMs` to 100–12000 milliseconds. If the computation is still
running, Studio returns a fresh screenshot and `probeStatus: "pending"`. Send
`{"action":"resume"}` to collect the original result. `look` can inspect a frame
while it runs. Collect or discard the probe before sending new input. A blocked
input reports `actionApplied: false`. If the
20-second execution deadline expires, open or reload the page to start fresh.
An action already applied to application storage may persist across reload.

If Chromium applies an action but cannot capture the frame, Studio returns the
action or probe result with `frameError` and a recovery action. Use `look` to
retry the screenshot. Repeated capture failures may require a page reload.

Rebuild the browser image with the command below when upgrading an existing
installation to pick up browser updates.

## Click a named control

Send `{"action":"open","includeControls":true}` to receive the screenshot and
the page’s accessible controls together. Each entry includes a role and name.
When the page provides surrounding labels, `context` lists up to three from
outermost to innermost. Two buttons named “Hold” in an equipment table can
therefore have different contexts such as `["Equipment","Silver Wren"]` and
`["Equipment","Pine Kite"]`. Studio uses row headers, or a neighboring named
cell if the row itself has no label or header. Named fieldsets and dialogs also
supply context.
An enabled entry has a `ref`. Pass it back as `{"action":"click","ref":"…"}`.
Chromium scrolls the control into view and sends a pointer click. This lets a
playtester distinguish actions such as “New deal” and “Reset scores” even on a
small screen. To type into a named field, send
`{"action":"text","ref":"…","text":"Rowan"}`. Studio focuses the editable field
before sending the text. Omit `ref` to type at the current focus.
Use screenshot coordinates for a game drawn entirely on a canvas.

To refresh the list, use `{"action":"controls"}`. Each page contains up to 48
controls and may contain fewer when labels are long. For another page pass the returned `nextOffset` as `controlsOffset`.
Only references from the latest list in the current session are valid. If a
control changes name or context, becomes disabled, or is covered, Studio returns
`actionApplied: false`, the reason, and a refreshed frame and list. A dialog
may expose its own action to continue. A control’s accessible name comes from the candidate
application. Verify what the click did by inspecting the resulting UI or state.

## Choose the image worker

Open **Settings → Image worker**, choose **Local**, **Codex** or **Off**, and
select **Save**. This preference also applies to Studio jobs already open,
starting with their next media request. Qwen keeps its own vision and coding
model across all three choices.

| Choice | What happens to a media request |
| --- | --- |
| Local | A registered ComfyUI workflow or the installed CUI renderer generates or edits images. With CUI, images and H3 video in one request share a GPU handoff. After the final render, CUI starts restoring Qwen while Bantam copies the assets. |
| Codex | The signed-in Codex image worker generates or edits up to three images at once across Studio jobs. Qwen stays available on the GPU during image generation. A video request uses local H3 and requires CUI. |
| Off | Studio declines image and video generation. The browser and file workers remain available. |

The CLI reads and writes the same preference. Register the installed CUI
checkout once to enable the Local option. An already-running Stage handles its
own queue. With Stage closed, Bantam uses CUI's headless renderer.

```bash
bantamfactory factory settings image-worker local --cui-root /path/to/cui
bantamfactory factory settings image-worker codex
bantamfactory factory settings image-worker
```

Use `--image-worker local|codex|off` to override the saved choice for one Studio
run. An explicit `BANTAM_IMAGE_GENERATION_PROVIDER` or legacy
`BANTAM_CODEX_IMAGE` environment setting also takes precedence over the saved
preference. Set `BANTAM_CUI_PYTHON` if CUI's Python dependencies are installed
in a separate environment.

### Connect your own ComfyUI server

Run your workflow successfully in ComfyUI, export it in **API format**, and keep the
export alongside a small configuration file on the Bantam host. Point it at your
server and name the inputs and output nodes from your graph. For example, use
this configuration for a graph whose text input is node 4 and image output is node 9.

```json
{
  "url": "http://127.0.0.1:8188",
  "workflow": "my-workflow.api.json",
  "bindings": { "prompt": ["4", "text"] },
  "outputs": ["9"]
}
```

Select **Settings → Image worker → Local**, enter the absolute configuration path,
and save. The CLI can register the same file.

```bash
bantamfactory factory settings image-worker local --comfy-config /path/to/comfyui.json
```

Studio reuses the graph's models, default dimensions and other inputs. Optional
bindings are `seed`, `width`, `height`, `filename_prefix` and `image`. For example,
`"image": ["10", "image"]` lets Studio upload a project PNG, JPEG or WebP into
a LoadImage node for edits. For a custom size, bind both dimensions. Each
configured output must return images. Both the workflow and its models and
custom nodes are maintained by the operator. See the [example configuration
and API graph](../examples/comfyui/) and [ComfyUI server routes](https://docs.comfy.org/development/comfyui-server/comms_routes).

A custom server manages its own queue and GPU. Use the registered CUI renderer
for automatic shared-card handoffs or H3 video. A job can override the Studio
workflow with `--comfy-config FILE`, or a host process can set
`BANTAM_COMFYUI_CONFIG`. Clearing the field in Settings restores the registered
CUI image renderer. Studio stores returned images under the candidate's
`assets/generated/` directory.

## Run and review a project

Build the browser container once from the Bantam checkout. Start a
vision-capable llama.cpp endpoint. Studio defaults to the local Qwen gateway
on port 8080. The number of worker slots controls how many files can be built
at once.

```bash
docker build -t bantam/studio-browser:1 docker/studio
bantamfactory factory swarm studio \
  "Build a constellation puzzle. Make a crest, test the win state, then replay." \
  --endpoint http://127.0.0.1:8080 --job-id constellation
```

To work from an existing site, add `--workspace /path/to/public-site`. Supply
browser-ready files with local asset paths. Chromium runs offline against a
read-only mount of the candidate. The job prints the candidate's `site` path.
Its parent directory contains `events.jsonl`, screenshot files in `frames/`,
and `result.json`. A `reviewed` result records Qwen's own playtest. Use the
event log and frames to inspect its actions and observations. To finish as
reviewed, the coordinator must send a browser click, key, text, or scroll action
on the current build. A probe can then verify the resulting application state.
The coordinator sees the remaining turns, per-slot context window, last prompt
size and elapsed time. The job also records cumulative input and output tokens
reported by the coordinator and file workers, along with the count of metered calls.

For a long review, `--history-mode editable` lets Qwen replace its working
notes and choose which visible turns to retain. It can reread candidate files.
Studio reserves room for output and screenshots and uses the local tokenizer
when history approaches the slot limit. Each request includes the operator's
original goal. The event journal preserves every turn for review, including
the IDs visible when Qwen made an edit. The default `rolling` mode uses
the existing 18-turn, 64,000-character history window.

## Use the tools over MCP

```bash
bantamfactory mcp serve --room /path/to/room --toolsets studio \
  --studio-site /path/to/public-site --local-endpoint http://127.0.0.1:8080
```

Each named MCP caller gets its own candidate and persistent browser. The tools
are `studio_files`, `studio_build`, `studio_media` and `studio_browser`. Browser
actions return native MCP image content. To keep the shared room tools too,
pass `--toolsets room,studio`. For client connection commands, see [Bantam MCP](MCP.md).
