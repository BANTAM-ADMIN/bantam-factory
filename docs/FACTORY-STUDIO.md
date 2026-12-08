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

## Model in 3D with Sculta and Blender

Choose **Settings → Studio 3D modeling → Sculta + Blender** to give new
Studio jobs and Studio MCP participants the modeling tools. **Sculta** enables
geometry and preview rendering alone. The default is **Off**. The terminal can
save the same preference or override it for a single job.

```bash
bantamfactory factory settings modeling-worker sculta-blender
bantamfactory factory swarm studio \
  "Model a desk lamp. Inspect the preview, adjust its shade, then deliver a Blender scene." \
  --modeling-worker sculta-blender
```

Sculta runs locally through the optional `sculta-3d` npm package. For a checkout
installed without optional packages, run `npm ci --include=optional`. For the
Blender handoff, install Blender with its glTF importer and Cycles CPU renderer
and put `blender` on PATH, or set `BANTAM_BLENDER_BIN` to its executable path.
The handoff has been tested with Blender 4.0.2.

- `studio_model_view` with `{"action":"guide"}` returns the installed language
  reference and a working example.
- `studio_model` takes a short asset name, complete Sculta-Pipe source, and an
  optional camera view. Qwen receives actual preview pixels, named parts,
  dimensions and mesh checks. To revise, it submits the updated source under
  the same name. Every named mesh appears in the exported scene. Keep one
  copy of each component to avoid coincident surfaces. Each caller has its own
  warm geometry engine.
- `studio_model_view` with `{"action":"preview","name":"lamp","view":"quad"}`
  shows another view of the last successful build. With `"action":"blender"`
  it imports the accepted GLB into local Blender, frames it with a camera and
  lights, saves an editable scene, and returns a CPU-rendered PNG. Select
  `iso`, `front`, `back`, `left`, `right` or `top` for Blender.
  Qwen authors geometry in Sculta-Pipe. Bantam runs its own Blender import
  and rendering script. This workflow uses the CPU while the LLM stays on its GPU.

Each successful action returns paths below the candidate’s `assets/models/`.
Earlier revisions remain available if a subsequent edit fails. Open the returned
`scene.blend` in Blender to edit individual meshes and materials. The included
`source.sculta` reproduces the geometry and `model.glb` is ready to load as a
web asset. The name shortcut lasts for the Studio session. A later job can read
the saved source and submit it to `studio_model` again. A standalone model
can finish after Qwen reviews the render. A web project still requires a browser
playtest. See the [Sculta project](https://github.com/wrong-nebula/sculta).

## Rig and animate a Blender scene

With **Sculta + Blender** selected, build the optional scene worker from the Bantam checkout.

```bash
docker build -t bantam/studio-blender:1 docker/studio-blender
bantamfactory factory swarm studio \
  "Create a rigged character on a railway platform. Animate a wave and inspect the first, middle and last frames." \
  --modeling-worker sculta-blender
```

Studio can assign different Python files to the model's workers. A scene recipe uses Blender's `bpy` API to build meshes, skin weights, bones, pose keyframes, cameras and lights. `studio_blender_scene` takes a project-relative `script` and up to four timeline `frames`. For example, `{"script":"main.py","frames":[1,13,25]}` returns a labeled camera contact sheet, an editable scene and its rig inventory. The recipe must assign an active camera. The default preview uses EEVEE on software Mesa. Pass `"renderer":"cycles"` for a CPU path-traced preview. It runs in an offline CPU container with the candidate mounted read-only. Its working directory and import path include `/project`. Studio keeps accepted revisions in `assets/scenes/`. To change the animation, edit the recipe or a helper module and render again. The host Blender executable used by the Sculta mesh handoff is a separate option.

### Check an animated scene against a repair brief

For a job with a measurable requirement, place `blender-checks.json` at the root of the seed workspace and pass that directory with `--workspace`. Studio copies the requirements when it opens the job. For example, this brief checks whether a sleeve crosses a jacket during frames 1 through 25.

```json
{
  "mode": "repair",
  "stage": "scene",
  "frames": [1, 25],
  "checks": [
    { "type": "surfaces", "objects": ["Sleeve", "Jacket"] }
  ]
}
```

Studio reopens the exported scene and checks the named objects at every integer frame in the inclusive range, independently of the frames requested for the preview. A failing check returns frame ranges and the first finding. When the geometry is visible to the camera, the preview includes a detail from the failing frame. Each revision stores its measurements in `checks.json` beside the blend file.

For a scene-stage repair, the swarm coordinator renders the seed before its first model call. It uses `"entry": "scenes/character.blend"` or another project-relative `.blend` or `.py` path from the manifest. If you omit `entry`, it uses a root `main.py`, then a single unambiguous `.blend` file. With several scene files and no entry script, choose the entry explicitly. The event journal records this inspection as turn 0. The first model turn receives its measurements and camera image, or the render error if opening the seed failed. A surface finding includes a world-space location, the source meshes' vertex and shape-key counts, and their modifier types. File workers also receive the current measurements when they edit the source. Manual Studio sessions can inspect an existing blend by passing its path as `script` to `studio_blender_scene`.

Choose the pairs that matter to the brief. `surfaces` detects triangle intersections on evaluated mesh surfaces. Repeating a mesh name checks its nonadjacent triangles for self-intersection. Intentional contacts can be left out. A surface check covers crossings at the sampled poses. Fully enclosed meshes, clearance distances, render-only modifiers and motion between samples need their own assessment.

For a hinge or attachment, an `anchor` check measures world-space separation in Blender units. Each endpoint accepts an object-local XYZ coordinate or a named mesh vertex group. A vertex-group endpoint follows the centroid of its evaluated vertices with positive membership weight. This tracks the physical feature when it deforms or the mesh origin moves. A missing or empty group fails the check. For example, this check follows a labeled socket on one mesh and a labeled pin tip on another.

```json
{"type":"anchor","objects":["Lid","Pin"],"points":[{"vertexGroup":"LeftSocket"},{"vertexGroup":"LeftTip"}],"tolerance":0.006}
```

For a long hinge, label and check each end separately so a lid tilted around the midpoint also fails. A rigid attachment measured against an object's origin can use `[0,0,0]` for that endpoint. Supply up to eight checks over at most 480 consecutive frames.

Use `"stage":"cloth"` to begin checking after a NeDO bake. A scene-stage brief also checks subsequent bakes. In repair mode Studio requires passing results on the current deliverable to finish as reviewed. A new source build invalidates the earlier result. In `"mode":"review"` the job can return a reviewed scene with measured findings. Read `blenderChecks.selectedBlend` in the job report for the selected artifact. A reviewed job selects the current revision. A blocked job selects the best measured revision, ranked by failing checks and then failing frames. The value is `null` if no revision was measured.

### Bake a garment with NeDO

Install the [NeDO inference release](https://github.com/zhojyu/nedo/tree/df8f8945dabcc45cb35e5b664cddb71f00b40c61) and its pretrained checkpoint in an operator-owned location. Its Python environment needs CUDA-capable PyTorch and NVIDIA Warp. The GPU needs headroom alongside the LLM. Bantam serializes cloth solves and runs the scene renders on the CPU.

```bash
bantamfactory factory settings nedo --root /path/to/nedo --python /path/to/env/bin/python
bantamfactory factory settings nedo
```

The setting exposes `studio_blender_cloth` in new Blender-enabled jobs and MCP sessions. The environment variables `BANTAM_NEDO_ROOT` and `BANTAM_NEDO_PYTHON` can override the saved paths. Use `factory settings nedo off` to clear the saved configuration.

Model the garment in metres as one open, single-layer surface. Put its attachment vertices in a named vertex group. Give the moving body a named collection of closed, low-poly collision meshes driven by the same rig as the visible skin. Hidden-from-render proxies work. Keep the garment topology stable and place it clear of the body in the initial pose. Use 2–480 frames, up to 6,000 garment vertices and 12,000 total collider vertices per frame. Multiply each vertex count by the number of frames. The complete take can contain up to 720,000 garment samples and 1,440,000 collider samples. For example, a character with a skirt could use the following call, substituting the actual returned scene path.

```json
{"blend":"assets/scenes/<revision>/scene.blend","garment":"Skirt","pins":"Waist","colliders":"Colliders","frames":[1,13,25]}
```

The optional `fabric` field selects `light`, `medium` (default), or `structured`. These presets vary areal density, stretching, bending, and friction. The Blender material controls appearance separately. Blender samples the evaluated colliders each frame. NeDO simulates the garment and its attachments on CUDA. Studio stores the result as a separate mesh with animated shape keys, retains the hidden source garment, and preserves the body rig and actions. The scene plays offline in Blender. The tool returns the solver's step count, elapsed time, worst reported penetration and edge stretch at its check intervals. Inspect the camera frames as well as those measurements. Changing the body motion or pattern requires a fresh bake from the source scene.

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
reviewed for a web project, the coordinator must send a browser click, key, text, or scroll action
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
are `studio_files`, `studio_build`, `studio_media` and `studio_browser`. Enabling the modeling worker adds `studio_model` and `studio_model_view`. Browser
and model previews return native MCP image content. To keep the shared room tools too,
pass `--toolsets room,studio`. For client connection commands, see [Bantam MCP](MCP.md).
