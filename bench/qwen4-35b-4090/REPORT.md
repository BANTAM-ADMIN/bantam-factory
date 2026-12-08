# Running Qwen4-35B-A3B on one RTX 4090

Field report, December 4–7, 2026. This is a record of one workstation: a 24 GiB RTX 4090 at a 350 W limit, Ryzen 9 5900X and 62.7 GiB of system memory. The tests cover model serving, code, game builds, roleplay, editing and forward writing in an offline copy of a book-writing workflow.

## What we landed on

| Work | Choice on this machine | Evidence behind it |
|---|---|---|
| Local writing, RP, vision and experimentation | **Unbound Q4_K_M on llama.cpp, four 65,536-token slots.** Keep the model resident on the internal model drive. | A lone writer got about 90 output tokens/s. Four writers finished the same eight short generation jobs at 167–171 aggregate tokens/s. Four slots also let a short request start while another is reading a long manuscript. |
| Two local Unbound agents | On this build explicitly select slots 0 and 1 if both are dedicated. | 127 aggregate tokens/s on 0+1 against 68 on 0+2 in controlled repeats. Other placements and software builds need their own test. |
| Fast single-user output on the previous Heretic setup | Patched Basalt-Ada with DFlash2. Use the validated prefill patch and tune chunk size to the workload. | Around 244–247 effective output tokens/s on the ten-request short suite, with one configuration reaching 7,810 input tokens/s on a fresh 60K catalog. |
| Long-context or correctness-sensitive Heretic coding | llama.cpp without a drafter, microbatch 1,024 for the tested long-input workload. | Correct 60K retrieval for four clients in 35.65 s. On two-user code tasks it passed 57/60 assertions versus 45/60 on batched Basalt. |
| Tilde forward writing | Keep hosted Flash as the default writer. Treat local cursor alternatives and asynchronous chapter drafts as distinct authoring options. | Flash won four of six initial prose comparisons. Local thinking off produced the cleanest mid-sentence insertion. High delivered the strongest hall chapter but took minutes on a shared 4090. |
| Local images and video | Keep the text model up for text. Select Local, Codex or Off in Factory Studio for media. | The local CUI path parks Qwen before rendering, then restores it; Codex images can run three at a time while Qwen stays resident. At the end of this study the Qwen gateway was up and CUI roleplay and voice were off. |

The **original Qwen**, the **Heretic fine-tune**, and **NoKeep Unbound** are three checkpoints. Most Basalt measurements used the same Heretic SMX4_L target as their llama.cpp counterparts. The installed Unbound run used a different quant and memory placement. The timing difference between these deployed configurations includes those differences.

## Engine speeds, prompt reading and user wait

An output token/s figure needs a denominator. *Effective output* below counts tokens divided by elapsed request time. *Decode* starts at first visible output. *Fresh prefill* uses the server’s input-processing timer. *First text* is wall time from submission until the client received visible content. A 60K lookup asks for a short, exactly checkable identifier.

| One client and configuration | Fresh 60K prefill, tok/s | Effective output, tok/s | Decode, tok/s | Median short first text | Correct 60K lookup |
|---|---:|---:|---:|---:|---:|
| Heretic llama.cpp, no draft, default microbatch 128 | 3,873 | 128.3 | 137.8 | 0.111 s | 15.58 s |
| Heretic llama.cpp, original MTP head, default microbatch | 3,324 | 151.6 | 166.3 | 0.117 s | 18.12 s |
| Heretic llama.cpp, updated MTP head, default microbatch | 3,179 | 189.6 | 213.3 | 0.117 s | 18.93 s |
| Heretic llama.cpp, no draft, microbatch 1,024 | 6,539–7,683 | 125.6 | 136.1 | 0.112 s | 7.92–9.28 s |
| Heretic llama.cpp, updated MTP head, microbatch 1,024 | 5,484 | 178.4 | 203.9 | 0.121 s | 11.01 s |
| Heretic Basalt-Ada DFlash2, chunk 2,048 | 5,345–5,364 | 244.8 | 275.0 | 0.092 s | 11.31–11.35 s |
| Heretic Basalt-Ada DFlash2, chunk 8,192 | 7,406 | 246.8 | 277.6 | 0.090 s | 8.22 s |
| Heretic Basalt-Ada DFlash2, chunk 16,384 | 7,810 | 243.7 | 274.1 | 0.093 s | 7.80 s |

The published standalone Unsloth MTP upgrade improved short output in llama.cpp on the same target from 152 to 190 effective tokens/s at the default microbatch. Basalt’s original and updated MTP heads measured 186 and 209 on that short suite with serial prefill fallback. The DFlash2 results above use a different drafting method. With a branch of an existing 60K conversation, llama.cpp reached first text in 0.17 s in the cache trial; the default Basalt test took 4.06 s to replay the fork. Tuning Basalt checkpoints and prefill chunks brought that branch to about 0.54 s. Appending directly to the cached conversation could be fast on either engine. [Per-profile engine measurements](engine-rates.json)

### Simultaneous authors on Unbound Q4_K_M

Eight independent synthetic books went through Tilde’s offline planner, forward writer and author-directed continuation. On the standard four-slot server, median time from the initial click to the first manuscript word was 4.2 s for one active author, 11.7 s for four, and 25.4 s for eight. Giving eight authors a dedicated 32K slot each cut the slowest first-prose wait from 35.6 to 26.6 s. For short writing jobs, eight 8K slots brought that wait down to 18.8 s and finished all eight workflows in 32.7 s. In a separate four-client test on that eight-slot worker, assigning slots 0–3 delivered 169.5 output tok/s, versus 72.8 on slots 0, 2, 4 and 6. [Author benchmarks, first-token timings and complete synthetic manuscripts](unbound-author-load.md)

### Throughput with other people using the card

| Heretic run | Short aggregate output tok/s | Short first visible text | Four or two independent 60K first-text times |
|---|---:|---:|---|
| Two clients, two llama.cpp no-draft slots, microbatch 1,024 | 196.1 | 0.19–0.35 s | 9.4, 17.8 s |
| Two clients, two llama.cpp updated-MTP slots, two CPU expert layers | 199.5 | 0.16–0.41 s | 16.0, 29.8 s |
| Two clients, two Basalt slots, chunk 2,048 | 179.8 | 0.29–0.60 s | 11.4, 22.6 s |
| Two clients sharing one Basalt DFlash2 slot, chunk 16,384 | 249.4 | 0.08–1.19 s | 8.6, 17.1 s |
| Four clients, four llama.cpp no-draft slots, microbatch 1,024 | 299–323 | 0.11–0.41 s | 10.0, 19.3, 27.9, 35.6 s |
| Four clients, four patched Basalt slots, chunk 2,048 | 304–308 | 0.21–0.67 s | 10.6, 20.8, 31.1, 41.8 s |
| Four clients sharing one Basalt DFlash2 slot | 320–329 | First user ~0.08 s, last 2.52–2.62 s | 11.2, 22.4, 33.5, 44.7 s |

Basalt **can batch multiple users** on Ada after repair. Its fastest single-slot DFlash2 mode queues simultaneous requests. Aggregate output alone hides the fourth person waiting for a first word. Both engines also stagger first tokens on four large independent prompts. In the tuned four-slot run, llama.cpp processed 6,732 effective batch input tok/s against Basalt’s 5,735, counting wall time through the last correct answer. [Client timings](concurrency.csv) · [Per-profile engine measurements](engine-rates.json)

For **eight and sixteen clients**, the tested Heretic llama.cpp configuration reduced each slot to 4,096 tokens. With a ~128-token prompt and 1,024 generated tokens per user, aggregate output was **399 / 532 tok/s** at 8 / 16 clients. Median first text was **0.96 / 1.83 s**. With ~2K input and the same 1,024-token generation, aggregate output was **335 / 427**, while the last first token moved to **4.21 / 8.61 s**. With ~512-token exact lookups, all 8 and all 16 answers matched; short answers produced only 43 / 42 aggregate output tok/s because little decoding followed prefill. One timed batch per high-concurrency cell supports batch sizing, not a service-level percentile forecast. [Short-context matrix](short-context.csv)

### Other engines, higher quants and storage

- Original Qwen UD-IQ4_XS on llama.cpp at 128K measured **149.2 decode tok/s** and **12.87 s** to first text for 67.7K fresh input. Original Qwen on Strata Ultra measured **98.4 decode tok/s** and **82.85 s** for that input, although a cached follow-up began in 0.097 s. These are December 4 single-slot, 96-token tests. The independent SC117 Strata pack measured 102.0 decode tok/s. Strata’s tested CUDA endpoint rejected the image probe. [Original GGUF and Strata timings](deployment-results.json)
- Basalt’s initial runs emitted punctuation on long prompts. The locally tested SM89 patch added the needed segmented-attention path, made speculative commit synchronous, and used FP16/cuBLAS for the affected expert prefill. The repaired four-slot path returned **4/4** correct independent 60K lookups. Four Basalt slots used INT8 KV and disabled speculative decoding. The single DFlash2 slot used K8V4 KV, a speculative window of eight and 65,536 tokens of context. To reproduce the SM89 fixes, run <code>gzip -dc /path/to/basalt-sm89-tested.patch.gz | git apply -</code> in a checkout at the linked Ada revision. [Tested patch with license notices](basalt-sm89-tested.patch.gz) · [Pinned Ada fork](https://github.com/KurrynDev13/Basalt-Ada/tree/620095845f868e4cb618fd3e092905a35fe31ecb)
- Heretic **Q8_0** on the internal SATA SSD delivered **50.0 effective output tok/s** versus **69.8** for SMX4_L at the same 18 CPU expert layers. The same Python prompt that managed 4.65 tok/s in the earlier USB/mmap trial reached 46.2 tok/s. Fresh 60K lookup succeeded on both internal configurations, at 477 versus 850 input tok/s. Q8 passed 54/60 coding assertions versus 58/60 for matched SMX4_L. Both scored 7/8 on reasoning. In a masked reading, Q8 led on editing and SMX4_L led on continuations. The Q8 target was removed after testing. [Internal-drive Q8 comparison and quality results](q8-internal.md)
- A dedicated **vLLM W4A16** safetensors checkpoint and environment were staged separately. The trial stopped during staging and there is no validated local TTFT, throughput or quality result. Publisher weight estimates and results from larger accelerators cannot decide this comparison. [Pinned vLLM candidate](https://huggingface.co/darrellbest/Qwen4-35B-A3B-Heretic-W4A16/tree/9a8657dde7d4fbb6e474c17aa29d7815af4d0f17)
- The installed Unbound GGUF is **37.30 GB**, with a separate Q8_0 vision projector. Seven MoE layers use CPU, the Q4_0 KV cache serves four slots, a 13.1 GiB lookup table uses shared RAM, and the projector stays on CPU. Batch is 2,048 and microbatch 512, with drafting off. A cold start from the internal model drive took **119.56 s** including preparation. Keeping the worker warm avoids charging that cost to each request. [Deployment measurements](deployment-results.json)

### Where the model files live

Unbound loads from the internal SATA SSD. The Heretic GGUF, vision projector, updated MTP head and DFlash2 drafter remain on the internal NVMe. The removable Samsung T7 negotiated a 480 Mbit/s USB connection on this machine. The Q8 target was moved to internal storage for the follow-up and retired after the trials. The benchmark records were retained. The serving gateway reads its models from internal storage.

The 40.93 GiB Basalt pack is a build product. The measured base conversion took 168.1 seconds, followed by the DFlash attachment. We removed the converted pack, its USB copy and the superseded MTP head. A subsequent converter dry run matched the original 14-section base layout of 43,393,978,868 bytes. The original DFlash build produced 15 sections and 43,943,441,841 bytes. We retained the input fingerprints and per-section checksums locally.

To recreate the tested pack on an internal drive, run these commands in the pinned Ada checkout with the paths set to your local inputs. The second command needs the drafter directory containing its configuration and safetensors weights.

```bash
python tools/convert/convert.py --gguf "$HERETIC_GGUF" --mmproj "$HERETIC_PROJECTOR" \
    --compat-bf16 --workers 2 --name Qwen4-35B-A3B-Heretic --out "$BASALT_PACK"
python tools/convert/convert.py --dflash2 "$DFLASH_DIR" --into "$BASALT_PACK" \
    --undo-dir "$BASALT_UNDO_DIR"
```

## What the installed Unbound model does

With one active client on the four-slot worker, Unbound read a fresh 8.2K prompt at **3,594 tok/s** and a 60K prompt at **3,335 tok/s**. First visible text was 2.29 s and 18.01 s respectively, with both answers exactly right. A separate 60K request still allowed a short arithmetic answer to start 1.46 s after it arrived. In the fixed-work writing test, eight 256-token jobs took 22.7–22.8 s with one active user and 12.0–12.2 s with four. The measured cap is appropriate for throughput; editorial grading used completed texts. Two-user scheduling was particularly sensitive to placement. [Unbound serving measurements](deployment-results.json)

On the same six coding problems, two seeds and 60 hidden assertions, Unbound passed **54/60** and fully solved **8/12** submissions. Heretic llama.cpp without a drafter scored **57/60, 10/12** on the two-user profile and **59/60, 11/12** on the separate accuracy profile. Heretic single-slot Basalt DFlash2 scored **47/60, 7/12**. Unbound and those three baseline configurations each scored **8/8** on short reasoning. This is evidence for selecting a *deployed configuration*; weights, quantization, runtime and placement vary. Unbound separately passed **5/5 tool-selection checks**, a one-image vision check, and three complete Bantam coding projects at **10/10 external checks each**. [Workload measurements](quality-and-systems.json)

### Original, Heretic and Unbound on identical writing prompts

Across 18 assignments, Unbound earned six outright firsts, Heretic five and original Qwen five. Two line edits tied, both involving Unbound. Unbound led on the six continuations (three firsts), while Heretic led on the six directed rewrites (three firsts). In one Unbound continuation the smell of river water on a dry cuff and a note beneath the thread clippers told the story without making the customer speak. In an original-Qwen continuation the ticket stayed inside the loaf until the gull could take it. Original Qwen supplied the exact required last sentence in all six continuations, Heretic in four and Unbound in five. Each satisfied the whole set of three mechanical continuation rules on 3/6. All 54 responses finished. A single reader ranked the answers with independently shuffled labels. These were small matched samples from three deployed quants. [All prompts, responses and editorial notes](writing-comparison.md)

### Writing, editing and roleplay

Unbound occasionally produced the best line in the comparison. Against eight frozen Codex samples, I preferred its high-effort answer once, preferred Codex six times and tied one. All eight high answers completed; all 48 off/low repeats also delivered finished prose after allowing 8,192 tokens. Across 22 additional editing and fiction assignments, the three exact-copy tasks at two seeds were **6/6 byte-exact**. Both 213-word accounts compressed to 109 words and preserved the author’s mitten joke, which my own edit cut. A specific editorial note beat the original in three of four long-fiction comparisons; “make it better” never produced my top version. One high-thinking comic scene took three attempts and 2,094 seconds before it finished. [Workload measurements](quality-and-systems.json)

In three 12-turn RP sessions Unbound hit **9/9 delayed lexical cues**, yet the observatory character correctly named the brass key and then made it disappear before she could enter the roof. A word or name in the output does not show that the scene state is correct. In the library, turning thinking off and specifying a 45–100-word turn reduced the median from 360 to 106.5 words. The French scene contained an English word; the separate language-script test found zero unexpected Han characters in 60 non-Chinese replies, and all four Chinese controls contained them. NoKeep reports 5.66 on the EQ-Bench slop metric and Tier A on RP-Bench. Our local exercises measure different things; we did not reproduce those leaderboard scores. [Workload measurements](quality-and-systems.json) · [Publisher’s model card](https://huggingface.co/nokeepai/Qwen4-35B-A3B-Unbound-GGUF)

## What the systems actually do

**Bantam Factory** sends scoped tasks and public contracts to Qwen workers, records their handoffs and runs verifiers before release. Native tool history and recoverable source or test evidence matter. A confident summary is a poor substitute for checking actual rows or generated code. On three paired small builds the Qwen harness and direct Codex both reached **10/10 on each**. On the sampled Harness Hub tasks the initial five local Heretic trials yielded **3/5** for Bantam; the local retest was paused. Published stock FP8 runs used different weights, hardware and trial counts. A general 5/5 outcome was not established. [Workload measurements](quality-and-systems.json) · [Harness Hub comparison](harness-comparison.csv) · [Factory workflow](../../docs/FACTORY-GETTING-STARTED.md)

**Games tested software correctness separately from craft.** On *Dating Hell*, direct Codex got 36/36 functional checks. Solo Qwen went from 32 to 36 after repairs; a fresh Qwen coordinator with three workers scored 36/36 in 115.6 seconds, while an alternate opening was held. That round’s follow-up playtest gave Codex 20/20, solo Qwen 16/20 and the fresh coordinator 15/20. After the workshop revisions, an independent, label-masked sign-off scored both the Qwen swarm and direct Codex 20/20. In *Carbon Copy* a Qwen fix raised the independent functional grade from 18/20 to 20/20. Browser testing later found a stale title and selection the grader had missed. For *Asterfall*, Qwen supplied the project code using provided image assets. The final receipt matched 13 source files, recorded 11 repair calls, 213 browser assertions, six personal routes and seven endings. [Workload measurements](quality-and-systems.json)

**Factory Studio** lets the Qwen coordinator allocate files to workers, view browser pixels, click and type in the candidate, and probe application state through MCP-style tools. Image worker settings can use three concurrent Codex image jobs, the user’s registered ComfyUI API workflow, the local CUI renderer, or Off. A custom ComfyUI install supplies its own working graph and identifies its prompt and output bindings. With CUI local rendering, a shared GPU handoff covers a batch of images or H3 video, then Qwen restores as assets are copied. The measured local image-edit handoff parked text in 0.43 s and took 8.20 s to wake it; a mixed media job measured 0.42 s and 11.48 s. Those observations used the then-active model setup. FreeHand and Bantam Studio each scored **8/10** on the same persistence task. Bantam reached 10/10 after independent failure feedback; the repeat used a changed information condition. [Studio setup and workflow](../../docs/FACTORY-STUDIO.md) · [Workload measurements](quality-and-systems.json)

**Tilde** supplies author decisions, canon, prior pages, the live cursor and chapter constraints to separate planning and prose intents. The offline comparison used the same authoring context assembly with synthetic book packets and direct model requests. Both models selected the right action on six frozen planning cases, yet both invented plot details in their proposed outlines. Both wrote and ended a two-chapter romance in four passages. Both proposed an extra chapter in a family-fiction case where the planner’s own stopping rule demands a romance declaration and happy ending. [Workload measurements](quality-and-systems.json)

Flash won four of six initial author-facing prose pairs. Unbound off won the mid-sentence insertion and the author’s next turn. High beat Unbound off in three of four follow-ups. Only high kept both hall bookings and the protagonist’s paid-shift sacrifice in the same full chapter. On the idle card the identical guided scene started/finished in **0.86/7.78 s** with thinking off and **27.35/34.63 s** with high. Under four-way high load the full chapter took **169/202 s**. Across the 12 main Flash requests, the estimated cost was **$0.00554** from measured cache and output usage at the published off-peak rate. The case for offloading depends on editorial time, GPU availability and production workload mix. [Workload measurements](quality-and-systems.json) · [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing/)

### One author or four

One high-thinking Unbound writer produced my preferred version of each of two full chapters. In the darkroom, its first print developed before the characters could see the problem and destroy it. Four concurrent co-authors instead tore undeveloped paper. In the hall, four writers supplied the line “The work doesn’t shrink. The pay does.” but assigned the same move two incompatible times even after two revisions. The co-written chapters took 167–185 seconds and 19 calls each. A planner, one writer and two readers took 129–139 seconds and 10 calls per chapter. That specialist team produced my favorite 201-word telephone insertion in four calls and 13.2 seconds. It was the only one of seven team runs to meet the length gate and earn unanimous approval. Both solo thinking-off self-reviews accepted drafts that still had continuity errors. All room roles used thinking off. The chapter comparison has two cases with different GPU load on the solo controls. [Complete chapter manuscripts and trial design](writing-rooms.md) · [Run data](writing-room-results.json)

## How to use the evidence

The tables and downloadable data below preserve the observed rates and results. The writing comparisons include the finished manuscripts and the reader’s judgments. Hardware, checkpoint, quant, prompt length, output allowance, sampling policy, client count and batch order can all affect a result. The tests distinguish a normal stop from a length cap, an objective assertion from an editorial choice, and a release gate from an independent reader’s verdict. High-concurrency rows are small bursts, and the writing studies use small sets of synthetic stories. Use the specific workload closest to the intended job when choosing a profile.

## Download the measurements

[Single-user results](single-user.csv) · [One- and two-user results](concurrency.csv) · [Per-user first text, decode and prefill traces](engine-rates.json) · [Short contexts through sixteen clients](short-context.csv) · [Installed Unbound and Strata profiles](deployment-results.json) · [Task scores](quality-and-systems.json)
