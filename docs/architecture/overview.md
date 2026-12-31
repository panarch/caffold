# Architecture

This document maps Caffold's current components and ownership boundaries. It is
not a compatibility contract.

A Caffold server runs on a trusted Mac or Linux host. It serves the UI,
connects Bots and Tasks to their native agent runtimes, and reads the
host's filesystem and Git repositories. Registered browsers use HTTP,
server-sent events and WebSockets to work with the same server.

```mermaid
flowchart TD
    PWA["Browser / PWA / Service Worker"]
    MacWrapper["macOS menu bar wrapper"]
    LinuxService["Linux systemd user service"]
    Backend["Caffold Rust backend"]
    Preview["Preview listener"]
    PushService["Browser vendor Push Service"]
    Proxy["Codex proxy child"]
    AppServer["Persistent Codex app-server daemon"]
    Runner["Caffold Claude runner"]
    ClaudeSession["claude session process"]
    GrokBridge["Grok stdio bridge"]
    GrokLeader["Caffold-started Grok leader"]
    GooseRunner["Caffold Goose runner"]
    GooseSession["Goose ACP child per Task"]
    AgRunner["Caffold Antigravity runner"]
    AgSession["Official ACP child per Task"]
    CopilotRunner["Caffold Copilot runner"]
    CopilotAdapter["Copilot SDK adapter per active Task"]
    CopilotCLI["Copilot CLI"]
    MuseJoin["muse serve --join"]
    MuseDaemon["Shared Muse session daemon"]
    Git["Git checkout / worktree"]
    Whisper["Host-local Whisper model"]
    SpeechApi["OpenAI, Gemini, or Grok speech-to-text API"]
    Tailscale["Tailscale CLI / Serve"]
    Shell["Task or Section shell on a PTY"]
    LanguageServer["Language server per repository and language"]

    PWA -->|"HTTP / SSE / WebSocket"| Backend
    PWA -->|"same device cookie on a separate port"| Preview
    PWA -->|"16 kHz mono PCM WAV"| Backend
    MacWrapper -->|"HTTP"| Backend
    LinuxService -->|"starts and restarts"| Backend
    Backend -->|"JSON-RPC / WebSocket"| Proxy
    Proxy --> AppServer
    Backend -->|"Unix socket"| Runner
    Runner -->|"stdio"| ClaudeSession
    Backend -->|"stdio"| GrokBridge
    GrokBridge --> GrokLeader
    Backend -->|"opaque recovery transport"| AgRunner
    AgRunner -->|"stdio"| AgSession
    Backend -->|"Unix socket"| CopilotRunner
    CopilotRunner --> CopilotAdapter
    CopilotAdapter -->|"stdio"| CopilotCLI
    Backend -->|"MSP"| MuseJoin
    MuseJoin --> MuseDaemon
    Backend -->|"Unix socket"| GooseRunner
    GooseRunner -->|"stdio"| GooseSession
    GooseSession -->|"HTTP MCP"| Backend
    Backend --> Git
    Backend -->|"PTY"| Shell
    Backend -->|"stdio LSP"| LanguageServer
    Backend --> Whisper
    Backend -->|"recording with the saved API key"| SpeechApi
    Backend -->|"fixed status and Serve commands"| Tailscale
    Backend -->|"encrypted Web Push"| PushService
    PushService -->|"Push API delivery"| PWA
    AppServer -->|"events / approvals / thread data"| Proxy
    ClaudeSession -->|"stream-json / control requests"| Runner
    ClaudeSession -->|"HTTP MCP"| Backend
```

## Components

### Browser and PWA

The PWA is the primary review and control surface on desktop and mobile.
It owns presentation, selection and request state. The backend checks
[device registration](security-and-approvals.md#device-registration)
before serving the workspace, even on the host. The browser APIs described
here are internal to Caffold.

### macOS wrapper

The menu-bar wrapper starts and controls the local backend, reports compact
host status, and participates in application update and recovery. The PWA and
Swift wrapper may expose the same backend-owned setting or action, but they
must not separately infer its state or implement different mutation semantics.
Platform failures before the backend is available, macOS lifecycle, and native
launch behavior remain wrapper-owned.

### Linux service

On Linux, the systemd user unit `caffold.service`, which the install script
writes, starts the backend with `--install-root`, and restarts it after a
failure. Its `KillMode=process` stops only the backend when the service stops
or restarts. Independent agent processes and an update worker can outlive
the backend. The owner issues a browser key
with `caffold auth pair`. The Linux installer invokes the installed binary's
Serve setup under the service user's account. It shares the server's
Tailscale CLI logic and needs no browser credentials.

### Rust backend

The backend owns:

- host instance and HTTP/SSE lifecycle;
- browser registration, session lifetime and access to the preview listener;
- Task membership and routing, Bot workspaces, boards and schedules;
- connections to agent daemons, the Grok leader and the per-agent runners;
- translation from each agent into Caffold's conversation, event, approval,
  and failure vocabulary;
- live file, Git, GitHub, and managed-worktree operations;
- each Task's and Section's terminal shell, its PTY, and its restorable screen;
- voice provider selection, saved speech-to-text API keys, the Whisper model's
  download, verification, and memory lifetime, and transcription through the
  selected provider;
- fonts beyond the two the app ships: downloading pinned presets from
  upstream font projects, keeping uploaded TrueType and OpenType files, and serving both;
- canonical Tailscale status, constrained Serve operations, and private URL/QR
  derivation;
- browser Push subscription persistence and delivery;
- Notes that agents write through Caffold's Notes tools and the browser reads;
- the language servers a person turned on: finding, running, putting to sleep,
  and asking them where names are defined and used; and
- shared server settings, PWA assets, and capabilities consumed by browser and
  platform clients.

It does not own an agent's model harness or transcript. The architecture
and rationale for that boundary belongs to
[Agent Runtimes](agent-runtimes.md).

### Preview listener

One loopback HTTP listener serves all `<data>/previews/<UUID>/` directories
registered in the open Task store. The installed default of 5178 uses 5179
for previews. The development default of 5177 uses 5180. Other ports use
the next port, except 65535 which uses 65534. A bind failure leaves the
application running. The [preview boundary](security-and-approvals.md#static-previews)
describes what the listener serves.

### Agent runtimes

Each Task stays with one agent. Codex app-server owns Codex threads,
turns, approvals, cwd and events. Claude Code owns its transcript,
stream-json/control behavior, tools, and permission model. Caffold's Claude
runner supplies process survival and output recovery without parsing the agent
protocol. Claude calls Caffold tools through the shared HTTP MCP handler.
Grok's leader owns Grok sessions, turns, approvals, and the session
record; Caffold's Grok driver keeps only the Task's native-session binding.
Antigravity's ACP process owns requests and permissions, and its native SQLite
trajectory owns history. GitHub Copilot's SDK adapter connects to a CLI
that owns the session journal and pending approvals. Muse Code's shared
daemon owns sessions, queued turns and approvals. Goose keeps its own
sessions and runs one ACP child per live Task under its own runner.

The shared Task application works only in Caffold's small product vocabulary.
Provider wire methods and payloads stop in the driver. See
[Codex App Server](codex-app-server.md) and
[caffold-runner](../../runners/caffold/README.md) for the provider and
transport details.

Conversation delivery crosses these ownership boundaries:

```text
Agent-owned history and live process
                        |
                        v
native driver translates provider evidence
                        |
                        v
Tasks backend reconciles one conversation projection
                        |
                        v
Task live sources publish typed snapshots and deltas
                        |
                        v
tab-scoped SSE gateway multiplexes logical channels
                        |
                        v
browser Task Detail renders projection and local layers
```

The provider-owned history and live sources remain authoritative. The backend
projection coordinates their evidence without becoming another transcript,
and the browser does not reconstruct that reconciliation.
[Agent Runtimes](agent-runtimes.md#conversation-and-event-ownership) owns the
evidence and publication contract;
[Frontend Structure](frontend.md#tasks-layout-and-detail-layout) owns its
browser application and rendering consequences.

### Git checkout and worktree

Git is the source of truth for code changes. Caffold derives repository and
worktree context live and presents review surfaces from Git and file contents.
It may create and later remove only worktrees recorded under its managed
ownership contract.

### Voice Chat

[Bot voice calls](agent-runtimes.md#bot-voice-calls) use the existing Bot
session for decisions and a separate connection for real-time speech.
The server owns one active call and its [live status](live-updates.md#voice-chat).
Call records and last selections live in the Task store. Transcript files
and call credentials live under the data directory.

### Voice input

The shared Task composer captures a bounded 16 kHz mono 16-bit PCM WAV and sends
it over the existing same-origin Caffold connection. The backend validates the
recording in memory and transcribes it with the provider selected in
**Settings → Voice Input**:

- Whisper runs the pinned multilingual `large-v3-turbo` model on the host. The
  backend downloads and verifies the model in a background task, loads it on the
  first transcription, serializes inference, and releases it when another
  provider is selected or the model is deleted.
- OpenAI (`gpt-transcribe`), Gemini (`gemini-transcribe-1`), and Grok
  (`grok-voice-transcribe-2.0`) receive the recording from the backend with the
  API key saved on the host and the keyword list, as their `keywords[]`,
  `custom_vocabulary`, and `keyterm` hints respectively. An empty list adds no
  field. The backend keeps the list trimmed, without blank or repeated lines,
  and refuses more than 100 keywords, a keyword longer than 50 characters, or
  one holding `<`, `>`, or a line break: xAI's limits, and characters OpenAI
  refuses.

The resulting text is inserted at the saved selection. Caffold never stores
recordings. [Security and Approvals](security-and-approvals.md#voice-input)
defines the key and keyword storage and request rules.

### Language servers

Review's Source and Diff ask a language server where a name is defined and
used. The backend finds servers already installed on the host and runs one per
repository and language the person turned on, as a child process it talks LSP
with over stdio. [Language Servers](language-servers.md) owns finding, the
servers' lifetime, and the questions.

## Application ownership

The backend application is split by state and transport owner:

```text
caffold/src/app.rs                     dependency construction and router composition
caffold/src/app/auth.rs                browser registrations, pairing keys, token rotation and expiry
caffold/src/app/auth/routes.rs         device checks, cookies and device management routes
caffold/src/app/auth/audit.rs          numbered event files and history pagination
caffold/src/app/error.rs               shared JSON HTTP error contract
caffold/src/app/user_agent.rs          browser names shared by server log lines
caffold/src/app/shell.rs               registration entry, health, protected bootstrap and app assets
caffold/src/app/shell/foreground_recovery_diagnostics.rs
                                      foreground recovery diagnostics for the server log
caffold/src/app/shell/server_icon.rs   icon files drawn in the server's icon color
caffold/src/app/workspace.rs           Files, current plan, images, Git, and GitHub adapters
caffold/src/app/workspace/current_plan.rs
                                      read-only current-plan filesystem projection
caffold/src/app/live_updates.rs        tab SSE, logical controls, framing, channel lifetimes
caffold/src/app/notes.rs               Notes operations, Notes tool answers, read-only Notes routes
caffold/src/app/tasks.rs               private Tasks state and runtime shutdown
caffold/src/app/tasks/previews.rs      preview ownership, catalog and listener startup
caffold/src/app/tasks/previews/files.rs
                                      authenticated static file serving on the preview port
caffold/src/app/tasks/routes.rs        Task routes, shared agent APIs, and composition of per-agent management routers
caffold/src/app/tasks/routes/uploads.rs
                                      prompt attachment uploads in the Task working directory
caffold/src/app/tasks/live.rs          typed Task List and Task Detail live capabilities
caffold/src/app/tasks/detail.rs        canonical Task detail and history application
caffold/src/app/tasks/sessions.rs      ephemeral viewer, revision, and live-session state
caffold/src/app/tasks/reference.rs     a named Task's current name and state, shared with Notes
caffold/src/app/tasks/runtime.rs       per-Task driver routing and orchestration
caffold/src/app/tasks/runtime/
  bridge.rs                            applies session events from all seven agents to Tasks
  bridge/codex.rs                      app-server events, connection changes, and managed-session recovery
  bridge/claude.rs                     Claude reports, approval recovery and turn-end moves
  bridge/grok.rs                       Grok session reports and approvals
  bridge/antigravity.rs                ACP controls and native record invalidation
  bridge/copilot.rs                    Copilot session reports, approvals, and recovery
  bridge/muse.rs                       Muse session reports, approvals, and reattachment
  bridge/goose.rs                      Goose ACP events and approvals
  server_requests.rs                   Task approval lifecycle
  task_tools.rs                        Task-scoped tool execution
caffold/src/app/tasks/sync.rs          revisioned Task Detail publication channel
caffold/src/app/tasks/projection.rs    pure conversation-to-browser Task projection
caffold/src/app/tasks/events.rs        event normalization, merge, cache, publication
caffold/src/app/tasks/sent_by_agent.rs the block that opens prompts Caffold delivers for agents
caffold/src/agent.rs                   shared agent vocabulary
caffold/src/agent/driver.rs            closed driver choice and shared operations
caffold/src/agent/notes_tools.rs       Notes tool catalog and argument checks for every agent
caffold/src/agent/codex.rs             Codex app-server boundary
caffold/src/agent/codex/client.rs      Codex connection, generation, readiness answer, restart and update
caffold/src/agent/claude.rs            Claude CLI boundary
caffold/src/agent/grok.rs              Grok leader boundary
caffold/src/agent/antigravity.rs       Official ACP and native trajectory boundary
caffold/src/agent/copilot.rs           SDK adapter and runner connection
caffold/src/agent/muse.rs              shared daemon and session bindings
caffold/src/agent/goose.rs             Goose ACP and native session bindings
caffold/src/app/voice.rs               voice settings, WAV validation, and transcription provider routing
caffold/src/app/voice/whisper.rs       local Whisper model installation, memory lifetime, and transcription
caffold/src/app/fonts.rs               preset downloads, uploaded fonts, and font files for browsers
caffold/src/app/tailscale.rs           status and constrained Serve orchestration
caffold/src/app/terminal.rs            terminal HTTP/WebSocket routes and the Task close capability
caffold/src/app/terminal/              terminal registry, shells on PTYs, screen snapshots
caffold/src/app/language_servers.rs    language server settings, status, and definition/reference routes
caffold/src/language_servers.rs        language server finding, LSP connections, and lifetimes
caffold/src/watch.rs                   reference-counted native filesystem watches
caffold/src/task_store.rs              Caffold-owned durable Task, Notes, and recovery data
runners/caffold/                         transport-only process supervisor for separate Claude, Antigravity, Copilot and Goose instances
```

`caffold/src/app.rs` constructs completed feature applications; it does not own
their state. Route modules own HTTP adaptation. Lower application modules
receive only the capability they use and do not depend on Axum extractors or a
complete route state. Projection and event modules do not become alternate
writers for provider state.

## Sources of truth

| State | Owner |
| --- | --- |
| Codex conversations, turns, activity, and cwd | Codex app-server |
| Claude conversation history | Claude transcript files |
| Live Claude process and control requests | Claude process held by the Caffold runner |
| Grok sessions, history and approvals | Grok leader |
| Antigravity history and turns | Native SQLite trajectory |
| Antigravity input and permissions | Official ACP child held by its separate runner |
| Copilot session events, account policy and approvals | Copilot CLI through the SDK |
| Muse Code history, queued turns and pending approvals | Muse daemon and native session log |
| Goose conversation and active requests | Tagged Goose session and runner-held ACP child |
| Device registrations and token validity | Backend authentication store under the server data directory |
| Pending pairing keys | Backend memory |
| Bot membership, workspaces, board issues, schedules and registered preview ownership | Caffold Redb |
| Task membership, provider, stable navigator name, Section placement, composer state, Push subscriptions, and managed-worktree recovery | Caffold Redb |
| Notes, their directories, and the Tasks that created and last changed them | Caffold Redb |
| Current plan documents and checklist markers | Filesystem under the Task's effective working directory |
| Files, diffs, branches, commits, and worktree contents | Git and the filesystem |
| Tailscale connection, Serve mapping, and Tailnet address | Tailscale CLI and Serve configuration |
| Voice provider selection, saved API keys, and the Whisper model | Files under the Caffold data directory |
| Downloaded preset fonts and uploaded fonts | Files under the Caffold data directory |
| Which fonts a browser draws with | Browser/PWA |
| Which Tasks and Sections have a terminal, and each terminal's screen | Backend memory, until the backend exits |
| Languages and repositories with language servers turned on | Files under the Caffold data directory |
| Each running language server's state, progress, and process | Backend memory, until the backend exits |
| A terminal's shell and whatever it runs | The shell process on its PTY |
| Browser presentation, selection, and local Push identity | Browser/PWA |

Caffold does not persist provider transcripts, active-turn state, or derived
Git presentation as replacements for their owners. A cache, event, or browser
request may coordinate delivery but does not become canonical domain state.

## Process model

One Caffold backend serves one trusted host and one data directory.

Codex uses one persistent app-server daemon per user. Caffold ensures it is
available and connects through a disposable proxy child. Caffold owns and stops
the proxy, not the daemon.

Claude uses one Caffold runner per data directory and one `claude` child per
live session. The runner normally outlives backend replacement so active work
and pending approvals can be recovered. The [Claude startup check](agent-runtimes.md#claude-lifecycle)
replaces incompatible runners once. The runner also stops after its
bounded no-subscriber interval or an explicit restart. Claude's transcript
holds the history.

Grok retains sessions in its leader. Muse Code uses one disposable join
process per backend to reach the user's session daemon. Antigravity,
GitHub Copilot and Goose have separate Caffold runners. Each runner's
bounded journal retains unacknowledged output and the driver's opaque
checkpoint across backend replacement. See the
[runtime comparison](agent-runtimes.md#runtime-comparison) for recovery
and history ownership.

The browser can disconnect without stopping these runtimes. Task viewer, request,
and runtime leases determine which live subscriptions Caffold maintains, but
they do not redefine agent status.

Terminals have no runner. Each shell is a child of the backend on its own PTY,
read by a backend thread, and ends with the backend. A browser disconnecting
leaves the shell running; [Terminals](terminal.md) owns their lifetime.

Language servers have no runner either. Each is a child of the backend, sleeps
two hours after the last screen showing its repository closes, and ends with
the backend; [Language Servers](language-servers.md#lifetime) owns their
lifetime.

The backend also keeps one monitor thread outside its request threads, so it
still runs when every request thread is held up. When the request threads have
run no work for five seconds, it writes to the server log how long they have
been silent, how many files the process holds open against its limit, and
which HTTP requests are still waiting for their handlers. It writes that again
every minute while the stall lasts, and once more when work runs again. It
also writes one line for each HTTP request whose handler has gone a minute
without answering, once per request, so requests that pile up before a stall
leave a trail. A request's wait starts again each time its body delivers
bytes, so an upload still arriving is not waiting on its handler. The thread
ends with the backend.

On macOS, the first detected runtime stall starts `/usr/bin/sample` on a
separate thread to collect three seconds of this backend's thread stacks.
Starting capture precedes inspecting waiting requests, open files, and writing
the stall log. The sampling thread starts its helper before logging its result.
A busy request tracker is skipped during routine request checks. Only one
backend capture runs at a time; overlapping requests are skipped. The monitor
rearms after runtime work runs again. This detector observes delayed runtime
work, not whether HTTP answers.

The macOS menu-bar wrapper independently watches its own backend's local
`/api/health`, even while the menu is closed. It checks once a second, with a
0.8-second request deadline. Five seconds without a successful response starts
one three-second stack sample of the exact Process the wrapper launched. Its
private queue, HTTP session, and report files do not depend on backend locks,
Tokio, request tracking, or backend logging. A successful HTTP response rearms
collection. Servers the wrapper did not launch are not sampled or signaled.

`Restart Server` stops that observer, waits for any ongoing capture, and reuses
a successful report of the current incident or collects a report before sending
the backend its first shutdown signal. Failed captures are retried during
restart preparation. If termination fails and the owned backend remains alive,
the wrapper attaches a fresh observer. Quitting also collects evidence when
the server is not responding or a restart is pending; an ordinary healthy quit
skips collection.

Both collectors save under `diagnostics/stalls` in the backend data directory.
Backend reports use `stall-*.sample.txt`; wrapper reports use
`external-*.sample.txt` with a matching `.context.txt` containing the PID,
executable, reason, health failure, and helper output. Each collector retains
its own most recent ten captures. Helpers have a ten-second execution deadline;
the wrapper allows another two seconds for a killed helper to exit. A failed
capture records its error in the context and partial report when those files
are writable, then restart can proceed. Logging follows file capture. A report
can be incomplete if the backend exits during collection or the helper fails.

## Task and repository context

Caffold persists which agent runs each Task. Codex reports the working
directory from its own thread. For other agents the Task row records the
directory needed to reopen the conversation. For a managed worktree, the
ownership record supplies the active Task root for every driver.

Task Detail derives repository and worktree presentation live from that Task
context. The Active list marks a Task in a Caffold-managed worktree from its
ownership record alone; see
[Codex App Server](codex-app-server.md#active-navigator-projection-and-archived-pagination).
The navigator groups a main checkout and linked worktrees by their common Git
repository while each Task retains its actual worktree root for Integrated
Review, Git, and GitHub.

The optional current-plan projection also starts from the Task's actual cwd,
not a repository or managed-worktree fallback. It reads the exact
`.caffold/plans/current` pair directly from the filesystem and stores no plan
record in Redb. The user contract is defined in
[Product Workflows](../product/workflows.md#current-plan-documents); filesystem
invalidation and browser recovery are defined in
[Live Updates](live-updates.md#filesystem-watch).

An eligible Task can explicitly move its same conversation into a
Caffold-managed worktree. The ownership record permits bounded recovery,
archive removal, and restore only for paths Caffold created and verified. An
external worktree may be used as a cwd but is never adopted or removed from
path inference alone. See [Managed Worktree Lifecycle](worktree-lifecycle.md).
