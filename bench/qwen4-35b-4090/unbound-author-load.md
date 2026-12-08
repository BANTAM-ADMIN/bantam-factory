# How many simultaneous writers can a 4090 serve?

Qwen4-35B-A3B-Unbound Q4_K_M on one RTX 4090. The books, characters and manuscripts in this December 7, 2026 workstation test are synthetic. Each writer worked on a separate book through an offline copy of Tilde’s prompt renderer and a local streaming gateway.

For a single interactive author, the tuned 1 × 65,536 worker completed the median three-turn session in **7.6 s**. Four authors on the standard 4 × 65,536 configuration saw first prose in **11.7 s** at the median. For eight active writers whose prompt and output budget fit in 8,192 tokens, 8 × 8,192 finished all eight books in **32.7 s**, compared with **49.0 s** on 8 × 32,768 and **51.4 s** sharing 4 × 65,536. The short-context worker generated 4,986 tokens across the eight books, versus 5,685 and 5,500 respectively. The equal-length tests below independently measure its speed advantage.

Keep four long-context slots as the mixed-use default on this workstation. An eight-slot short-writing worker is a better fit for scheduled authoring batches. Pack four dedicated concurrent streams into slots 0–3 when controlling assignment on the eight-slot build. Switching profiles took roughly a minute, so the batch gains matter most when a profile serves repeated requests.

## What an author waited for

Each row takes the same eight books through a plan, a draft at the cursor and an author-directed continuation. With one user, all eight workflows run sequentially. Four users run in two groups. With eight users, everyone submits together. After the initial submission, each author proceeds at their own pace with zero simulated reading time. “First prose” includes the entire planner call, the handoff and the wait for the first streamed word of the draft. “Finished” includes all three turns.

| Active writers / server slots | Seconds for eight books | Workflows/min | First prose p50 / slowest, s | Finished p50 / slowest, s | Combined out tok/s | Output tokens |
|---|---|---|---|---|---|---|
| 1 / 1 | 60.4 | 7.94 | 3.55 / 4.24 | 7.61 / 8.45 | 89.5 | 5410 |
| 1 / 4 | 74.1 | 6.48 | 4.22 / 4.75 | 9.62 / 10.57 | 75.1 | 5568 |
| 4 / 4 | 55.3 | 8.68 | 11.71 / 14.50 | 26.36 / 27.95 | 102.3 | 5658 |
| 8 / 4 | 51.4 | 9.33 | 25.44 / 35.57 | 44.76 / 51.44 | 106.9 | 5500 |
| 1 / 8 | 68.9 | 6.97 | 3.54 / 3.89 | 8.70 / 9.61 | 81.7 | 5626 |
| 4 / 8 | 86.4 | 5.55 | 16.37 / 19.32 | 41.78 / 44.32 | 67.6 | 5840 |
| 8 / 8 | 49.0 | 9.80 | 21.59 / 26.62 | 45.33 / 48.95 | 116.1 | 5685 |
| 8 / 8 (8K) | 32.7 | 14.67 | 14.85 / 18.82 | 31.66 / 32.70 | 152.4 | 4986 |

First visible text on a planner turn is structured planner output. Authors see their first manuscript words on the draft. The table below measures each turn from its own submission. The final column gives the worker’s mean decode rate per request, weighted by decode time across all three stages.

| Writers / slots | Plan TTFT p50 / p95, s | Draft TTFT p50 / p95, s | Follow-up TTFT p50 / p95, s | Plan done p50, s | Draft done p50, s | Follow-up done p50, s | Worker decode tok/s |
|---|---|---|---|---|---|---|---|
| 1 / 1 | 0.64 / 0.67 | 0.67 / 0.72 | 0.54 / 0.57 | 2.87 | 3.04 | 1.56 | 119.4 |
| 1 / 4 | 0.41 / 0.73 | 0.67 / 0.88 | 0.76 / 0.80 | 3.39 | 3.97 | 2.14 | 95.2 |
| 4 / 4 | 3.25 / 3.68 | 1.11 / 1.33 | 0.86 / 0.94 | 10.41 | 9.29 | 5.17 | 34.4 |
| 8 / 4 | 6.53 / 11.54 | 10.12 / 12.57 | 8.30 / 10.79 | 13.04 | 19.25 | 13.24 | 33.1 |
| 1 / 8 | 0.40 / 0.41 | 0.66 / 0.85 | 0.76 / 0.77 | 2.88 | 3.87 | 1.93 | 101.7 |
| 4 / 8 | 2.31 / 3.71 | 0.81 / 0.87 | 0.91 / 0.92 | 15.58 | 18.40 | 7.69 | 19.1 |
| 8 / 8 | 6.61 / 7.70 | 1.17 / 1.51 | 0.92 / 1.32 | 20.22 | 15.80 | 8.62 | 19.4 |
| 8 / 8 (8K) | 4.68 / 5.48 | 0.86 / 0.90 | 0.68 / 0.96 | 13.97 | 10.88 | 6.30 | 24.7 |

Eight authors clicked at once. For each individual the three times below are first planner token, first manuscript text, and end of follow-up, all in seconds after their click.

| Book | 4 × 65K | 8 × 32K | 8 × 8K |
|---|---|---|---|
| The Last Reel | 10.7 / 27.7 / 50.2 | 3.4 / 15.3 / 41.5 | 4.5 / 17.2 / 32.6 |
| A Borrowed Tide | 9.3 / 26.5 / 44.8 | 7.6 / 20.4 / 41.6 | 4.9 / 10.9 / 26.8 |
| Margins in Blue | 3.4 / 24.4 / 44.8 | 6.3 / 17.1 / 47.0 | 5.2 / 15.3 / 31.0 |
| First Frost | 3.8 / 19.4 / 41.5 | 7.4 / 26.6 / 49.0 | 2.4 / 18.8 / 31.7 |
| The Unrung Hour | 12.0 / 35.6 / 51.4 | 6.9 / 22.8 / 41.2 | 3.7 / 14.4 / 30.7 |
| After the Kiln | 9.8 / 28.4 / 49.9 | 4.3 / 25.1 / 47.9 | 3.1 / 13.4 / 31.6 |
| The Night Frequency | 3.7 / 17.8 / 43.8 | 5.3 / 23.6 / 43.6 | 5.5 / 12.2 / 32.7 |
| Fitting Room Two | 3.0 / 15.6 / 39.7 | 7.7 / 18.4 / 47.7 | 5.4 / 16.3 / 32.7 |

## What the books actually did

The plan was asked to choose the next action. Its aim fed the draft, which had to give a named character a specific object and keep the dispute open. We appended the returned draft to the manuscript. The follow-up asked for a specific label, a named character to file the slip, and an ending on that action.

| Writers / slots | Completed | Continue plans | Draft object named | Label verbatim | Destination named | Draft 150–220 words | Follow-up 80–130 words | Other book marker |
|---|---|---|---|---|---|---|---|---|
| 1 / 1 | 8/8 | 8 | 8 | 8 | 7 | 4 | 7 | 0 |
| 1 / 4 | 8/8 | 8 | 7 | 8 | 8 | 2 | 6 | 0 |
| 4 / 4 | 8/8 | 8 | 8 | 8 | 8 | 5 | 2 | 0 |
| 8 / 4 | 8/8 | 8 | 8 | 8 | 7 | 5 | 6 | 0 |
| 1 / 8 | 8/8 | 8 | 8 | 8 | 7 | 1 | 5 | 0 |
| 4 / 8 | 8/8 | 8 | 8 | 8 | 7 | 0 | 5 | 0 |
| 8 / 8 | 8/8 | 8 | 8 | 7 | 7 | 3 | 4 | 0 |
| 8 / 8 (8K) | 8/8 | 8 | 8 | 8 | 8 | 6 | 6 | 0 |

The checks use whitespace-delimited word counts, case-sensitive label matching, and case/punctuation-normalized whole-phrase matching for objects, destinations and other books’ distinctive markers. A mention alone cannot establish who moved an object. The first draft and follow-up had separate word budgets.

I read the 24 complete follow-ups from the three eight-writer bursts. I credited the filing action when the intended character unambiguously put the slip in the intended place. Closing the container or describing the slip where it came to rest counted as part of the action. A subsequent exchange, reflection or separate action missed the requested ending.

| Eight writers | Right character and destination | Ends on the requested placement |
|---|---:|---:|
| Sharing four 65K slots | 6/8 | 3/8 |
| Eight 32K slots | 8/8 | 2/8 |
| Eight 8K slots | 8/8 | 2/8 |

The strongest short-context example was the bookbinder. Teo laid the marked slip between the felt pads and the scene stopped as the press caught. The harbor follow-up had Sol use the right cashbox but called the correction unsigned immediately after the narrator signed the slip. In the four-slot bookbinder, Teo used a *casting press* instead of the specified *blotting press*. The queued clock draft turned the assigned first-person narrator, Orla, into a separate character. In the eight-slot clock scene, a literal phrase check missed a correct action because Bram used a pigeonhole in a walnut case. These are editorial judgments from one wave of eight distinct books per layout. They support author review of continuity and stopping points. A quality ranking between layouts would require repeated samples.

Across all 64 workflows, 63 continuations reproduced the label with the requested capitalization. Only 26 drafts met the 150–220 word range and 41 follow-ups met the 80–130 word range. None contained another book’s distinctive label or object phrase. That check detects obvious book mix-ups only.

## Short prompts and sustained output

Three synchronized bursts per configuration. Each client submitted roughly 145 input tokens and generated exactly 512 output tokens. “Combined” divides all completion tokens by the sum of elapsed batch times. “Per user” divides each client’s output by its own full latency, including any wait for a slot. Worker decode rate uses the backend generation timer.

| Users / slots | Combined out tok/s | Per user p50, tok/s | Worker decode tok/s | TTFT p50 / p95 / max, s | Finished p50 / max, s | Worker ms/output tok |
|---|---|---|---|---|---|---|
| 1 / 1 | 116.9 | 116.8 | 121.5 | 0.17 / 0.17 / 0.17 | 4.38 / 4.39 | 8.2 |
| 1 / 4 | 93.5 | 92.9 | 97.6 | 0.22 / 0.22 / 0.22 | 5.51 / 5.57 | 10.2 |
| 4 / 4 | 163.0 | 40.9 | 43.0 | 0.68 / 0.72 / 0.72 | 12.51 / 12.68 | 23.2 |
| 8 / 4 | 170.9 | 31.6 | 44.9 | 6.63 / 12.82 / 12.82 | 17.95 / 24.25 | 22.3 |
| 1 / 8 | 99.2 | 99.3 | 103.6 | 0.22 / 0.22 / 0.22 | 5.15 / 5.19 | 9.6 |
| 4 / 8 | 148.3 | 43.8 | 39.0 | 0.65 / 0.78 / 0.78 | 11.70 / 18.20 | 25.7 |
| 8 / 8 | 226.1 | 28.3 | 30.2 | 1.19 / 1.19 / 1.19 | 18.06 / 18.36 | 33.1 |
| 8 / 8 (8K) | 309.4 | 38.8 | 41.9 | 1.02 / 1.17 / 1.18 | 13.21 / 13.37 | 23.8 |

A second workload sent one 512-token generation alongside short exact lookups. The two mixed bursts rotated which client received the long answer. The one-user mixed run contains only the long job. The balanced case sent about 2,065 input tokens per request and generated 128 output tokens. The tiny lookup returned the requested identifier in approximately ten tokens.

| Users / slots | Tiny TTFT p50 / max, s | Tiny slowest finish, s | Mixed TTFT p50 / max, s | Mixed slowest finish, s | Balanced combined out tok/s | Balanced TTFT p50 / max, s |
|---|---|---|---|---|---|---|
| 1 / 1 | 0.16 / 0.19 | 0.28 | 0.22 / 0.24 | 4.43 | 80.6 | 0.51 / 0.53 |
| 1 / 4 | 0.21 / 0.25 | 0.35 | 0.29 / 0.31 | 5.61 | 65.0 | 0.69 / 0.70 |
| 4 / 4 | 0.69 / 0.79 | 0.97 | 1.01 / 1.10 | 6.48 | 88.9 | 2.65 / 3.02 |
| 8 / 4 | 0.95 / 1.77 | 1.96 | 1.46 / 2.52 | 7.55 | 88.8 | 4.98 / 8.74 |
| 1 / 8 | 0.21 / 0.21 | 0.32 | 0.27 / 0.28 | 5.25 | 65.2 | 0.71 / 0.72 |
| 4 / 8 | 0.63 / 0.75 | 0.92 | 1.04 / 1.15 | 6.47 | 91.2 | 2.80 / 3.06 |
| 8 / 8 | 1.18 / 1.43 | 1.68 | 1.98 / 2.16 | 7.43 | 100.9 | 4.93 / 6.04 |
| 8 / 8 (8K) | 1.03 / 1.15 | 1.37 | 1.51 / 1.77 | 6.22 | 136.0 | 3.68 / 4.58 |

With four clients on the eight-slot server, explicitly assigning slots 0, 1, 2, 3 delivered 169.5 combined output tok/s. Assigning 0, 2, 4, 6 delivered 72.8. Both cases ran two equal 256-token bursts in opposite test orders. The normal author results above use automatic slot selection.

## Fresh prefill at manuscript lengths

Each client submitted a catalog with its own answer key and asked for that identifier alone. A varying prefix prevented reuse of the catalog body. “Combined fresh” divides newly evaluated input tokens by total elapsed batch time, including the short answer. The worker column divides fresh input tokens by the sum of backend prompt-evaluation times. Those request timers can overlap and can include contention. Each user’s TTFT measures the wait at the HTTP client. The 8K runs have two bursts per row. The 16K, 30K and 60K runs have one each.

### 8K input

| Users / slots | Input tokens p50 | Combined fresh tok/s | Worker fresh tok/s | First text p50 / slowest, s | Slowest finish, s | Exact |
|---|---|---|---|---|---|---|
| 1 / 1 | 8,215 | 4,610 | 4,843 | 1.70 / 1.71 | 1.79 | 2/2 |
| 1 / 4 | 8,216 | 3,386 | 3,541 | 2.32 / 2.32 | 2.43 | 2/2 |
| 4 / 4 | 8,211 | 3,354 | 1,916 | 7.27 / 9.71 | 9.85 | 8/8 |
| 8 / 4 | 8,212 | 3,367 | 1,796 | 14.01 / 19.39 | 19.53 | 16/16 |
| 1 / 8 | 8,216 | 3,428 | 3,583 | 2.30 / 2.30 | 2.40 | 2/2 |
| 4 / 8 | 8,210 | 3,390 | 2,179 | 7.01 / 9.53 | 9.68 | 8/8 |
| 8 / 8 | 8,210 | 3,381 | 1,917 | 11.86 / 19.32 | 19.48 | 16/16 |

### 16K input

| Users / slots | Input tokens p50 | Combined fresh tok/s | Worker fresh tok/s | First text p50 / slowest, s | Slowest finish, s | Exact |
|---|---|---|---|---|---|---|
| 1 / 1 | 16,395 | 4,831 | 4,988 | 3.29 / 3.29 | 3.39 | 1/1 |
| 1 / 4 | 16,395 | 3,548 | 3,649 | 4.50 / 4.50 | 4.61 | 1/1 |
| 4 / 4 | 16,396 | 3,555 | 2,044 | 12.73 / 18.29 | 18.42 | 4/4 |
| 8 / 4 | 16,396 | 3,521 | 1,947 | 24.63 / 37.11 | 37.22 | 8/8 |
| 1 / 8 | 16,396 | 3,644 | 3,737 | 4.39 / 4.39 | 4.49 | 1/1 |
| 4 / 8 | 16,395 | 3,548 | 2,742 | 12.53 / 18.36 | 18.47 | 4/4 |
| 8 / 8 | 16,394 | 3,528 | 2,241 | 21.77 / 37.04 | 37.14 | 8/8 |

### 30K input

| Users / slots | Input tokens p50 | Combined fresh tok/s | Worker fresh tok/s | First text p50 / slowest, s | Slowest finish, s | Exact |
|---|---|---|---|---|---|---|
| 1 / 1 | 30,017 | 4,574 | 4,651 | 6.47 / 6.47 | 6.56 | 1/1 |
| 1 / 4 | 30,017 | 3,259 | 3,308 | 9.09 / 9.09 | 9.20 | 1/1 |
| 4 / 4 | 30,042 | 3,227 | 2,773 | 24.60 / 37.11 | 37.23 | 4/4 |
| 8 / 4 | 30,044 | 3,221 | 1,798 | 51.96 / 74.48 | 74.59 | 8/8 |
| 1 / 8 | 30,014 | 3,348 | 3,396 | 8.85 / 8.85 | 8.96 | 1/1 |
| 4 / 8 | 30,043 | 3,305 | 2,843 | 23.97 / 36.24 | 36.35 | 4/4 |
| 8 / 8 | 30,044 | 3,289 | 1,818 | 43.05 / 72.97 | 73.06 | 8/8 |

### 60K input

| Users / slots | Input tokens p50 | Combined fresh tok/s | Worker fresh tok/s | First text p50 / slowest, s | Slowest finish, s | Exact |
|---|---|---|---|---|---|---|
| 1 / 1 | 59,980 | 4,543 | 4,583 | 13.11 / 13.11 | 13.20 | 1/1 |
| 1 / 4 | 59,979 | 3,229 | 3,253 | 18.46 / 18.46 | 18.57 | 1/1 |
| 4 / 4 | 59,998 | 3,264 | 2,446 | 47.71 / 73.40 | 73.51 | 4/4 |
| 8 / 4 | 59,998 | 3,321 | 2,094 | 83.62 / 144.41 | 144.51 | 8/8 |

## Model, hardware and measurement

The worker used llama.cpp build `34bb65674` with continuous batching, Q4_0 key/value caches, flash attention, 2,048 batch size, 512 microbatch, independent slot contexts, the vision projector on CPU and speculative decoding off. The Engram table used the existing shared-memory lookup file. The workstation had a 24 GiB RTX 4090 capped at 350 W, Ryzen 9 5900X and 62.7 GiB host RAM. The table below covers only the book sessions. Utilization, power, temperature and GPU memory are whole-card samples. Peak busy slots comes from the server. The 4 × 65,536 and 8 × 32,768 layouts both allocate 262,144 total context tokens. The 8 × 8,192 and single-slot layouts each allocate 65,536.

| Writers / slots | Context per slot | CPU expert layers | Peak busy slots | Median GPU % | Median / max W | Peak VRAM GiB | Min host available GiB | Peak °C |
|---|---|---|---|---|---|---|---|---|
| 1 / 1 | 65,536 | 3 | 1 | 81 | 250 / 258 | 22.11 | 8.9 | 63 |
| 1 / 4 | 65,536 | 7 | 1 | 70 | 225 / 235 | 22.38 | 6.4 | 65 |
| 4 / 4 | 65,536 | 7 | 4 | 54 | 211 / 229 | 22.33 | 5.9 | 64 |
| 8 / 4 | 65,536 | 7 | 4 | 55 | 209 / 225 | 22.22 | 6.0 | 64 |
| 1 / 8 | 32,768 | 7 | 1 | 68 | 228 / 236 | 22.34 | 5.4 | 65 |
| 4 / 8 | 32,768 | 7 | 4 | 64 | 206 / 223 | 22.48 | 5.5 | 64 |
| 8 / 8 | 32,768 | 7 | 8 | 51 | 202 / 215 | 22.48 | 5.7 | 62 |
| 8 / 8 (8K) | 8,192 | 3 | 8 | 57 | 229 / 245 | 22.53 | 7.6 | 63 |

To reproduce a profile, keep the tested model, gateway and common worker flags above. Set the following llama-server arguments. The context size argument is the total across all slots.

| Layout | Arguments |
|---|---|
| Solo 65K | `--parallel 1 --ctx-size 65536 --n-cpu-moe 3 --no-kv-unified` |
| Mixed use 4 × 65K | `--parallel 4 --ctx-size 262144 --n-cpu-moe 7 --no-kv-unified` |
| Eight authors, 32K | `--parallel 8 --ctx-size 262144 --n-cpu-moe 7 --no-kv-unified` |
| Eight authors, 8K | `--parallel 8 --ctx-size 65536 --n-cpu-moe 3 --no-kv-unified` |

All calls streamed through the same local gateway with reasoning disabled. Plan temperature was 0.7 and prose temperature was 0.85. Each stage had a fixed seed per book. Slot allocation and prefix caching were automatic. The layouts ran in sequence on a shared desktop, so cache history and normal desktop activity can differ. The fixed-length output runs control for differences in how much prose each configuration wrote.

| Writers / slots | Plan input p50 | Draft input p50 | Follow-up input p50 | Fresh plan p50 | Fresh draft p50 | Fresh follow-up p50 | All input cached, % |
|---|---|---|---|---|---|---|---|
| 1 / 1 | 1,960 | 2,281 | 2,405 | 1,947 | 2,268 | 1,652 | 11.7 |
| 1 / 4 | 1,960 | 2,287 | 2,430 | 600 | 1,549 | 1,676 | 39.1 |
| 4 / 4 | 1,960 | 2,274 | 2,396 | 1,947 | 2,260 | 1,644 | 14.3 |
| 8 / 4 | 1,960 | 2,252 | 2,407 | 1,280 | 1,943 | 1,654 | 27.4 |
| 1 / 8 | 1,960 | 2,277 | 2,440 | 598 | 1,528 | 1,678 | 46.7 |
| 4 / 8 | 1,960 | 2,296 | 2,426 | 1,282 | 1,542 | 1,674 | 32.7 |
| 8 / 8 | 1,960 | 2,290 | 2,402 | 1,960 | 2,290 | 1,649 | 11.3 |
| 8 / 8 (8K) | 1,960 | 2,282 | 2,362 | 1,960 | 2,282 | 1,608 | 11.4 |

TTFT starts before the HTTP POST and ends at the first nonempty streamed content. Per-request latency ends after the response stream closes. The request log includes time to last content, finish reason, cached/fresh/full token counts, backend prefill and decode timings, and gaps between visible stream events. A stream event can contain multiple tokens. Percentiles interpolate across measured requests. The eight-writer book case is one synchronized wave per layout, so its upper percentiles describe that wave.

## Run coverage

The run recorded 488 controlled requests and 192 writing turns over 64 completed book workflows. The writing requests yielded 192 normal stops and required 0 retries. Exact-answer retrieval succeeded in 281 of 281 scored requests. The controlled generation cases intentionally stop at the specified token budget.

The weights were installed on local storage. The host lookup file stayed in RAM between profiles. The live four-slot service was already up when testing started. Experimental startup timings below run from worker spawn to a healthy model endpoint. The last row in the hardware table trades per-writer context for more GPU-resident expert layers. Its fixed suite ends at 2K input. A nominal 8K payload plus its chat wrapper would exceed that slot.

8 × 32,768 started in 59.6 seconds with 7 CPU expert layers.

1 × 65,536 started in 74.5 seconds with 3 CPU expert layers.

8 × 8,192 started in 51.2 seconds with 3 CPU expert layers.

## Data

[All request timings (CSV)](unbound-load-requests.csv) · [Grouped measurements, hardware and per-author timings (JSON)](unbound-load-results.json) · [Complete synthetic drafts and continuations (JSONL)](unbound-load-prose.jsonl)
