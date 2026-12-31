# Current Product Status

This document summarizes Caffold's implemented product and current support
boundaries.

## Available today

- `caffold serve`, the macOS menu-bar server wrapper on Apple silicon Macs, and
  the systemd user service the install script sets up on x86_64 and aarch64
  Linux with glibc 2.28 or later;
- updating the Homebrew-installed macOS app from the menu bar or from
  **Settings → About Caffold**, and the install script's Linux installation
  from **Settings → About Caffold**, through an agent Task, with the previous
  version restored when the new one does not start;
- [browser and PWA registration](workflows.md#connect-another-browser)
  on the host or over HTTPS, with individual revocation, device
  names and an authentication log in **Settings → Devices**;
- responsive **Settings → Remote Access** status, private URL/QR handoff, and
  localhost-only control of Caffold's Tailscale Serve mappings;
- [web previews](workflows.md#review-a-web-preview) created by Bots and Tasks,
  with a list in each conversation’s details and a host-wide list in Settings;
- **Settings → Fonts** choice of this browser's Interface and Code fonts, with
  Geist built in, preset fonts the host downloads from their upstream projects, and
  uploaded TrueType and OpenType fonts;
- **Settings → Voice Input** choice of host-local Whisper, OpenAI, Gemini, or
  Grok for voice transcription, with Whisper model download and deletion,
  write-only API keys, and keywords the cloud providers listen for;
- [Voice Chat](workflows.md#call-a-bot) with an existing Bot, a shared call
  bar across windows, live text transcripts and recent calls;
- **Settings → Approval Model** choice of Jev or OpenAI as the approval model,
  a write-only API key for each, and optional extra rules, and a
  **Caffold decides** approval mode in every agent's composer that has the
  chosen model hold back only what an automatic mode would stop for, plus
  whatever those rules or the person's last ten prompts in the Task name, and
  leaves the rest to a person;
- Tasks backed by Codex, Claude Code, Grok, Antigravity, GitHub Copilot, Muse Code, or Goose, with the agent selected by model
  when the Task is created and fixed for the Task's lifetime;
- [Continue with another agent](workflows.md#continue-with-another-agent), starting
  a separate Task at the same files with history available for preparation;
- native Codex app-server integration, including its persistent daemon and
  replaceable Caffold proxy;
- native Claude Code CLI integration, including transcript recovery and the
  Caffold runner that carries sessions across backend replacement;
- native Grok CLI integration, through a leader process Caffold starts for
  itself that holds sessions and running turns across backend replacement,
  with worktree moves carried out by forking the session;
- native Antigravity CLI integration through ACP, shared CLI sign-in,
  account model discovery, and runner recovery across backend replacement;
- GitHub Copilot CLI through its official SDK, with a separate adapter
  per active Task and the CLI's own account and approval policies;
- Muse Code through the user's shared session daemon, with native
  conversation history and background tool status;
- Goose CLI over ACP for local and cloud providers configured in Goose, with
  server-wide picker choices and per-Task model changes between turns;
- [settings changes for idle Tasks and Bots](workflows.md#change-the-settings-of-a-task-or-bot)
  through the Composer or Caffold's MCP tools without starting a turn;
- shared prompts, active-turn steering, interruption, command and permission
  approvals, file and image attachments, model/effort/permission choices, and
  voice input in the Conversation surface;
- an optional provider-neutral Markdown current plan in each Task working
  directory, with live checklist progress and read-only Plan/Checklist viewing
  above the follow-up Composer;
- Notes shared across Bots and Tasks, which agents maintain through
  Caffold's Notes tools and people read in the Notes tab;
- agent-owned model and permission semantics rather than Caffold-defined
  provider profiles;
- keyboard navigation outside editing fields — action codes, scroll-area
  selection, codes on names in code, the conversation switcher, and shortcut
  help — which each browser can turn off;
- one shell terminal per Task and per Section in the Detail body, kept running
  by the backend so a browser can leave it and return to the same shell and
  screen from any device, with `⌘J` or `` Ctrl+` `` to enter and leave it and,
  for touch screens, a special key row with Copy and Paste and text selection
  by a held finger;
- separate Codex, Claude, Grok, Antigravity, GitHub Copilot, Muse Code, and Goose Settings diagnostics, including Claude
  account, plan usage, and runner state, and the Grok executable, leader,
  connection, account, and plan usage, as each CLI reports them;
- managed Sections with fixed-directory Task creation, which fold in the Task
  list like the Pinned group;
- pinned Tasks, kept above every Section in the Task list and first in the
  conversation switcher's Tasks tab;
- a conversation switcher, opened from any workspace screen, that lists Bots and
  active Tasks in two tabs by when each last finished a turn;
- shared integrated Working Tree/Branch, file/source, Git Compare/Log, and
  GitHub review surfaces for repository-backed Tasks and Sections;
- Go to definition and Find references in Review's Source and Diff for Rust and
  TypeScript/JavaScript, through language servers already installed on the
  host and turned on per language and per repository;
- explicit Task creation from GitHub Issue and Pull Request detail;
- same-Task preparation of a Caffold-managed worktree through
  `isolate_current_task` for every supported agent;
- opt-in transfer of staged, unstaged, and untracked changes with bounded
  recovery;
- archive/restore of Tasks and verified clean managed worktrees, plus explicit
  permanent deletion of an archived Task or a verified broken managed Task
  and its agent conversation;
- Bots that follow active Tasks across projects and receive turn completion
  and failure updates even when every browser is closed.
- Workspaces where Bots share [issue boards](../architecture/agent-runtimes.md#bot-issue-boards)
  and files. A Bot keeps its conversation, schedules and subscriptions when
  it moves. The board and files stay in the original workspace.
- one-time and recurring [Bot schedules](../architecture/agent-runtimes.md#bot-schedules)
  with a read-only history of prompt submission attempts and a monthly calendar
  for one Bot or for every Bot.
- per-browser Web Push for turn outcomes, pending approvals, messages an
  agent sends while working, and new device registrations. Agents can mute
  successful completion when they delegate a turn.
- responsive desktop, foldable, tablet, and phone layouts.

## Current boundaries

- Codex, Claude Code, Grok, Antigravity, GitHub Copilot, Muse Code, and Goose are the complete built-in agent set. Caffold
  has no runtime agent plugin registry. Antigravity is a fixed ACP integration.
- Antigravity requires a pending native permission to be answered or the turn
  stopped before it accepts another prompt.
- A Task belongs to one agent. It cannot switch agents in place.
- Each [agent runtime](../architecture/agent-runtimes.md#runtime-comparison)
  owns its conversation history and execution state.
- Support does not imply feature identity. Caffold shares a control or display
  concept only where its semantics have been verified for every agent that
  offers it and otherwise keeps the behavior agent-specific.
- One person controls the host. Registered browsers share access to its
  workspace and terminals. Caffold can configure private Tailscale Serve.
  To reach Caffold over the internet, the operator provides an
  [HTTPS reverse proxy](../architecture/security-and-approvals.md#trust-boundary)
  and controls how clients reach it.
- [Git Log can fetch the default branch](../architecture/security-and-approvals.md#git-mutations).
  Git and GitHub review have no controls for staging, committing, switching
  branches, merging, rebasing, resetting, stashing, publishing or submitting
  reviews.
- Worktree isolation is explicit. A person can ask for work to continue in
  the new worktree in the same request. Starting a Task from Issue or Pull
  Request detail prepares its worktree and waits for the next prompt.
- Caffold owns cleanup only for worktrees it created and recorded. It does not
  adopt external worktrees; dirty managed worktrees require explicit confirmed discard.
- A Task or Section has one terminal, shown in place of the Detail body rather
  than beside the Conversation. Several shells in one Task need a multiplexer
  such as tmux inside that terminal. Terminals end when the backend exits and
  are not restored after a restart, and past 10 a new one closes one that no
  screen shows; the [Terminals](../architecture/terminal.md) architecture owns
  the exact rules.
- Review uses unified diffs without durable hunk comments or annotations.
- Current plans are filesystem documents rather than database or native agent
  Plan-mode state. Caffold does not edit them, archive their history, select a
  provider Plan mode, or replace Composer conversation with structured
  clarification forms. The exact document contract is defined in
  [Product Workflows](workflows.md#current-plan-documents).
- Web Push is best-effort while the backend is running. It has no durable
  delivery queue, provider retry, or startup catch-up.
- Agents can read and restore earlier bodies of an existing Note. Deleting a
  Note permanently removes its body history. The workflow is defined
  in [Product Workflows](workflows.md#keep-notes-through-a-bot-or-task).

## Supported scenarios

The current product supports these flows:

1. Start a Task from Global New or a managed Section's fixed directory, choose
   an available Codex, Claude, Grok, Antigravity, GitHub Copilot, Muse Code, or Goose model, and see live repository/worktree context.
2. Continue, steer, interrupt, and approve real work through the selected
   agent's native runtime without changing the Task's agent.
3. Reconnect after backend replacement to a surviving Codex or Muse daemon,
   Grok leader, or runner-held Claude, Antigravity, Copilot or Goose session.
4. Select a repository Section or Task and review files, diffs, Git state, and
   GitHub context on desktop, foldable, tablet, and phone layouts.
5. Approve or deny a command or permission request and see the canonical
   outcome in the conversation.
6. Start a Task from GitHub Issue or Pull Request detail and review its prepared
   managed worktree.
7. Explicitly prepare the same Task in an isolated worktree without moving
   dirty source changes by default.
8. Archive a clean managed worktree, restore it, and preserve the same Task,
   branch, agent conversation, and review context.
9. Return later and identify the Task, agent, branch, worktree, and current
   review state without remembering a terminal session.
10. Open a Task's or Section's shell in the browser, leave it running, and pick
    it up again from another device with its screen restored.
11. Ask a Bot or Task to save, organize, or reuse a Note, and read the
    result in Notes.
12. Ask a Bot to delegate work, follow the linked Task on the workspace
    board, and return to its conversation to inspect the result.

The detailed ownership and lifecycle differences are documented in
[Agent runtimes](../architecture/agent-runtimes.md).
