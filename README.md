# Caffold

Caffold is a self-hosted workspace for coding agents. You can plan a feature
with a Bot, delegate implementation and review to different agents, and
follow their progress on a shared board.

Agents run on your Mac or Linux machine and keep working when you close the
browser. The same conversations, approval requests, files, and diffs are
available on your desktop, phone, foldable, or tablet.

[caffold.dev](https://caffold.dev/) · [Quick start](#quick-start) · [How it works](#how-it-works) · [User manual](https://caffold.dev/en/docs/)

![Lumen's board connects three groups of issues to a release queue, with a floating PM conversation about the dark theme](docs/assets/workspace-board-light-desktop.webp)

_Bots share a workspace board where they organize issues, link Tasks, and
track progress. You can talk to a Bot without leaving the board._

## Quick start

Caffold runs on the machine that holds your repositories. It needs Git and
at least one [supported agent](#native-agents) installed and signed in on
that machine.

### macOS

On an Apple silicon Mac running macOS 14 or later, Caffold is available
through Homebrew.

```sh
brew install --cask panarch/tap/caffold
```

After installation, launch **Caffold Server** from Applications. Its menu
bar icon has an **Open Caffold** option.

### Linux

Caffold supports x86_64 and aarch64 Linux with glibc 2.28 or later.
The installer requires a systemd user manager, `curl`, and `tar`.

```sh
curl -fsSL https://caffold.dev/install.sh | sh
```

The installer starts Caffold as a systemd user service at
[http://127.0.0.1:5178](http://127.0.0.1:5178).

### Connect a browser

Open Caffold at the address you plan to use, even on the host itself.
Run `caffold auth pair` on the host or choose **Devices → Add Device…** from
the Caffold menu bar on macOS. Enter the single-use key in that browser
within five minutes.

To connect another browser, choose **Settings → Devices → Add device** in a
registered browser.

[Installation guide](https://caffold.dev/en/get-started/#install) · [Agent setup and sign-in](https://caffold.dev/en/docs/agents/)

## How it works

The Caffold server runs alongside your agent CLIs and Git repositories.
Agents use their existing sign-ins on the host. Every device connects to
the same server, so there is no repository to sync or session to transfer.

```text
Browser or installed PWA
    │  Local URL or HTTPS
    ▼
Caffold server on Mac or Linux
    ├── Native coding agents
    └── Git repos and worktrees
```

The host must stay awake and reachable. To connect from another device,
use your own HTTPS address or set up Tailscale Serve on the host under
**Settings → Remote Access**. The URL and QR code there open the private
Tailscale address. Each browser still needs to register.

Only register devices you trust to run commands on your host. If you provide
the HTTPS address, see the [proxy and device requirements](docs/architecture/security-and-approvals.md#trust-boundary).

## Working with Caffold

A **Task** is a conversation with one agent in a working directory. You can
start one directly in a repository, steer the agent while it works, and
inspect its commands, test output, and changes. A Task can also run in a
separate Git worktree so parallel changes stay isolated.

A **Bot** is an agent you can work with across Tasks. A planning Bot can
discuss the next feature with you while another Bot delegates work to
different agents. Bots can follow Tasks, receive updates when a turn
finishes or fails, and run checks on a schedule.

Bots in a **Workspace** share files and a **Board**. Each issue can have
an assigned Bot and a linked Task. Opening the Task brings up the agent's
conversation, with the working tree and diff available alongside it.

![Working Tree for Add theme picker, showing four changed files and the SettingsPage.tsx diff](docs/assets/review-working-tree-light-desktop.webp)

_Each Task includes a **Working Tree** view for reviewing changed files
and diffs alongside the agent’s conversation._

Each Task has a terminal in its working directory. You can review Git
history, GitHub issues, and pull requests alongside the code. Each browser
can opt in to notifications for finished turns and pending approvals under
**Settings → Notifications**.

## Native agents

Choosing a model for a Task also selects the agent that runs it. Caffold
uses each agent's own runtime, so model settings, tools, permissions, and
session behavior vary by agent.

| Agent | Installed CLI | Runtime |
| --- | --- | --- |
| Codex | Standalone `codex` 0.155.1 or later | Persistent app-server |
| Claude Code | `claude` 2.1.259 or later | CLI streaming protocol |
| Grok | `grok` 1.0.98 or later | CLI leader and stdio bridge |
| Antigravity | `agy` 1.5.23 or later | Agent Client Protocol (ACP) |
| GitHub Copilot | Signed-in `copilot` CLI | Official Copilot SDK |
| Muse Code | `muse` 1.4.28 or later in the 1.x series | Shared session daemon |
| Goose | `goose` 1.64.0 or later | Agent Client Protocol (ACP) |

A Task keeps its agent for the life of the conversation.
[Continue with another agent](docs/product/workflows.md#continue-with-another-agent)
opens a separate Task on the same files.
[Agent runtimes](docs/architecture/agent-runtimes.md) describes how each
integration handles sessions, permissions, and recovery.

## Keyboard and voice

**Every action in Caffold works from the keyboard. If one doesn't, that's a bug.**

Outside a text field, `F` shows a short code for each action in view, `S`
marks scrollable areas, and `G` marks names in code you can look up.
Key combinations let you reach the same controls while typing.

The Task composer supports multilingual dictation. **Settings → Voice Input**
offers Whisper on the host (a one-time download of about 1.5 GB) or OpenAI,
Gemini, and Grok with your own API key. With a cloud provider, the host
forwards audio to that provider. Caffold does not store recordings.

Use **Bots → Voice Chat** to call an idle Bot and continue the conversation
in chat. Configure a separate call key in **Settings → Voice Chat**. The
selected service receives call audio, excerpts of recent chat and calls,
and background the Bot supplies. Caffold keeps text transcripts and summaries.
See [calling a Bot](docs/product/workflows.md#call-a-bot).

[Keyboard and voice guide](https://caffold.dev/en/docs/input/)

## Current limits

- Agent integrations are built in. Caffold has no runtime plugin system.
- The file and diff views are for review. Editing, staging, committing,
  merging, and publishing are handled through an agent, the terminal, or
  your usual development tools.
- Terminals stay open across device changes but end when the backend stops.
- Caffold manages cleanup only for worktrees it created and recorded.

## Documentation and development

- [User manual](https://caffold.dev/en/docs/) and [Get Started](https://caffold.dev/en/get-started/)
- [Current product status](docs/product/status.md) and [workflows](docs/product/workflows.md)
- [Product vision](docs/product/vision.md)
- [Architecture overview](docs/architecture/overview.md) and [agent runtimes](docs/architecture/agent-runtimes.md)
- [Contributing](CONTRIBUTING.md) and [testing](docs/development/testing.md)

The [documentation index](docs/README.md) lists the full set of guides and
design documents. Caffold is available under the [Apache License 2.0](LICENSE).
