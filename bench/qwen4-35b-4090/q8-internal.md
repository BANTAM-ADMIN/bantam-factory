# Heretic Q8 on an internal SSD

On this workstation I would keep the lower-quant Heretic for coding and multiple Bantam workers. Internal Q8 was fast enough for interactive use, but scored 54/60 coding assertions versus 58/60 under matched CPU offload, and both answered 7/8 reasoning questions. I preferred Q8 in four of six line edits and four of six directed rewrites. The lower quant produced my preferred continuation in five of six. These writing results describe one reader and six fictional scenes.

December 7, 2026. One RTX 4090 with 24 GiB VRAM, Ryzen 9 5900X and 62.7 GiB system RAM. The 59,402,710,752-byte Q8_0 GGUF matched the publisher’s SHA-256 after it was written to the internal SATA SSD. The lower-quant SMX4_L model and a byte-identical Q8 lookup table live on NVMe. The test server used localhost and had zero mappings from the removable drive.

## One user

| Heretic configuration | Timed requests | Effective output tok/s | Engine decode tok/s | Median first text, s |
|---|---:|---:|---:|---:|
| Q8_0, USB-backed original trial | 1 | 4.7 | 5.2 | 4.451 |
| Q8_0, internal, no draft | 10 | 50.0 | 54.5 | 0.319 |
| SMX4_L, matched CPU placement, no draft | 10 | 69.8 | 76.1 | 0.224 |
| SMX4_L, original GPU-optimized profile, no draft | 10 | 128.3 | 138.6 | 0.110 |

The single-user speed suite sent five short prompts twice with thinking off and a 192-token allowance. Effective output includes prompt processing and client wait. Engine decode uses the server’s generation timer. The original USB run completed only the first timed prompt. The new single-slot no-draft configurations both used 18 CPU expert layers, 65,536 tokens of context, Q4_0 KV, batch 512, microbatch 128, resident expert buffers and lazy reads for the lookup table. The matched SMX4_L run overlapped the Q8 transfer on the separate SATA and USB devices. The GPU-optimized SMX4_L deployment kept more expert computation on the GPU.

The internal Q8 server became ready in **107.5 s**. Its first arithmetic reply began in **0.46 s** after submission. Before startup, 0.00% of the main Q8 file’s pages were resident after a file-specific cache drop. The timed launch disabled the server’s synthetic warm-up. The earlier USB launch used a different warm-up and memory configuration and took 1,402 s to report ready.

| Fresh retrieval | Fresh input tokens | Prefill tok/s | First text, s | Exact identifier |
|---|---:|---:|---:|---|
| Q8_0 | 8,190 | 539 | 15.20 | Yes |
| Q8_0 | 59,955 | 477 | 125.69 | Yes |
| SMX4_L, matched | 8,190 | 917 | 8.94 | Yes |
| SMX4_L, matched | 59,955 | 850 | 70.54 | Yes |

## Reads during inference

After the writing suite, the server handled the same Python and prose prompts in alternating order. Across the last four 192-token requests it performed **0 bytes of physical reads** and incurred **0 major page faults**. A fresh 8K lookup caused 422.4 MiB of reads and a fresh 60K lookup caused 1,524.7 MiB. These are Linux process I/O counters across each workload. Measurements of the repeated prompts establish residency only for the exercised working set.

## Multiple users

The four-slot Q8 profile shared 65,536 context tokens, giving each client 16,384 tokens, with 18 expert layers on CPU. Each short batch allowed 256 generated tokens per user. The table gives both observed aggregate rates and the first visible text for each simultaneous user on the second batch in client-ID order. The lookup used roughly 8K input tokens per user.

| Active users | Short aggregate tok/s, runs A / B | Short first text per user, s | 8K first text per user, s | 8K exact |
|---:|---:|---|---|---:|
| 1 | 48.6 / 48.8 | 0.22 | 15.65 | 1/1 |
| 2 | 61.9 / 62.8 | 0.24, 0.34 | — | — |

The trial ended at the operator’s request after the two-client short batches. The four-client burst, the Q8 MTP timings and a separate SATA run with the original USB memory settings were pending. The USB-to-internal difference includes both storage and loader placement.

## Quality

| Heretic configuration | Hidden code assertions | Fully correct submissions | Reasoning answers |
|---|---:|---:|---:|
| Q8_0, 18 CPU layers | 54/60 | 9/12 | 7/8 |
| SMX4_L, 18 CPU layers | 58/60 | 11/12 | 7/8 |
| SMX4_L, previous accuracy run | 59/60 | 11/12 | 8/8 |

The six JavaScript assignments each used two seeds and five hidden assertions. Both new configurations used the same Bantam worker, reasoning allowance, llama.cpp binary and prompts. The eight reasoning questions used their own answer key. This sample measures these tasks on one deployment of each quant.

For writing, each model answered six continuations, six line edits and six directed rewrites with thinking off. Each assignment used the same prompt and seed across models, temperature 0.7, top-p 0.9, top-k 20 and a 1,700-token output limit. A single reader ranked independently shuffled A/B labels before revealing the quant.

| Reader preference | Q8_0 | SMX4_L | Tie |
|---|---:|---:|---:|
| Continuation | 1 | 5 | 0 |
| Line edit | 4 | 1 | 1 |
| Directed rewrite | 4 | 1 | 1 |

Both models finished all 18 writing responses. Of the six continuations, Q8 met the exact ending, 90–110-word band and no-copy instructions together on 3/6. SMX4_L met all three on 2/6. The [measurement file](q8-internal.json) includes the individual checks, request timings, disk reads, per-user results and reader’s notes.

One Q8 rounding implementation returned −1 for −1.5 when ties-to-even required −2. The lower-quant control missed two interval-overlap assertions on its second seed. The two systems also had different literary strengths. Q8 gave the tailor a joke about charging for rain. SMX4_L let Doris pull out the dead woman’s chair and push it back under the table.

After evaluation we removed the full Q8_0 checkpoint and the sparse conversion probe. The Q8_0 vision projector and MTP draft used with lower-quant models are separate files. The gateway returned to four-slot 4-bit service.
