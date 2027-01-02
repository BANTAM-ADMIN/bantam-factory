# Saved workflows

A workflow is a set of instructions you can reuse in a chat. Save it once in
the terminal or browser. Run it in the current project when you need it.
Nothing runs on a schedule.

## Try it in the terminal

Start `bantamfactory` in a project with a README. Enter each line separately.

```text
/workflow save review Read the requested file. Summarize its purpose, the setup steps and one open question. Do not edit files.
/workflow list
/workflow show review
/workflow run review README.md
```

The last line submits the saved instructions with `README.md` as the input
for this run. The ordinary agent handles the request with the current model,
workspace, history, tools and approvals. You can interrupt it with Ctrl-C.
For another file, enter `/workflow run review CONTRIBUTING.md`.
Use `/workflow remove review` to delete the saved copy.

`:workflow` is the equivalent terminal command. Use `/workflow` for a list
and help. Finish the current task before starting another workflow.
`/quit` or `/exit` on its own exits an interactive terminal session.

## Review it in the browser

1. Start `bantamfactory web` and open the private link it prints.
2. Select **Workflows** next to **Commands**. On a narrow screen, use the
   branching arrow icon or type `/workflow` in the composer.
3. Pick **review**, or choose **New workflow** to enter instructions.
   **Save** stores a new name. **Save a copy** lets you revise the prompt
   under a different name.
4. Select **Use in chat**. If the composer already contains a draft,
   the draft follows the instructions as input for this run.
5. Review the text and press **Send**. Check the result against the file.

In the browser, typing `/workflow run review README.md` also prepares the
draft. It waits for a separate **Send**. In the terminal the same command
starts the task immediately. The browser’s embedded terminal follows the
terminal rules.

## What gets saved

Bantam stores plain text in `~/.bantam/workflows/<name>.txt` on the computer
running the chat host. Set `BANTAM_CONFIG_DIR` to choose another configuration
directory. Sessions using the same directory share workflows across projects.
Anyone with access to the authenticated browser session can read and manage
them. Keep credentials and private data out of reusable instructions.

- Choose up to 40 lowercase letters, digits and hyphens. Start with a letter.
  Reserved device names are excluded.
- Each prompt can use up to 8 KiB of UTF-8. You can keep up to 100 workflows.
- Saving under an existing name leaves the original intact.
- Removing a workflow leaves earlier chats and submitted messages intact.

Saving, listing and previewing use no model calls. The editor loads only when
opened. A run adds the selected instructions to your chat as text. Other
saved prompts stay out of that request. Paths, variables and embedded slash
commands are plain text at this stage. The agent can still use its usual tools
in response to the instructions, so review them before running.

For parallel work, see [Factory swarms](FACTORY-SWARMS.md).
For checking the result of a coding task, see [Verified edits](VERIFIED-EDITS.md).
