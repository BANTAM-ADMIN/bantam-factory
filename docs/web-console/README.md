# Bantam Factory web console

```sh
bantamfactory serve --workspace .
```

Open the printed URL, including its access token. Use the LAN URL from your
phone. Existing launch options such as `--codex`, `--model`, `--endpoint`,
`--verify`, `--host`, and `--port` are supported. Restart the web host after
updating its adapter; HTML, CSS, and JavaScript reload from disk.

The default screen is a conversation and a composer. Enter sends; Shift+Enter
adds a line. Messages appear locally immediately, before startup, model checks,
or Commonplace recall. Pending sends retain their text for explicit retry after
a connection failure or reload. Choose a model from the header. Detailed activity is collapsed
under each reply. Canonical answers come from the existing CLI's saved chat
artifacts, with terminal output as a fallback when no completed artifact exists.

**Tools & MCP** manages Commonplace and REA. The switches reflect confirmed CLI
session state; preferences carry into new chats and survive web-host restarts.
Commonplace validates the host's existing credentials and starts its installed
local service when needed before sending a task. A reply shows “Commonplace
checked” only when the CLI records an actual lookup receipt.
Open an integration's menu to inspect its configuration, test its
connection, install it, or start the Commonplace service. Installation happens
only after pressing Install. Commonplace uses its local HTTP memory endpoint
inside BANTAM and also provides MCP for other clients. REA uses local stdio MCP;
its connection test checks MCP and tool availability without opening an analysis target.

**Factory** contains actual travelers, audits, workers, and statistics. The
composer's Tools button, or Ctrl/Cmd+K, opens commands for Team, Trio, Jev,
research, image workflows, context, usage, and other native CLI capabilities.

The header menu provides workspace files, the interactive terminal, commands,
and End session. The terminal retains native model menus and approval prompts.
Standalone CLI commands can be run from its Advanced section after ending the
active chat. Workspace inspection stays inside the current workspace, including
when symlinks point outside it. Image attachments accept PNG, JPEG, WebP, and
GIF under 10 MB and are stored in `.bantam/web-uploads/`.

Recent lists conversations, with one stable link per chat. New chat opens a
separate conversation; selecting a link restores its chronological transcript
and retained CLI context. Tabs can open different chats. One task may work in a
workspace at a time. Transcripts and tool preferences are saved privately under
`.bantam/web/`; after a web-host restart, the next request includes bounded,
quoted history from that conversation to restore context. Browser reloads and
connection loss leave running workers alive. Open the printed token URL once
to authenticate the browser; conversation links and new tabs then use its
session cookie. The CLI's normal workspace changes and run evidence remain
on disk after a worker ends.

Python 3 with standard-library PTY support is required on Linux or macOS. Use
`BANTAM_WEB_PYTHON` for an alternate executable. No frontend build or CDN is
required. Vendored xterm.js 6.0.0, addon-fit 0.11.0, fonts, and their licenses are
in `src/web-assets/`.

Drafts and pending sends are stored separately for each chat in this browser.
Conversation presentation and integration management live in the web adapter;
the CLI and agent implementation are unchanged.

```sh
node --test test/web-server.test.js test/web-session.test.js test/web-chats.test.js test/web-files.test.js test/web-conversation.test.js test/web-integrations.test.js
```
