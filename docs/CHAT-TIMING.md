# How long did that reply take?

Bantam can show when an answer started appearing and when the work finished.
Timing uses the existing stream. It adds no model calls or polling.

## Try it

1. Run `bantamfactory` in an interactive terminal. Enter `:stream on` and
   `:usage on` on separate lines.
2. Ask `Explain what this project does in two sentences. Use README.md.`
3. Look at the summary under the final answer. For example,
   `(2 turns, 2 model calls, 4.8s, first draft 2.13s)` means a draft appeared
   about two seconds in. The whole request took about five seconds.
4. For the browser, run `bantamfactory web` and open the private link.
   Send a request from the composer. Expand **Activity** under the reply
   to see **First draft** and **Total** together.

The terminal command `:usage` shows cumulative counts. `:usage reset` clears
the counters and keeps your conversation. `:usage off` hides per-call reporting
and the terminal's first-draft time. Streaming has its own switch.

## Get a direct answer

Ask a question, request a short rewrite or name a file to read. On native
Qwen, a chat can answer with plain text after looking up the relevant
information. A second function call to describe the reply is unnecessary.
If you change a requirement, give the correction in your next turn.
After an edit, Bantam still uses the normal completion and verification rules.

## Keep the project directory clean

Bantam usually saves chat records and the code index in `.bantam` inside the
project. These can include prompts and file contents. Keep them private.
To store them under your home directory instead, start the terminal or
browser with the same setting you will use to inspect the records.

```sh
bantamfactory chat --chat-storage home
bantamfactory web --chat-storage home
bantamfactory runs --chat-storage home
```

This puts the chat evidence, index and browser history under
`~/.bantam/projects/<project-key>/`. The key comes from the real path to
the project. Two folders with the same name have separate histories.
Moving a folder changes the key. `runs` shows the path for the current
project. For a persistent setting, export `BANTAM_CHAT_STORAGE=home`.
Use `--chat-storage project` to see the original records again.

Switching locations leaves existing records in place. This setting does
not make the project read-only. Edits, uploaded files and tool outputs
can still change it. Headless `run --save-run` keeps its own destination.

## Read the numbers

| Signal | What it measures |
| --- | --- |
| First draft | Time from starting a request to the first nonblank answer preview. A draft may change or disappear during a tool call. |
| Total in the reply | Elapsed time for the request, including tools, checks and any wait for approval. |
| To first token | Time to the first streamed token on one model call, when measured by the client. This can be part of a tool request. |
| Prompt processing | Server-reported time spent processing the input for a call. It may exclude time in a queue. |
| tok/s | Generation rate for a call. When only total client time is available, the rate includes waiting and is marked `[end-to-end]`. |

The terminal records the first draft redraw. The browser host records the
first answer fragment from its CLI and the end of the response. Network
delivery to the tab and painting the text can take longer. The host may
also need to start its CLI on the first request.

If there was no preview, there is no first-draft time. This can happen
when streaming is off or a backend returns a single finished answer.
A quick preview doesn't tell you whether the edits passed. Check the
final status and inspect the output before using it.

## Compare two runs

Use the same model, instructions and fresh copies of the starting files.
Keep cold starts separate from warm requests. Repeat in both orders,
record other load on the model server, and keep failures and timeouts.
Compare elapsed time alongside completed work, checks passed, calls and
token counts. [Saved workflows](SAVED-WORKFLOWS.md) make the instructions
easy to repeat. See [Verified edits](VERIFIED-EDITS.md) for checking the work.
