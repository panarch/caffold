# Agent Runtimes

This document owns Caffold's implemented multi-agent boundary: why supported
agents keep separate native integrations, what the Task application shares,
and which state and lifecycle remain specific to Codex, Claude Code, Grok, Antigravity, GitHub Copilot, Muse Code, or Goose.

It is a current architecture description, not a plugin API or a compatibility
promise for agents Caffold does not drive.

## Design premise

Caffold treats a coding agent as a model and its harness together. The harness
owns tools, context assembly, permission semantics, session behavior, and the
way new capabilities are introduced. Replacing it with a Caffold-owned generic
loop would change the agent even if the model stayed the same.

The integration therefore follows four rules:

1. **Use the agent's native programmatic surface.** Codex is reached through
   app-server. Claude is reached through the Claude Code CLI's stream-json and
   control protocols. Grok is reached through the Grok CLI's leader and its
   stdio agent protocol. Antigravity and Goose each use their own ACP
   server. GitHub Copilot uses its official SDK with the installed CLI. Muse
   Code uses MSP through the shared session daemon.
2. **Do not copy state the agent already owns.** Codex threads remain in
   app-server; Claude conversations remain in Claude's transcript files; Grok
   sessions remain in the leader and its session files; Antigravity records
   remain in its native SQLite trajectory. Goose owns its native session.
   Copilot reads its own durable session events through the SDK. Muse Code
   keeps its sessions in the shared daemon and its native log.
3. **Share only verified product semantics.** Conversation, turns, activity,
   approvals, and Task operations have a Caffold vocabulary. Wire methods,
   payloads, models, and permission modes remain agent-specific.
4. **Make differences explicit.** The driver set is a closed Rust enum. A
   capability that one agent has and another lacks requires an explicit match
   arm at the use site instead of falling through a runtime default.

This gives every supported harness a first-class path without defining the
product by their lowest common subset.

## Boundary

```text
Browser / PWA
      |
Tasks application
      |
Caffold conversation, event, approval, and driver vocabulary
      |
      +-- Codex driver       -> app-server -> Codex daemon
      +-- Claude driver      -> runner -> Claude CLI
      +-- Grok driver        -> bridge -> Grok leader
      +-- Antigravity driver -> runner -> ACP child
      +-- Copilot driver     -> runner -> SDK adapter -> Copilot CLI
      +-- Muse driver        -> muse serve --join -> Muse session daemon
      +-- Goose driver       -> runner -> goose acp
```

`caffold/src/agent/` is the boundary. Its top-level conversation and approval
types are the smallest vocabulary the product actually renders. Each driver
translates its agent into that vocabulary at one edge; the Tasks application
and browser do not parse provider wire messages.

`caffold/src/agent/driver.rs` contains the closed `Driver` choice and the
operations Caffold has verified for every agent:

- validate and apply model, effort, speed, and permission choices;
- create, open, watch, and page a conversation;
- dispatch input, report whether steering is supported, and stop current work;
- archive, restore, and delete a conversation;
- report whether an archived conversation still exists; and
- report whether the agent is installed, as `AgentInstallation`.

Each driver initializes native conversations, cleans up unclaimed sessions,
and checks when a writer can release a checkout. The Task lifecycle protects the
source ID, rechecks ownership and commits the transfer. Task tools reserve
the worktree and persist names. Drivers handle native session names, rollback
and directory changes.

A prompt starts work, enters the agent's queue where supported, or steers
the running turn. A queued input carries its own identity until it starts. When the agent refuses a
steer because that turn has ended, or a start because a turn is already
running, the Tasks application reads the conversation once more and chooses
again. When the browser knows the running turn, it sends its ID as
`expectedTurnId`. The server checks it against the current turn before stopping
work. Codex, Grok, and Muse require a turn ID to interrupt. A stop with
`queuedTurnId` can cancel only an input still in the queue. If it has started,
the server refuses the cancellation and leaves the turn running.

Approval translation, readiness beyond installation, diagnostics, and
provider-specific controls remain in each driver where their meanings differ.
Shared HTTP routes ask the recorded driver and carry back options under the
agent's own identifiers.

`GET /api/agent/installations` lists every agent in a fixed order with its
display name and one installation state: `ready` with the version the
executable answered, `notInstalled`, or `unavailable` with the version when one
was read. Each driver checks the executable it would start for a Task and asks
it nothing else. Codex requires the official standalone installation and its
minimum version, Claude runs `claude` from `PATH`, Grok uses its executable
search, and Antigravity requires `agy` at its minimum version. The request
therefore starts no daemon, runner, leader, or ACP process and reads no
account. The macOS menu-bar app asks it each time its menu opens; each
agent's Settings report stays separate. `GET /api/agent/models` answers
whether its agent is installed: one that answered is, and for one that could
not be asked it runs the same check, so the model menu can leave out an agent
that is not installed.

## A Task belongs to one agent

The model list labels every model with the provider that offered it. Choosing a
model for a New Task therefore chooses Codex, Claude, Grok, Antigravity, GitHub Copilot, Muse Code, or Goose without guessing
from the model name. The managed Task row persists that provider before the Task
appears in the navigator.

The composer includes the current `taskId` when asking any agent for
`GET /api/agent/models`, `GET /api/agent/efforts` or
`GET /api/agent/permissions`. The server looks up
the Task and passes its ID only to the agent that owns it. Handoff candidates
offer the same choices as for a new Task. An unknown Task ID or a failed
lookup stops the request.

Each model's `effortStatus` describes its reasoning control. An `available`
model lists its `efforts` and can name one as `defaultEffort`. An `unsupported`
model has no adjustment. A `deferred` model needs a lookup with its
`provider` and exact `model` key. The efforts endpoint returns the resolved
fields for that model. A failed lookup leaves the choice unresolved.

An existing Task cannot change providers. Its conversation identifier,
history, cwd ownership, permission semantics, and process lifecycle all belong
to the agent that created it. Switching a Task in place would produce a new
conversation while presenting it as continuity, so Caffold refuses that model
instead of emulating it.

**Continue with another agent** creates a distinct Task and native conversation
at the current directory. The target agent uses recorded Task history to prepare
a concise situation summary, then waits for the next user request. The source
agent generates no summary and receives no inference prompt. The managed checkout
rules belong to [Worktree Lifecycle](worktree-lifecycle.md#continue-in-the-same-workspace).

Codex, Claude, Grok, Antigravity, GitHub Copilot, Muse Code, and Goose models may expose different effort levels, speeds,
and permission modes. The composer shows what the selected agent offers. A choice
travels back under the agent's own name, and the driver verifies it before a
conversation or turn is created. Caffold never invents a common permission
profile and does not silently substitute one agent's default for another's.

A model lists the speeds it offers beyond the ordinary one, each under its
agent's own name: Codex's service tiers such as `priority` and `ultrafast`, and
`fast` for Claude's fast mode, which Claude Code turns on and off without naming.
`default` is Caffold's name for the ordinary speed, and each driver decides what
its agent runs at for it. When starting a turn, an unsupported speed falls back to the ordinary one.
A direct speed selection must be on offer for the current model. Only Codex
and Claude offer extra speeds. Their drivers translate those choices.

One mode in every list is Caffold's own, **Caffold decides**, and it is the only
value the composer sends that a driver reads rather than passes on. Each driver
maps it to its own most-confirming mode before anything reaches its agent, so
the agent still only ever sees a mode it named itself. No agent can answer for
that mode, so reopening a conversation preserves the Task's saved
**Caffold decides** choice. The
modes an agent named are that agent's to report, and its answer is taken as it
arrives. What that mode does above the drivers belongs to
[Security and Approvals](security-and-approvals.md#reviewed-approvals).

## Archive and permanent deletion

Ordinary Archive is a Caffold membership operation with a provider-specific side effect.
Caffold asks Codex to archive its thread. Claude has no corresponding archive
state, so Caffold asks it to close any live session. Grok has none either:
Caffold asks the leader to close the session, which keeps its record, and the
Task's binding stays. For those three agents Caffold logs failures to acquire,
describe, or archive the conversation and continues with local safety checks.
An active turn blocks archive for every agent. Muse also blocks archive while
a background tool runs. Antigravity, Copilot, Muse, and Goose require confirmed closure
of their native writers before a worktree or local membership is removed.
When no canonical conversation was read, the response
uses the unavailable projection from Caffold's archived row rather than
inventing provider state.

Explicit discard of a managed checkout requires native closure before deleting
files. Codex may refuse an already archived thread, so the adapter confirms its
identity in the native Archived list before allowing a partial request to
continue. Other agents close their retained sessions. Failure to confirm
closure leaves the files untouched. See
[Explicit Discard And Archive](worktree-lifecycle.md#explicit-discard-and-archive).

Restoring remains provider-dependent: it reverses the Codex archive, while a
Claude restore makes the retained Task active again only when its transcript
still exists, and a Grok restore only when the session's directory is still
there under Grok's home. Antigravity requires its exact native binding and
conversation files to remain readable.

Every request about one Task refuses the same way when Caffold's record shows
the Task is not where the request needs it: an archived Task
answers 409 `task_archived`, an active Task asked to restore or delete as
archived answers 400 `task_not_archived`, and a Task Caffold has no record of
answers 404 `task_not_found`. Permanent deletion removes the record, so a
deleted Task reads as one Caffold never had. A request whose Task leaves the
list it needed while the request runs answers by where the Task is then. The
Task Detail live channel refuses with the same codes
([Live Updates](live-updates.md#task-channels)).

Permanent deletion ordinarily requires archive; verified broken managed
Tasks also allow [confirmed deletion](worktree-lifecycle.md#broken-task-deletion).
Deletion asks the recorded
driver to forget the conversation before Caffold deletes its own row. Codex
uses app-server thread deletion. Claude removes the exact transcript file and
the same-session directory beside it, including subagent conversations and
spilled tool output, after deriving and validating the path from the Task's
conversation ID and cwd. Grok closes and deletes every session the Task's
binding records — the current one and those a worktree move left behind — and
then removes the binding. Broken Task deletion retains that binding until
filesystem cleanup and Caffold's store commit finish, so a partial failure can
repeat native deletion. Failure to unlink this private reference after the
commit is logged without hiding the committed Task removal. The CLI keeps its
per-directory prompt history. Antigravity stops the writer, closes readers, and removes only the bound
native UUID's DB, WAL, SHM, metadata and brain directory; a partial failure
retains the binding for retry. None of these paths deletes a Git branch.

## Runtime comparison

| Boundary | Codex | Claude Code | Grok | Antigravity | GitHub Copilot | Muse Code | Goose |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Native surface | Experimental v2 app-server protocol | CLI stream-json plus bidirectional control protocol | Leader socket with stdio agent bridges speaking JSON-RPC in ACP's shape plus `_x.ai` extensions | Installed Antigravity CLI 1.5.23 or newer, through ACP | Official Rust SDK with the installed CLI | MSP over the installed CLI | Official `goose acp` and Goose metadata extensions |
| Long-lived process | User-global app-server daemon | One Caffold runner per data directory, with one `claude` child per live session | One `grok agent leader` Caffold starts on its own socket and leaves running | Dedicated Caffold runner, one ACP child per Task | One Caffold runner per server, one adapter and CLI per active Task | Shared Muse session daemon | One ACP child per Task under a dedicated runner |
| Caffold transport | Disposable proxy child and JSON-RPC/WebSocket connection | Recoverable stdio with a Claude driver checkpoint | One `grok agent … stdio` bridge child per backend, multiplexing every Grok session | Opaque recoverable stdio over Unix socket | Private versioned frames over the recovery protocol | One join process per backend | Recoverable stdio with a Goose checkpoint |
| Conversation history | App-server thread and paged turns | Claude-owned JSONL transcript read tolerantly by Caffold | Leader-owned session record, read in turn windows | Read-only native SQLite trajectory | Native persisted events, read through the SDK | Native session log via MSP | Read-only snapshot of the bound Goose session |
| Active-turn survival across backend replacement | The daemon owns the turn; a new proxy reconnects | The runner owns the child; a new backend reattaches and asks the session for current state | The leader owns the turn; a new bridge loads the session and reads the record for the turn's end | Same child and exact checkpoint/replay fence | Same adapter and CLI across the runner replay fence | Daemon retains the turn | Reattach to the same child and replay after the last checkpoint |
| Working directory | Reported and owned by the Codex thread | Persisted with the Caffold Task and supplied whenever the Claude session starts or resumes | Persisted with the Task; the driver's binding names the native session that runs there, and a worktree move forks the session | Same native UUID loaded at the destination between requests | CLI metadata and confirmed worktree moves | Verified roots on new turns | Task directory sent on new, fork and load |
| Caffold-served tools | Caffold-owned HTTP MCP config on thread start and resume | Task-bound HTTP MCP at `/api/claude/mcp` configured through stream-json | Caffold-owned HTTP MCP server declared on session start and load, bound to the Task before its session exists | Task-bound HTTP MCP at `/api/antigravity/mcp` | Task-bound HTTP MCP at `/api/copilot/mcp` | Session-scoped HTTP MCP | Task-bound HTTP MCP at `/api/goose/mcp` |
| Session instruction carrier | Caffold MCP `initialize` result `instructions` | Initialize `appendSystemPrompt` on fresh and resumed sessions | `_meta.rules` on a new session and the MCP `initialize` instructions on every load | Native system prompt append on new/load | Native system message append | Session developer prompt | MCP initialize instructions |
| Prompt pictures | A `localImage` input naming the uploaded file, which Codex opens | A base64 image block the driver reads from the uploaded file | An ACP image block the driver reads from the uploaded file | ACP image bytes from validated upload | File attachments using validated local paths | Inline image bytes, metadata on replay | Base64 ACP image blocks |
| Context usage | `thread/tokenUsage/updated`: the last model request's `totalTokens` against `modelContextWindow`, on every request and again when a thread is resumed | `get_context_usage` after every assistant message the agent streams outside a subagent, after every result, and when an existing conversation's session is opened: the last response's input, cached or not, against `maxTokens`, as Claude's own status line counts it | `_x.ai/session/info`: `context.used` against `context.total`, or the model list's window, on every load and after every turn | Native `usage_update`: `used` against `size`, including load and replay; last report restored for the same ACP child | `session.usage_info` occupancy and window, separately from model-call spending | `session/contextUsage` reports `usedTokens` and `windowTokens` independently of model spending | ACP `usage_update` |
| Agent commands | None listed to a client; Codex's slash commands belong to its terminal | `commands` in the answer to each `initialize`, kept for the session | `_meta.availableCommands` in the bridge's `initialize` answer for every session, replaced by a session's `available_commands_update` | None listed | None listed | None listed | `available_commands_update` after session creation, load, or fork |
| Readiness | Typed, blocking installation and app-server readiness | Diagnostic status; an attempted operation reports its own failure | Diagnostic status; an attempted operation reports its own failure | Installed CLI readiness, account and catalog observations in Settings | Executable version, GitHub account, SDK protocol and models | CLI and daemon versions, trust, account, models | CLI version plus configured native providers |
| Idle release | A thread subscription may be dropped when no viewer, request, or runtime lease remains | The session stays attached; detaching and immediately reattaching is not a free operation | The session stays loaded on the bridge; the leader is not asked to unload | Keeps the native child; observer can detach | Runner keeps the Task adapter when observers disconnect | Explicit session release | Retained while the runner holds the session |

The table describes ownership, not a feature score. Every driver supports the
implemented Task loop, but they reach it through different guarantees.

## Codex lifecycle

The official standalone Codex CLI supplies a persistent app-server daemon.
Caffold owns a disposable proxy connection, not the daemon or its active
turns. Replacing the backend replaces that proxy and resumes the managed
threads that still need observation.

App-server is the source of truth for the Codex conversation, thread and turn
status, approvals, history, cwd, and runtime events. Caffold keeps only its own
Task membership, navigator projection, composer settings, review state, and
managed-worktree recovery data.

Codex readiness is evaluated before agent operations because Caffold can
validate the supported standalone installation, daemon commands, running
version, authentication, and protocol initialization without creating a Task.
The resulting state gates only Codex surfaces. See
[Codex App Server](codex-app-server.md) for the complete transport,
subscription, readiness, and reconciliation contract.

## Claude lifecycle

Claude Code's programmatic surface is a CLI child over stdio rather than a
durable app-server daemon. Caffold supplies only the missing process-lifetime
layer: the bundled `caffold-runner` supervises child processes and
carries their frames unchanged over a Unix socket.

The backend's socket transport lives in `agent/runner.rs`. The Claude adapter
keeps its protocol-aware test double and maps transport failures to Claude
errors. The default instance retains `claude-runner.sock`; an explicit socket
in a different directory selects an independent runner and child-record owner.

The runner deliberately knows no Claude or Caffold product concepts. It does
not parse arguments or frames, answer approvals, choose models, or keep
conversation history. Those responsibilities stay in the Claude driver and the Claude CLI.
Its narrow contract lets the runner outlive a backend replacement without
having to evolve with every Claude message type.

One subscription carries events for every Claude session. Each child has a
bounded [output journal](../../runners/caffold/README.md#output-recovery).
The driver checkpoints the active input identity, unfinished blocks and tool
calls, background work, and accepted replies with the contiguous output it has
applied. Checkpoints remain in the runner's memory. They contain neither a
second conversation history nor the HTTP MCP configuration.

When the backend reconnects, the driver attaches to the listed incarnation
and applies the journal through its fixed replay fence before sending input.
Replaying a frame cannot run a tool, answer an approval or publish a second
turn completion. A fresh `initialize` response supplies current activity and
outstanding permissions and dialogs. The driver reconciles them with accepted
request IDs before enabling new work. A lost input receipt leaves the outcome
unknown. Caffold does not automatically resend that frame.

Caffold names each prompt and steering message it sends to Claude; the name
is the stdin frame's `uuid`. Claude files a prompt under that name as the
transcript row's `uuid` and a steering message it takes into the running turn
as the queued command's `source_uuid`, so the live turn and the transcript turn
share one identity. A prompt's turn opens, and the prompt request answers with
that identity, when the runner has accepted the frame. A user-role frame without tool results is
not drawn; the transcript reader applies the same rule to user rows. Prompt
echoes from sessions started with `--replay-user-messages` are such frames.

Claude sessions start with `--include-partial-messages`, so Claude sends each
text or thinking block in pieces before the finished frame that holds the whole
block, one finished frame per block. A text or thinking item is named by its
message's `id` and the block's place in that message: the pieces carry both, the
live reader takes the place from a finished block's pieces or else counts the
blocks of the message's finished frames, and the transcript reader counts them
across the message's rows, so all three give one block the same name, even on a
backend that took over partway through a message. A frame or row without a
message `id` is named by its `uuid`. The driver reports the block as written so
far under that name, in progress, once it holds words, and the finished frame
completes the same item. Pieces are shown only in a turn the session has settled
and never for a subagent, which leaves the first block of a turn taken up at
hello, or begun by Claude on its own, to show when it is finished. A stop
finishes a cut-off text block as a frame; a block Claude abandons gets no frame,
so it keeps the text its pieces left, and the transcript does not hold it.

Claude reports compacting its context only on the stream: a `status` frame says
`compacting`, and a later one clears the status with the compaction's result.
The driver draws that span as a context compaction, the item Codex's
compaction also produces, identified by the starting frame's `uuid`, and
finishes it as completed or failed when the status clears. A turn that ends
first closes it with the tool calls it left open. The transcript keeps the
summary a compaction leaves but no record of the compaction itself, so the item
exists only in a live journal and a history read does not bring it back.

Claude runs a prompt that starts with `/` as one of its own commands when it
names one: a built-in command or a skill. Each `initialize` answer lists them
with their descriptions and argument hints, and the driver keeps the latest
list for the session. The Composer's menu leaves out the commands that change
what Caffold keeps for the Task — `model`, `effort`, `fast`, `config`,
`auto-mode-setup`, `clear`, and `rename` — those Claude marks as for its
terminal only (`terminal_slash_commands`: `doctor`, `color`, `focus`, and
`reload-plugins`), and `__remote-workflow` and `workflow-launch-exec`, which run
only in sessions a server launched. A prompt that names one still reaches
Claude as written. Opening a session and registering a new Task read the list
the session holds; a new Task's hello is not waited on, so when its answer
arrives later the list is reported then. A command Claude runs without the
model answers as an ordinary assistant message.

A Claude child's exit ends its open turn: interrupted when Caffold asked the
session to end, failed otherwise. A runner lost under a session Caffold did not
ask to end leaves the session unreachable; no turn is ended.

Claude session activity and turn lifecycle are independent provider facts.
Each Claude child reports its moves between idle, working, and requiring action;
the same state is returned when a surviving child is initialized again. Caffold
projects that observation onto the Task's activity without creating,
identifying, or ending a turn; while a turn Caffold asked for on its own
account runs, such as a depth change, the Task reads as idle. Claude keeps
reporting working after a turn's result while a subagent it backgrounded still
runs, and does not report working again for a turn that begins meanwhile, so
a turn Caffold opens clears only an idle report. Codex status and turn lifecycle
retain their app-server-owned coupled path through the same shared Task state.
An initialize answer is only a current snapshot: until this backend sees a live
activity frame, it retains the turn-based fallback for a child that may have
survived from before activity events were enabled.

Claude moves its own transcript when it accepts a directory change. The
`set_cwd` response can precede the local turn's result or the session's
idle report. The driver waits for an outstanding local turn and any remaining
move activity to settle before it reports the new directory to the caller.

Background work is a third Claude fact beside activity and the turn ledger.
Claude sends the whole set of background tasks it has running, the commands and
subagents it sent to the background, each time that set changes and right
after every `initialize`, even when the set is empty. The driver reports
detachable background work while that set has entries. Caffold does not pair
`task_started` and `task_notification` frames to rebuild it. Every session
Caffold opens begins with `initialize`, so a backend taking up a surviving child
learns of work started before it. A child that exits has none. Codex, Grok, and Antigravity
report no background work, so their conversations never have any. The Task's
status chip shows it while the Task is otherwise idle.

Claude's turn ledger is written by Caffold's prompt and steering submissions,
Claude's result frames, the child's exit, and the transcript: when a
replacement takes up a session that is working or requiring action, and when
Claude begins a turn on its own. Claude says `init` as each turn begins, and a
turn that begins while Claude reports working, with no Caffold turn or depth
change open, is Claude's own. Claude files what such a turn answers as its
prompt before its first output in the turn, and Caffold takes the turn up
under that prompt once the
transcript shows it. A background task's report is filed carrying the id of
the task its `task_notification` frame named. A subagent can hand its result
back before that report arrives, as a message filed with the subagent's task
id, which Claude named in the `task_started` frame when the subagent went to
the background. Caffold ties the hand-back and the report to a turn each, so
when the turn taking the hand-back ends before the report joins it, the turn
the report then opens is taken up as well. Claude takes a steering message
into the running turn only at a tool call; when that turn ends on its own
first, Claude answers every such message in one turn of its own, filed as one
prompt under the name of the last. The stream showed those messages inside the
turn they were sent into, so Caffold drops them there and asks for that turn to
be read again from the transcript. A turn Claude begins that cannot be tied to
a background task or to steering messages this way stays off the ledger.

Claude runs what it has queued as soon as a turn stops: steering messages it
has not taken in, and background task reports. Caffold's stop therefore asks
Claude to cancel its queue along with the turn (`cancel_queued`), and Claude
answers with the steering messages it cancelled, by the names they were sent
under. Caffold drops them from the turn it drew them in, asks for that turn to
be read again once it has ended, and hands them back in the stop's answer as
they were sent. The stop also reaches Claude while it reports working with no
turn open, as when only a subagent it backgrounded is working: Caffold declares
no stop control for single background tasks, so Claude's interrupt ends its
background agents too. Deny and stop leaves the queue in place, because an
approval answer has no way to hand a cancelled message back.

When [Caffold's tools](#caffold-served-tools-and-worktrees) are ready, a prompt
can start a new turn while only a background subagent is working. If Claude
has started a turn of its own, Caffold waits for its name and steers the
prompt into it. A turn that cannot be named refuses new turns until its result.

The runner stops after ten minutes without a backend subscriber, ending its
children and removing its socket. An explicit Claude runtime restart does the
same immediately and then starts a fresh runner. Ended conversations remain
resumable from Claude's transcript when their Tasks are opened.

At startup, before scheduled work or reattachment, the Claude driver inspects
this installation's runner. It replaces a running version below `0.8.0` once
to start Claude sessions with recoverable output. The cutoff
is fixed. An absent runner stays stopped and newer runners keep their children.
This automatic restart interrupts active Claude turns, pending approvals and
background work. Finish that work before updating to avoid interruption.
No manual restart is required. Caffold checks the replacement version and logs
a failure without retrying the restart during the same startup or blocking
other providers.

The backend asks a one-off `claude` process for the model list the first time a
request needs it and keeps that answer. A successful explicit restart forgets
it, so the next request asks the binary installed now, under the account
signed in now; a composer receives that list the next time its model menu
opens.

Claude keeps its sign-in, settings, and conversations in one config
directory: `~/.claude`, or the directory `CLAUDE_CONFIG_DIR` names. **Settings
→ Claude** saves the directory new Tasks run under in the data directory's
`claude/settings.json`, as an absolute path with `~` expanded and no trailing
`/`, once `claude auth status` run under it reports a sign-in. Empty, or the
default however it is spelled, is Claude's default. A Claude Task records the
directory it was created under in `managed_tasks.claude_config_dir` and keeps
it, because Claude finds a conversation only in the directory it was written
in; a fork keeps its source's. The Task's sessions are started with that
`CLAUDE_CONFIG_DIR`, and its transcript is read and removed there. The
variable is passed only for a directory other than the default: whenever it is
set, Claude names the keychain item holding its sign-in after the variable's
text, so the default spelled out would look for a sign-in nobody made. The
runner is started without the backend's own `CLAUDE_CONFIG_DIR`, and every
one-off `claude` (`auth status`, usage, the model list) runs under the saved
directory, so an inherited value is never used. Saving another directory
forgets the model list, which belongs to the account it was asked under.

Caffold updates Claude Code only when a person confirms it in **Settings →
Claude**, and only a native installation: the `claude` on the backend's `PATH`
resolves, through its links, into `~/.local/share/claude/versions`, where
Claude's own installer keeps what it installed. The update report reads each
fact from its own source and names under `problems` why one is missing: the
installed version from `claude --version`, the channel from
`autoUpdatesChannel` in the saved directory's `settings.json` (`latest` when
unset), the newest release on that channel from
`downloads.claude.ai/claude-code-releases/<channel>`, and the version each open
session named in its `init` frame. An update is available when the newest
release is above the installed one or an open session runs another version.
Nothing is checked in the background.

An update runs `claude update` once under the saved directory, without a
terminal and for at most ten minutes. Its outcome is `claude --version` before
and after: a changed version is an update whatever the exit status, and an
unchanged one with a failed exit is a failure carrying the end of what Claude
wrote. When the version changed or an open session runs another version, the
update then restarts the runtime as the explicit restart does, so every session
next starts from the installed binary. Restart and update share one lock, and
either asked for while one runs is refused as `claude_runtime_busy` rather
than queued. Caffold never passes `--force`, runs
`claude install`, or changes the channel.

A newly created Claude Task legitimately has no transcript until its first
ordinary prompt materializes provider history. A backend replacement reattaches
to the runner's exact live session when that session survived. During the
automatic transport upgrade the driver keeps the old runner's live IDs in
memory. It reopens an active Claude Task with the same ID and no prompt only
if it was live, has no completed turn and still has no transcript. Written
conversations resume from their files. Without either proof of a live session
or a transcript, Claude history remains unavailable. This includes a manual
restart before the first prompt.

An accepted prompt's UUID anchors its unfinished turn even while the
transcript is being written. For work begun by Claude without a known input,
the driver uses Claude's activity and the transcript to take up the turn.
It checks the file again on Claude's next message or result. A result seen
during recovery closes the corresponding turn before inputs resume.
A listed exited child can still have unread output. Its final journal entry
confirms the end before the driver releases that incarnation.

New authenticating Claude starts pass through one backend-owned gate. Direct
measurement showed that two young CLI processes can refresh the same account
credential concurrently and cause the service to revoke the login. Caffold
therefore serializes and spaces new session and one-off authenticated starts.
Reattaching to an already running child is not counted as another start. The
runner remains transport-only and does not implement this account policy.

The runner's lower-level process, recovery, stale-child, and test contract is
documented in [caffold-runner](../../runners/caffold/README.md).

## Grok lifecycle

The Grok CLI's programmatic surface is its own leader: a long-lived process
that holds sessions and runs turns, reached over a Unix socket by stdio agent
bridges that speak a JSON-RPC protocol in ACP's shape with Grok's `_x.ai`
extensions. Caffold starts a leader of its own on `~/.grok/leader-caffold.sock`
when a Grok operation first needs one, attaches to that leader when it is
already listening, and keeps one bridge child per backend. The leader is Grok's
process: Caffold neither stops it nor drives the CLI's own leader, and it is
started in its own process group so that a signal to Caffold does not end it.

Caffold checks `grok --version` before launching a bridge. After ACP
initialization, `grok leader info` identifies the build serving Caffold's
socket. Both must be at least `1.0.98`. A bridge that reports a replacement
leader checks the socket again before accepting frames from that leader.

The leader owns sessions, turns, approvals, and the session record. A bridge
that dies mid-turn is an observation gap, not a failure: the turn finishes
under the leader, and the next load reads its end from the record. A replaced
leader, announced as `_x.ai/leader_reconnected`, ends the running prompt with
the leader's error and makes the session one to open again. A prompt Caffold
sent is never sent again on the Task's behalf.

Caffold names each session and turn it creates — a UUIDv7 Task identifier
sent as `session/new`'s `_meta.sessionId`, a turn identifier sent as
`session/prompt`'s `_meta.promptId` — and Grok keeps those names in its queue,
chunks, completion, and record. A Grok session does not change directory, so a
worktree move forks it. The driver-private binding file under
`<data dir>/grok/bindings/<task id>.json` records which native session the
Task runs on and where, which sessions it left behind, and how far a move has
got; it is Caffold's recovery data, never conversation state. The Task
application sees only the Task identifier.

Loading a session replays its record as notifications and takes up the
leader's pending permission requests under their original tool call identity.
Every frame names its session, and the bridge generation and the replay flag
keep a late or repeated report from changing the conversation. Activity is the
leader's word: a turn's end comes from `turn_completed` or the prompt's answer,
and whether the session is still working comes from the leader's session
summaries. History is read from the record in turn windows, and a turn Caffold
watched from its start keeps its live items.

The bridge's `initialize` answer lists, as `_meta.availableCommands`, the
commands a prompt that starts with `/` runs; every session starts with that
list each time it is loaded. Grok sends a session's own list, its skills and
workflows included, as `available_commands_update` once the session has run a
turn and again right after each load, and that list replaces it. The Composer's menu leaves out
`always-approve`, which switches the permission mode the Task keeps. Commands
the CLI runs only in its terminal, such as `/usage`, are not listed, and a
prompt naming one reaches the model as text. The leader reports a compaction
only when it ends, as `auto_compact_completed`. The driver draws it as a
completed context compaction in the turn, live and from the record. The record
writes the end of a compaction a person asked for before the `/compact` prompt
that asked, so a history read, which opens a turn at its prompt, does not show
that item.

Grok's model catalog and reasoning efforts are read from the leader and
applied with `session/set_config_option`. Grok fixes its native permission mode
at creation. The follow-up composer locks the permission selector. A Task
sending a prompt through MCP can switch between **Ask first** and **Caffold
decides** because both use Grok's Ask mode. The driver refuses a later turn
requesting a different native mode. It sends
`autoMode` for **Grok decides** and `yoloMode` for **Allow all** on `session/new`.
When loading an existing Task or its worktree copy, it restores both flags
from the Task's choice. The Task's saved choice carries across a Caffold
restart because the leader does not report that choice on load.

Settings runs `grok --version` to inspect the executable. It shows the leader
and bridge separately and queries the account through a leader that is already
listening.

## Antigravity lifecycle

Caffold discovers the installed `agy` CLI on PATH or at `~/.local/bin/agy`,
requires version 1.5.23 or newer, and checks the ACP initialization version and
protocol. It launches `agy acp --process-per-session`, which supports the
Task-bound HTTP MCP server. It uses the CLI's saved authentication and native
new/load/config/prompt/cancel methods. Settings status and model menu reads
do not install software, authenticate, or create native sessions.

A dedicated `caffold-runner` instance manages one ACP child per Task. It uses
the runner's opaque checkpoint and bounded output journal, including unacked
output while connected. A new backend validates the same child incarnation,
applies replay through the fixed fence, checkpoints its exact processed prefix,
and explicitly enters live delivery. Prompt and permission frames are never
automatically resent after an unknown enqueue result. Runner replacement loses
this memory and ends its children; reopening uses the retained native record.
The Settings runtime report reads that instance's socket without starting it,
distinguishing a missing listener from a failed inspection. Explicit restart
excludes session open/close and Settings refresh, closes held sessions and pending
approvals through the driver's normal close
boundary, and starts the installed runner binary. The driver discards its old
observers and display views and publishes native history. Google credentials,
bindings and native files remain. The accepted HTTP operation completes even if
the browser leaves; other providers' runner instances are independent.

The driver binding stores only Task UUID, native session UUID, cwd and the
Task-bound HTTP MCP header. Production leaves the CLI's storage defaults alone.
Persisted history comes from `~/.gemini/antigravity-cli/conversations/<uuid>.db`
through a read-only bundled SQLite transaction. Its reviewed protobuf reader,
covered by native fixtures including CLI 1.5.1, uses native execution IDs for turns
and trajectory UUID plus native step index for items, with separate thought
and message facets. Pagination covers whole turns.
Old standalone ACP data is neither migrated nor deleted. A Task whose exact
native record is absent is unavailable; opening it never creates a substitute
conversation. After upgrading this integration, use the existing runtime restart
to end children from the old executable and discard their incompatible checkpoints.

Fresh prompts return ordinary `StartedTurn` identities from a driver-owned
in-memory display conversation. ACP chunks, exact tool-call updates, permission
requests and prompt results update that view. Its initial native history page
is frozen; the native watcher does not merge another set of IDs into the live
interval. Reads through the same driver retain those display identities.

Backend replacement or explicit reconstruction discards the display view and
reads native history. Replayed ACP controls still address the same child and
RPC. When the replay leaves the prompt Caffold sent still running, the
reattached driver reads native history while frame delivery waits and opens a
display view on it, which replaces the Task's conversation: the prompt's
earlier work stays in its frozen native turn, and what follows arrives in a
continued turn with no prompt item of its own. Permission requests still
waiting are published again with the continued turn's identities. When the
prompt returns, the driver reads the native record once more; the frozen turn
takes the end the record gives it, without new items, and the record's total
usage replaces the running total. Until a display view opens, the native reader
publishes native changes, both items and lifecycle boundaries. No text, time,
position or alias map matches display IDs to native IDs. A display view retains
eight live turns or 300 items before rebuilding at the next prompt boundary; an
active turn is never truncated. Older pages remain in the native record.

Context reports belong to the native session, independently of that display.
The driver accepts valid `usage_update` counts during load, replay and live
delivery, retaining the latest pair in the same child's opaque checkpoint.
After opening or replacing the display it republishes that pair through the
ordinary context event. A fresh child inherits no context observation; absent
reports and unknown windows stay unknown. No timer or synthetic prompt queries
context, and cumulative token cost does not supply a context estimate.

The private Idle/Pending/Stopping input state tracks all pending prompt RPCs;
connection phases separately control availability. An active prompt accepts
steering through another `session/prompt` in the same native session. An earlier
RPC response settles only that request; the last response releases input.
Pending native permissions reject steering, including a permission that arrives
after Caffold checks admission. Caffold adds no queue or automatic resend.
Stop can precede SDK startup; CLI 1.5.1's observed early-cancel limitation makes
the driver wait for a native thought/tool update or permission callback before
enqueuing cancel. Workspace helper skills created by the native harness
remain ordinary files for Git review and archive checks.

Model, optional `thought_level`, and ordinary permission choices come from
native config options. Models without thought options expose no effort picker
and do not inherit the previous model's cached effort.
Changing the model precedes reading or applying that model's options. The old
catalog version is invalidated; legacy mode and effort values are not translated.
The explicit dangerous `bypassPermissions` choice launches the CLI with
`--dangerously-skip-permissions`. Entering or leaving bypass closes an idle child
and loads the same native UUID with the new argv. Ordinary modes use native
config; **Caffold decides** uses `default` without the bypass flag. The actual
launch flag stays in the same child's control checkpoint because native mode
still reports `default` under bypass.
A Settings entry or explicit Refresh opens one muted temporary session, reads
account authentication and model-specific choices without model prompts, then
closes its writer and deletes its exact files and binding. In parallel,
`agy usage --json` reads the structured quota report without opening a
conversation. Each operation reports its own errors. The backend owns this job
across browser navigation and excludes concurrent refresh and runtime restart.
Entry first reads status and starts one refresh only when the CLI is ready and
no refresh or runtime restart is running. Observing an existing job does not
start another refresh.

The driver converts reported remaining fractions into usage percentages for
five-hour and weekly windows. It skips buckets whose remaining fraction is
absent and reports a quota error if no windows remain. The browser lists the
reported windows and includes their reset times when available.

Between turns, a changed cwd closes and loads the same
native UUID in the destination before accepting input; it does not fork.
Session instructions use `_meta.antigravity.systemPrompt.append` on new/load,
with the first-Task naming instruction only on creation. The native structured
question tool is disabled; an unexpected reserved question request receives an
unsupported-method error directing normal chat, never a fabricated user answer.

Users sign in and out in the CLI. Caffold has no login/logout API, callback
handoff, authentication job or credential vault. Successful native new/load and
same-child recovery report account observations to Settings. The native
authentication-required error records a signed-out observation and directs the
user to the CLI; generic transport or protocol failures leave authentication
unknown or at its last observation. Refresh and Task startup never call
`authenticate` or request an OAuth flow.

## GitHub Copilot lifecycle

One Copilot runner serves every repository and worktree of a Caffold server. Each active Task has a separate adapter process running the official Rust SDK and an installed Copilot CLI child over stdio. The runner transports frames. The Copilot driver translates SDK notifications into session events and permission requests for the Task runtime. The CLI owns the GitHub sign-in, model, tools, permissions and native conversation.

Settings reports the executable passed to the SDK and reads its running CLI version and protocol. The menu probes the same path with `--no-auto-update --version`, matching the SDK's launch mode. A short-lived connection reads the signed-in account, model catalog and account allowances. One temporary session refreshes the plan and provider budgets and is deleted after the read. The driver joins authoritative GitHub budgets to the matching account allowance by its compatibility key. Runner polling uses the runner socket alone and leaves a stopped runner idle.

A confirmed runtime restart takes exclusive access to the Copilot runner. The driver asks each responsive writer to stop its active work and pending approvals before closing it, including writers that survived replacement of the backend. After closure it publishes the Task's idle state and reconciles its last turns from the native journal. A writer that cannot acknowledge Stop can still be closed. On resume the CLI reports any requests it retained. The replacement runner opens each Task's saved native session on demand. When a Task's adapter exits on its own, the Task's next request closes the runner's exited session and opens the saved native session in a new adapter. A lost connection to the runner does not close the session, because its adapter may still be working.

A private binding associates the Task with its native UUID, effective working directory and MCP header. The adapter subscribes before creating or resuming the session. A new session receives a name and must be saved and verified before Caffold accepts the first prompt. Caffold records the first submission attempt before sending. A lost receipt never triggers automatic resubmission.

The SDK's input receipt and recorded user message share a message ID. The delivered interaction selects its actual turn. Stop pauses queue draining and returns only follow-ups the CLI confirms it removed. During worktree isolation the adapter checks for pending steering before Git runs and confirms the native working directory before releasing queued input.

Copilot's managed human-approval requirement applies to the request wherever the backend first observes it. Caffold supplies the actual answer source to the SDK. A separate reader can page through the native journal without opening the writing session. Fork preview and creation resolve the same native session. When a Caffold Task owns the session, both read its live status and working directory. Creation locks that Task, verifies the native event boundary again and registers a separate binding for the child.

## Muse Code lifecycle

The installed `muse` executable and the running server must both be in the
1.x series at version 1.4.28 or newer. Installation discovery runs only
`muse --version`. The first request for models, status or a session joins
the user's existing daemon or starts `muse serve --listen --allow-workspace-trust`
if the native socket is unavailable. One disposable `muse serve --join`
client multiplexes JSON-RPC requests and notifications across Tasks.
Initialization requires a durable socket host and the experimental
`sessionMcp` capability. See [Muse approvals](security-and-approvals.md#muse-code-execution-approvals)
for the trust and permission checks.

Settings and the Task composer share the MSP `model/list` catalog. Each
row's `variants` gives the ordered reasoning levels and `defaultReasoningEffort`
selects the default. The driver validates the chosen level against that model
and sends it with `turn/start`.

For Meta, `settings/read` identifies the user's configured model. When the
daemon returns a bundled catalog, a short-lived `muse serve --no-session-log`
client with an explicit model waits for the provider catalog. This client
opens no sessions. If discovery fails, `muse exec --provider meta --list-models`
supplies IDs without reasoning levels, falling back to the configured ID.

The driver checks the session's `modelId` on creation and after `session/setModel` before
sending a prompt. A reopened Task uses the session's actual model, including
when an older binding stored `muse:default`.

A private binding under `muse-bindings/` records the Task and native session
IDs, working directory, MCP endpoint and header, tool definition digest,
applied options, whether input was attempted, and the native log's location.
On reopen, the native ID and canonical path must match the binding and the
log must be a regular file. Device numbers can change across mounts, so
reopening ignores the directory metadata stored in v1 bindings.

Muse 1.4.28 loads the original directory's MCP configuration even after
the session has moved. If the original workspace has been deleted, Caffold
creates an empty directory just for the Bot's `session/resume`. Both paths
must identify UUIDv7 directories directly under the managed `workspaces`
directory. Caffold removes only the empty directory it created. The original
files stay where they are. `turn/start` names the current workspace root.

A fresh Task reserves a UUID for `session/start`.
A fork records the different ID Muse returns after checking its parent and
command. Only an empty, never-submitted original session may be recreated
automatically.

`session/read` supplies history without opening a writing session. On
`session/resume` the driver folds the native snapshot, reconciles pending
requests and drains notifications received during the read. Even if the
first request is a prompt, the snapshot supplies the recent turns and the
cursor for older history. Complete items replace lower revisions. Deltas
append once per cursor to an open item.
A gap, lost connection or full recovery buffer invalidates that subscription.
Caffold restores MCP bindings for its active Tasks and reattaches running
sessions after backend replacement. Closing Caffold releases its join client.
The Muse daemon can outlive it.

The command ID makes the receipt and streamed user item one message. An
accepted queued turn keeps the ID Muse assigned and becomes active on launch.
Reclaim targets that queued ID with `turn/unqueue`. Steering and Stop target
an explicit running turn. A lost receipt triggers a read for that command
before Caffold reports an uncertain outcome. It never resends on timeout.

An idle session can still have a background tool. The driver checks
`task/list` and reports whether the work requires a live subscription.
The Task page receives separate flags for showing work and blocking archive.

For a completed command with partial output, the dialog asks for the full
text by Task and item ID. The driver resolves the output reference within
that session and checks each `item/readOutput` range before streaming its
bytes. The dialog keeps the preview available if the read fails.

Archive releases the session and preserves the binding. Permanent deletion
requires the released session's exact `sessions/YYYY/MM/DD/<id>/session.jsonl`
path. The driver captures the directory identity when deletion starts.
With the native session lock held, it verifies release, saves that identity
in the binding and moves the directory aside. A retry can finish removing
only that same directory. The original path must be absent and Muse must
report session not found before Caffold removes the Task. A failure to unlink
the private binding after that commit is logged and removal still reaches
the Task list. Muse maintains its shared index and retention policy independently.

## Goose lifecycle

Caffold runs the server user's `goose acp` through its own Caffold Runner.
The CLI must be at least 1.64.0. Discovery checks `PATH` and the user's
`.local/bin`. `CAFFOLD_GOOSE_BIN` selects an explicit executable. The server
and its runner need the same Goose profile, provider access and local model
endpoints. Configure credentials with Goose. Caffold neither imports them nor
changes the CLI's global provider, model or tool rules.

The first picker request reads defaults and the configured provider inventory
on a short ACP connection. It starts no Task. Settings refreshes stale entries
on entry. Manual refresh asks every eligible provider that supports refresh.
Only nonempty target lists go to `_goose/unstable/providers/inventory/refresh`.
An inventory entry says nothing about quota, entitlement or reachability.
Providers running another ACP agent or a delegated CLI are excluded.
`chatgpt_codex` runs through Goose and stays eligible.

An opaque key identifies a provider and model together. The default, extra
models selected on this server and the viewing Task's own model form the
picker list. The driver applies provider, model, native thinking effort and
permission mode in order between turns and checks the resulting options
before sending input.

For the active pair the Task's ACP session supplies the effort menu.
Listing the other pairs uses completed observations and marks the rest
`deferred`. Selecting one of these pairs asks Goose for `thinking_effort`
in a hidden, empty session. Its temporary profile starts with an empty
inherited environment, keyring disabled, no extensions, MCP servers or
prompts, and the thinking preference read from Goose when available.

The driver checks that the session reports the requested pair. Concurrent
lookups for that pair share the probe. The inventory retains successful
answers, including an absent or off-only control, until refresh. Each ACP
call has a 25-second timeout. A failed probe can be retried. For a stopped
Task the driver restores the saved `request_params.thinking_effort` when
the model still offers it. This choice stays local to that Task. The
Task's session validates any requested level before the prompt is sent.
When changing just the model on a running Task, the session supplies the
resulting level independently of cached previews. A saved pair missing
from the inventory remains visible as unavailable. Its levels remain
unresolved until it returns or the user chooses another model.

`Caffold decides` specifically selects `approve` and delegates the answer
to the configured reviewer. A native choice of `approve` leaves it to the user.

Goose stores the Caffold Task UUID in a tag on new sessions and in the
[Caffold MCP address on forks](#independent-conversation-forks). Before loading,
renaming, or deleting a session the driver checks the corresponding identifier in
the profile's `sessions/sessions.db`.
Goose can reuse IDs and omit empty sessions from the ACP list. A read-only
transaction projects visible messages in row order, groups steers with their
turn and matches tool results by call ID. It does not load the session.
The driver restores reasoning from visible assistant `thinking` blocks.
Successful `write` and `edit` calls from Goose's developer extension show
the affected paths. A local `read_image` source opens the current file.
The tool result keeps the image media type without copying image bytes.

Goose 1.64 reports compaction through status messages on
`_goose/unstable/session/update`. Caffold tracks progress and the notice
that Goose archived earlier messages in the live turn. The native ledger
omits these notifications, so reopening the history can show the command
and reply without a compaction entry. Standard ACP usage updates continue
to supply the context gauge.

The reader depends on the 1.64 schema. A schema or ownership mismatch blocks
access. When the current model leaves the catalog, the driver keeps it in
the Task's list marked unavailable and rejects prompts using it. A prompt
with a valid replacement can resume the conversation on that model.
The driver checks the loaded pair before sending the prompt. If Goose cannot
load that pair, the original provider may need to be restored.

Caffold sends the initial Task name, the new fork's name, and later name
changes made through MCP to `_goose/unstable/session/rename`. Goose records
each as a user-provided name. Reopening a Task leaves the name alone.

Goose reports the commands for the session's working directory through
`available_commands_update`. Each list replaces the previous one, including
when empty. The same child keeps its menu across a backend restart. A new
child supplies its own list. The Composer omits `clear` because it clears the
conversation history. Caffold passes a manually typed command through as written.

The runner retains the child, outstanding prompt and permission RPCs across a
backend restart. Each accepted frame checkpoints control state and the replay
boundary. A live run ID authorizes steer. A new child gets an explicit load
with the bound cwd, original model and signed HTTP MCP setup. Goose may resume
work on load. Old approval IDs cannot answer the new child. Caffold does not
reissue uncertain tool calls. Archive releases the writer and keeps the
binding. Caffold manages archive and restore without changing Goose's archive
flag. Permanent removal asks Goose to delete the verified session.

## Conversation and event ownership

Caffold's normalized conversation is a projection, not a second transcript.
It contains only what the interface and Task lifecycle consume:

- user and agent messages, with any requests an agent offers for the person to
  send next;
- reasoning;
- tool calls, and other work the agent names;
- the agent compacting its context;
- the agent waiting for a time it chose;
- commands, output, and changed paths;
- turn and conversation status;
- token usage where the agent reports it;
- how full the model's context is, in the agent's own count, when it names both
  the count and the window;
- the commands the agent runs from a prompt that starts with `/`, as it lists
  them; and
- approvals under a Caffold identity paired privately with the provider
  request that must be answered.

A tool call carries the agent's own name for the tool, the MCP server only
when the agent reports it apart from that name, the input as the agent gave
it, and what came back in the order the agent reported it: text as text,
anything else as the JSON it arrived in, and a picture, document, sound, or
resource's bytes only as the kind they were. A call that looked at an image
file also carries the file's path as the agent reported it. A context
compaction carries only how far it got, the one thing every agent that
reports one says about it. A
wait carries the time the agent asked for and, once it ends, the time it
lasted between the start and end the agent recorded; that is shorter when the
wait was cut short, and unknown when the agent recorded no times. Any other
work that is not a call to a tool is other work, which carries only the agent's
name for it.

### Provider evidence

The Codex driver translates app-server threads, items, notifications, and
server requests. The Claude driver translates stream frames and transcript
content blocks. The Grok driver translates session updates — live, replayed,
and stored — and `_x.ai` notifications; a frame marked as a replay is not a
new event. Antigravity translates conversation updates inside its live display
view and native trajectory steps when reconstructing persisted history; session
observations such as context are independent of display ownership.
Codex reports an MCP or dynamic tool call with its arguments, result, and
duration, and an MCP call with its server. It reports a web search with its
query, its action (a search, opening a page, or finding text in one), and the
results it found, but no duration; Caffold shows it as a `web_search` call
with the query and action as input and each result as JSON. It reports an
`imageView` item with only the path of the image the agent looked at, and
only for a view that succeeded: a failed view leaves no item, and the picture
the agent was given is in neither the item nor the thread's history. Caffold
shows it as a `view_image` call with the path as its input and as the image
it looked at; one without a path is other work. A
`contextCompaction` item is a context compaction, in progress when it starts and
completed when it ends. A `sleep` item is a wait: its `durationMs` is the time
asked for, and its `startedAtMs` and `completedAtMs` are when it ran. New input
ends a sleep early without saying so, and a sleep in a turn that is interrupted
never completes and is missing from the thread's history once the turn ends.
Items recorded before Codex kept those times carry none. A
sleep without `durationMs`, like its other item kinds, is other work. No other
driver produces a wait.
Claude names an MCP tool after its server and reports no server apart
from it. Its `Read` of an image file returns the picture and nothing else, and
once that succeeds the call carries the `file_path` it was given as the image
it looked at. Grok reports an MCP call's server once the call ends, and a call's
result arrives with its raw output; content sent before that describes the
call. Antigravity reports a tool's `name` and `rawInput`. For `call_mcp_tool`,
Caffold shows the nested server, tool name and arguments supplied by ACP or
the generic native step. CLI 1.5.19 and newer
also send `rawOutput` text for successful MCP calls and `read_file`, which
Caffold shows in the live turn. When the CLI omits the output, the native
record supplies the result on reconstruction. A native MCP step can also
identify the server. Command updates can carry `rawOutput.output` and
`exit_code`. The native record keeps the arguments of every step that records
a tool call, including CLI 1.5.1's generic tool steps and their text results.
Older native step kinds retain MCP text, viewed file content and errors.
A step that records no tool call is other work.
Antigravity reports no compaction Caffold can read: its CLI names a checkpoint
step, but what that step holds is not known, so none is drawn. Copilot reports
a compaction's start and end, live and in its journal, as
`session.compaction_start` and `session.compaction_complete`. They are one
context compaction only through the `compactionAttemptId` both carry. A
compaction can end in a later turn than the one it began in, and its end
finishes it where it began. An end whose `success` is false failed, and an event
without an attempt could never be ended, so it is not drawn.
A Claude `thinking` block that carries text is the agent's
progress note between tool calls and reads as an agent message; an empty one
reads as reasoning with nothing to show. A file citation that Codex's document
skills write into an agent message, `:codex-file-citation{path="…" …}`, reads
as a Markdown link to the cited file under its file name, so it opens in
Integrated Review like any link to a local file; its other attributes, such as
purpose and page, are dropped. A citation inside code, or one without a path
closed on its own line, stays as written. The same skills end an answer with
suggested next requests, one per line as
`- :codex-followup[Short action]{prompt="…"}`; a line holding one whole
suggestion outside code leaves the message text and becomes one of the
message's suggested prompts, its short name and its `prompt` as written, while
the syntax inside a sentence stays in the text. Claude and Grok can each
suggest a next prompt only when a client asks for it, which Caffold does not,
so their messages carry none. Unknown optional events may be ignored or
presented as other work; missing load-bearing fields fail
explicitly. The provider's raw protocol does not escape into Task or frontend
state.

Provider history and live observation do not own the same facts. Codex
app-server turn history and Claude transcript history own causal order for a
turn Caffold did not watch from its boundary. A live `turn_started` is evidence
that Caffold watched the turn from its boundary only while that observation
remains continuous; that one live journal then owns the turn's item set and
direct observation times. A provider connection loss or dropped-report gap
withdraws the completeness claim without deleting reports already observed,
so history becomes the baseline again. A Claude turn whose steering messages
Claude answered in a later turn of its own, or a stop cancelled, loses that
claim the same way.
Caffold does not mix a second history projection into a continuous journal,
because some providers expose history-local item ids that cannot be equated
with their live ids.

Within either source, repeated reports under one exact item identity update one
item. Submission observation and provider identity remain separate: the
browser may place an optimistic prompt for an identified submission, but only
the exact identity returned by the adapter hands that prompt off to the
projection. Dispatched input supplies no such identity and creates no
optimistic conversation entry. The identified handoff adopts the confirmed backend position immediately,
including when an answer arrived before the prompt response. For a turn read
from history first, a live report joins under its exact identity: it updates the
item that identity already names, or adds a new item that continues the turn.
A later history read that still lists the turn as running and leaves such a
live or accepted report unlisted makes the turn's membership unresolved. A read
that lists the turn as ended is its baseline instead: it replaces every such
report accepted before the read began, and any other such report keeps
membership unresolved. Content, proximity, and arrival order are never
substitutes for that identity.

This contract includes a Task's first message. Task creation commits only the
empty conversation and local membership; it carries title-source metadata but
does not create a submitted item. The later ordinary prompt boundary supplies
the adapter-owned display identity. Task creation metadata does not
supply that message's observation or turn time.

An item-level provider timestamp, such as a Claude transcript row timestamp,
crosses as `observedMs` without taking ownership of causal order. When history
supplies item order but no item time, `position.anchorMs` places the group and
`position.index` preserves provider order within it while `observedMs` is
`null`; neither position field is an individual event time, so the interface
must not print the turn anchor as every item's timestamp.

### Backend reconciliation

`TaskEvents` owns one retained conversation projection. `TaskSessions` retains
turn lifecycle metadata and coordinates provider reads; it does not keep a
second long-lived copy of turn items. A full `Turn` comes from a history read.
Start and end reports carry only `TurnState`; named items carried by a provider
notification become separate item updates. A partial completion report cannot
replace the turn's item membership. Provider-specific inclusion flags remain
inside that provider's adapter. `TaskSessions` also keeps the latest context
usage the driver reported, in memory only, and serves it with Task Detail until
the driver reports a different count. A restarted backend receives the native
observation through its provider's opening or recovery path.

The projection records provider history, live lifecycle observations, accepted
submissions, and local projections with explicit roles. It reconciles a history
read when that read is accepted, under the same owner as live publication.
Session causality protects exact-identity live updates accepted after the read
began. A turn observed continuously from its start retains its live item set
and stable positions even if a history read uses different IDs. A turn first
reported live and only then read, such as one that outlived a backend restart,
takes the read's positions; a record the read does not list keeps the order it
was observed in, and an approval question goes right after the tool call it
names. Unmatched IDs
from a partial attachment or recovered source remain distinct. Their contents,
timestamps, or proximity cannot authorize a guessed match.

Retention is by whole turn. While Caffold keeps a Task's subscription, the Task
protects its latest turn and the newest retained turns with items that fill a
current-page answer, through the one that completes `TASK_DETAIL_EVENT_LIMIT`
history events. It also protects one historical
continuation selected by the most recently requested successful older-page read.
A failed request retains the previous selection; a late response cannot change
the selection after a newer request. When the total exceeds 300 distinct
conversation items, least recently used, unprotected completed turns are evicted
whole. Updates to the same item do not add to the count. Protected turns may
exceed the budget. Unprotected empty completed turns are discarded after the
response and continuation have been captured. This is an item retention policy,
not a byte bound, prefetch target, or limit on the browser's retained pages.
Letting an idle subscription go
([Codex App Server](codex-app-server.md#thread-subscription-lifecycle)), which
Caffold does for Claude, Grok, and Antigravity sessions too without asking their agents to
detach, discards the Task's latest-turns page in `TaskSessions` and its
retained turns, items, and generated pictures in `TaskEvents`. The conversation
record, composer settings, session revision, and context usage remain, so the
next open reads the latest page from the agent again.

A provider generation change or confirmed observation gap withdraws history
validity and rejects pending reads from that observation lifetime. Retained
reports may still be displayed without claiming complete membership. The next
history read that lists a turn decides its membership again under the rules in
[Provider evidence](#provider-evidence); Caffold-owned records such as
approval questions are never listed and do not keep a turn unresolved. An ID
mismatch, capacity threshold, cache miss, compaction, or individual page failure
does not establish an observation gap. Browser reconnection while the provider
subscription continues reuses the same projection. Cache maintenance does not
clear browser history or initiate provider reads. Older-page requests from
scrolling or bounded gap recovery
read on a cache miss; concurrent readers of the same native page share one
in-flight operation, keyed by Task, provider generation, observation epoch,
native cursor, and page limit. Browser slice offsets share that operation;
cancelling one HTTP consumer does not cancel it for other readers. Completed
results return to the existing cache policy rather than a second permanent
history store. An observation change rejects the old result; an
uninterpretable continuation fails that request rather
than restarting a traversal. Limited recovery may leave unmatched display items
or delay their reconciliation instead of repeatedly reading the provider.

### Projection publication

Every accepted Task-event delta receives a process-local, per-Task
`eventRevision` when it enters the conversation projection. A Detail snapshot
captures the retained observations and a watermark that covers them in the
same backend owner. This publication sequence is independent of the Task
session `revision` used to arbitrate canonical reads and Task metadata. It
establishes whether an independently delivered conversation record is covered
within the exact identity or membership extent that declared it. Task metadata
revisions and publication revisions outside that extent do not reject it. This
sequence is not item identity, provider causality,
conversation position, or time.

Every Detail answer declares the extent of the projection it owns as an
inclusive backend position range, `eventsRange`, or declares none. A
current page with established membership owns its first history event onward.
When Caffold keeps only the newest `TASK_DETAIL_EVENT_LIMIT` events, the
extent starts at the first kept event. Repeated turn boundaries and prompts
before that position supply context without widening the extent. An older
page owns only the span of history it returns.

The cache publishes each event with the same `scope` in Detail and live
deltas. Events with `history` scope supply the positions for the page limit,
extent and cursor. A turnless observation or a Caffold-owned projection has
`identity` scope. This includes thread status, diff updates and approval
requests and outcomes. An approval can name a turn for placement while its
contents still update by exact identity. These records can precede unread
turns or fall inside a later page. A page cannot delete them by omission.
An answer carrying only these updates declares no extent.

Detail selects the history window before merging independent records in
display order. The current answer also includes the runtime's pending
requests, preserving the position of each matching request. Older windows
carry local records from their turns without adding unrelated pending cards.
A conversation replacement invalidates both scopes at its reset revision.

A `historyLoading` answer, retained evidence after an observation gap, or a page
with unresolved source membership declares no extent. Such an answer owns the
exact identities it contains and cannot prove that an absent, previously
readable item was deleted.

The agent still owns the meaning of a permission. Caffold owns the human answer
vocabulary—allow, allow for session, allow always, deny, cancel, and deny and stop—and each driver offers
only decisions its agent can carry out. See
[Security and Approvals](security-and-approvals.md) for the exact mappings.

## Session instructions

Caffold owns one provider-neutral instruction that every managed agent session
receives, in three paragraphs.

The first describes the optional
[current plan document pair](../product/workflows.md#current-plan-documents).
It tells an agent when and how to maintain the two ordinary Markdown files but
does not require every Task to create them. Filesystem content remains the
source of truth; the shared agent vocabulary has no plan entity, lifecycle, or
progress writer.

The second tells an agent to point the person at a Note with a Markdown link
whose text is the Note's name and whose target is its path, `/notes/<noteId>`,
or `/notes/<noteId>?beside=<otherNoteId>` for two Notes side by side, with no
scheme or host. The agent cannot know which address the person reaches Caffold
at, and Caffold's rendered Markdown opens such a link in place
([Notes](frontend.md#notes)) but leaves a bare path as text. The Notes tools'
descriptions and answers carry no links.

The third tells an agent how to end a turn that a `task-prompt`,
`task-turn-event`, or `schedule-prompt` started once the work it needs is done,
including any reply to its sender, and nothing is left for the person: its
whole final response is exactly `[ACK]`. It answers normally when the person
wrote during the turn, or when it has an important result, a failure, or a
request for approval or a decision. [Conversation](frontend.md#conversation)
can fold a single acknowledged prompt. [Web Push](web-push-notifications.md#delivery-path)
and the [unseen state](live-updates.md#task-channels) use the final answer alone
to recognize an acknowledgement.

Each driver carries that same text through its native initialization
boundary. Codex returns it as the Caffold MCP server's `instructions` on MCP
initialization for thread start and resume. This leaves the project's Codex
`developer_instructions` and Caffold's separately recorded first-turn naming policy
unchanged. Claude receives `appendSystemPrompt` at initialization. The driver
adds first-turn naming instructions only for a fresh conversation and includes
guidance on uncertain tool outcomes. Claude's HTTP initialization omits the
instructions to avoid sending them twice. Grok
receives it as `_meta.rules` when a session is created, with the one-time
naming instructions appended for a new Task, and as the Caffold MCP server's
`instructions` on every load. Antigravity carries it on native new/load as
described in its lifecycle above.

No driver enables a native Plan or collaboration mode, translates native
plan events, or exposes structured clarification questions for the plan
convention.
Planning decisions remain normal conversation, and the browser projects only
the filesystem pair. Provider-specific transport tests verify both fresh and
resume carriers without promoting their wire fields into the Tasks
application.

## Caffold-served tools and worktrees

Caffold exposes Task naming, agent settings, managed-worktree isolation,
cross-Task operations, user notifications, recorded history, previews, and Notes through
each agent's native extension point.

- Codex receives Caffold's authenticated HTTP MCP server at `/api/codex/mcp`
  when a thread starts or resumes. A loaded thread can keep its earlier MCP
  client across proxy connections. The
  [Codex subscription lifecycle](codex-app-server.md#thread-subscription-lifecycle)
  describes how Caffold detects that client's catalog and renews a stale
  subscription before an idle prompt.
- Claude receives `/api/claude/mcp` through `mcp_set_servers` on the private
  stream-json channel. Before starting a turn the driver reads `mcp_status`.
  Caffold reuses a connected server only when its endpoint, current Task
  binding and role-specific tool names match. A fresh, resumed or reattached
  child needs a new binding even if the tool names match.

  An idle Claude session can refresh its tools while background commands run
  if its latest `background_tasks_changed` list identifies every task as
  `local_bash` (including Monitor commands). Other or unknown background work
  blocks replacement. The runner checkpoint records only whether work remains,
  so the driver needs Claude's list after reattachment to recognize commands.
  Caffold checks per-server errors and verifies the connection after registration.
  If a command opens a report turn during registration, Caffold keeps the
  verified binding and checks which turn should receive the prompt. Steering
  uses the existing connection. If preparation fails or exceeds 30 seconds,
  the prompt stays unsent.
- Grok receives Caffold's authenticated HTTP MCP server at `/api/grok/mcp`,
  declared on session start and load with a header bound to the Task before
  the session exists; the binding stays bound while the session is open. The
  address serves Caffold's tools and no resources.
- Antigravity receives `/api/antigravity/mcp` with its Task-bound header on
  native session new/load. The child keeps the list it loaded, and the
  runner's checkpoint records a hash of that list.
- GitHub Copilot receives `/api/copilot/mcp` with its Task-bound header when
  the SDK creates or resumes the session. The SDK's
  `session.mcp.restartServer` reconnects it, and the session lists the tools
  again.
- Muse Code receives `/api/muse/mcp` as a required server named `task_tools`.
  Muse caches HTTP tools while the session is loaded. When the stored catalog
  has changed, Caffold rejoins a loaded session with its existing configuration
  until the next idle prompt. MSP reserves `mcpServer/reconnect` for
  forfeited stdio servers. To refresh HTTP tools, Caffold sends
  `session/leave` for that session, waits for a matching
  `session/leaveCompleted` with outcome `released`, then resumes the same
  session with its Task binding. The daemon and other sessions stay running.
  The driver checks connectivity before each turn. After a reload it also
  requests `includeTools` in `mcpServer/readInventory` and checks the names
  against the served catalog before recording the session's server name
  and the digest of the full tool definitions.
- Goose receives `/api/goose/mcp` on new, fork and load. The driver requires
  a successful Caffold extension result.

After a backend update, Grok lists tools again on reattachment. The other
drivers check for stale tools at the next idle prompt. Codex checks the
catalog of the loaded thread. Claude and Copilot refresh sessions that were
already running at attachment. Antigravity, Muse and Goose compare their stored
digest with the current catalog. Antigravity reloads its native session in a
fresh child process.

For Muse, active turns, background work and system errors defer the refresh.
Another Muse client can also prevent release. If the existing tools remain
usable, Caffold sends the prompt with those tools and retries the refresh
at the next idle prompt. If Muse releases the session but cannot resume it,
Caffold reports a failed submission and leaves retrying to the caller.

The seven HTTP addresses share a request handler, base tool definitions, and
installation-local signing key. Each address uses its own bindings. Codex
bindings also support a temporary session while the native thread starts or
reattaches. Caffold opens the key on first use for a signed session.

Claude has a 60-second tool timeout on this server. A timeout or disconnect
can arrive after a change or a message has already been accepted. Caffold
leaves the decision to check the outcome to the caller. It never resubmits
a tool call on reconnect. Application errors use an HTTP 200 MCP error result.
Claude can repeat a call after HTTP 404. Its session uses no provisional
404 response. Reconnecting refreshes the CLI catalog, but Claude can retain
an earlier schema in a conversation's system prompt snapshot. A running
child's explicit tool grants also remain the ones it started with.

For Tasks, all seven agent tool catalogs use the base names `rename_current_task`,
`isolate_current_task`, `read_current_task_name`, `read_current_task_agent_settings`, and
`read_task_history`. Claude qualifies them as `mcp__caffold__...`, Grok as
`caffold__...` and Muse as `mcp__task_tools__...`. Codex presents the base
names directly.

All seven catalogs also offer three browser tools. The transport supplies the
calling Task's identity.

| Tool | Contract |
| --- | --- |
| `get_browser_setup` | Returns the Task's CLI working directory, session, browser view path, host readiness, rules and profiles. With a saved `profileId`, connects this Task to that profile and opens its own first tab. |
| `save_browser_profile` | Registers a profile's name and purpose. Its ID preserves the Chrome data directory across renames and browser restarts. |
| `request_browser_secret` | Verifies the selected tab, exact origin and password fields or fixed keypad. Returns a request ID and Task link. The agent can end its turn after posting the link. |

Agents use Playwright CLI for navigation, viewport changes, tab selection and
normal input. A temporary session opens its own browser. Tasks using the same
profile attach separate CLI sessions to one Chrome or Chromium process. Each
Task selects its own tab. The browser view follows that selection. Closing the
selected tab moves the CLI to a neighboring one, which can belong to another
Task, so the setup asks an agent that no longer needs the browser to close its
own tabs and detach. Chrome owns the site's cookies and storage. Caffold stores
launch settings and profile metadata under `browser-use`.

The CLI applies its default idle timeout to the session that opened the shared
browser. Commands in attached Task sessions do not reset that timer. If the
browser closes, the agent can call `get_browser_setup` with the same profile
ID to reopen it.

When a [password request](security-and-approvals.md#browser-viewing-and-password-requests)
ends, the Task runtime submits one English `browser-secret-result` prompt with
the request ID and outcome. The regular submission path steers an open turn or
starts the next turn. The browser view distinguishes a rejection from an
unconfirmed delivery. The conversation displays a localized status and keeps
the original English prompt in message details.

On its own HTTP endpoint, the Antigravity driver sets
`_meta["antigravity/alwaysLoad"]` to `true` for `rename_current_task` and
`isolate_current_task`. Their schemas are available for first-turn naming and
requested worktree isolation. Antigravity CLI 1.5.26 and newer load the other
Caffold tools on demand through `call_mcp_tool`. Versions 1.5.23 through
1.5.25 use their default eager loading. Claude's HTTP catalog selects the
same two tools with `_meta["anthropic/alwaysLoad"]`. Bot discovery preserves
that hint on `rename_current_bot` and removes the isolation tool.

`read_current_task_name` takes no arguments and answers with the Task's display
name from Caffold Redb, the name the Task list shows. The answer is the same
whichever agent asks, and no agent is consulted for it.

`read_current_task_agent_settings` takes no arguments either. It answers with the
JSON object `{agent, model, reasoningEffort, speed, permissionMode}`: `agent`
is the Task's recorded agent, and the rest are the Task's composer settings in
Caffold Redb. A confirmed selection or a successfully started non-steering
turn updates this record
([Active Navigator Projection](codex-app-server.md#active-navigator-projection-and-archived-pagination)).
Each value is the choice as recorded, under the agent's own name for it except
Caffold's own `caffold:decides` permission mode and `default` speed, so a
Claude model can be an alias such as `opus`; `null` means Caffold holds no
record of that setting. A Bot reads its own record through
`read_current_bot_agent_settings`. Neither tool contacts the agent.

`PATCH /api/tasks/{task_id}/settings` takes one `change`, for example
`{"change":{"effort":"low"}}`. For a Bot, include `bot` with its `botId` and
`workspaceId` and use the workspace list's conversation `taskId` in the URL.
The response contains `revision` and `settings`. Prompt submission separately
checks the Composer's `expected` settings when supplied.

The Composer and the two MCP settings tools hold the same Task reservation
as a prompt. They apply the choice to the current settings of an open, idle
session. An active turn, background work or pending approval blocks the
change. The driver checks support and confirms the selection before Caffold
updates the Task row and publishes the revised settings to open views.
Changing models can also change effort and speed. Errors stop processing
without retry or compensation. An external session can therefore differ
from the saved defaults after a failure.

Codex checks a settings notification. Claude uses control requests including
`apply_flag_settings` and `get_settings` for effort and speed. Copilot checks
adapter support before changing the session. Grok, Antigravity and Goose use
ACP configuration options. Antigravity can reopen the same conversation to
change a launch permission. Goose verifies the provider and model together.
Muse checks its session after a model change and observes
`session/reasoningEffortChanged` for session effort. No driver starts a turn
for this operation.

### Bot conversations

A Bot uses the same agent and turn submission path as a Task. Its role is
known before the first tool discovery and restored from `managed_bots` on
startup. All HTTP MCP endpoints expose `rename_current_bot`, `read_current_bot_name`
and `read_current_bot_agent_settings` for the caller. The settings include
`botId`. The role check also applies to direct calls. A Bot cannot isolate its
working directory. Shared tools keep their existing names and loading hints.

On its first turn a Bot chooses a name with a leading emoji unless the user
specified a name. On startup and resume the Bot is instructed to consult
relevant Caffold Notes. Every top-level directory named exactly `Bots` is
shared memory. Bots can create, merge, reorganize and delete entries there
without waiting for a save request. They keep the records readable and reread
on version conflicts. Edits elsewhere or moves across that boundary need an
explicit user request. These are agent instructions. The existing Notes tools
and their version checks still perform the operations.

The Bot role instructions describe `files/` under the shared workspace directory
as the folder users can browse. The Bot chooses which uploads and outputs to
keep there, creates folders as needed and decides whether to move or copy
files according to the user's preferences. HTTP MCP supplies this guidance
when a Bot session initializes. A reused connection keeps the instructions
it received at initialization.

Only Bots can call `read_bot_history`. Its `botId` resolves to the registered
conversation for the same history reader and cursor checks as `read_task_history`.
The result identifies the source by `botId`. A handoff creates another Bot
in the same workspace and asks it to read this history, summarize decisions
and wait for instructions.
Requests already sent still address the original Bot.

### Working with other Tasks on the host

The MCP session identifies the calling Task or Bot. Both roles can send
prompts and change settings for either kind of recipient. Task tools reject
a Bot's underlying conversation ID. A Bot must supply a regular Task ID for
`get_task`.

| Tool | Arguments | Result |
| --- | --- | --- |
| `list_sections` | None | Registered Section IDs, names, logical paths and directory status, including empty Sections. |
| `list_tasks` | Optional `sectionId`, title substring `query` and (Bots only) boolean `subscribedOnly` | Active Task IDs, titles, Section membership, observed status, recency and Task links. Pinned Tasks keep their Section. |
| `list_workspaces` | No arguments | Ordered `workspaces` with `workspaceId` and `name`, including empty ones. |
| `rename_workspace` (Bots only) | `workspaceId` and `name` | Changes the display name. The ID, paths and Bot names stay unchanged. |
| `list_bots` | Omit `query` for all Bots on this host or supply a case-insensitive name substring | The `bots` array follows Bot List order. Each entry contains `name`, `botId`, `botPath`, `workspaceId` and `workspaceName`. Bots with the same name have distinct IDs and paths. Lookup sends no messages. |
| `get_task` | Optional `taskId`, defaults to the caller | Task summary, workspace, saved agent settings, active turn and latest observed turn status. Dormant Tasks can have unknown state. `linkedIssues` lists the open issues on any workspace board that link this Task, each with `workspaceId`, `issueId`, `title` and `path`. |
| `list_agent_options` | Optional `provider`, `model`, and either `sectionId` or `taskId` | With no arguments, agent installations. With a selection, models, efforts, speeds and the Composer's permission modes for the target workspace and model. Resolves deferred efforts for the requested, saved or default model. A failed lookup adds `effortsUnavailable`. Pass another model's key to resolve its levels. |
| `create_task` | Either `sectionId` or `cwd`, optional `title`, `provider`, `model`, `effort`, `speed`, `permissionMode` | A new, empty Task and its applied selection. The Section's settings supply defaults. With no Section selection, the caller's agent and model are preferred. |
| `create_bot` (Bots only) | Optional `workspaceId`, `titleSource`, `provider`, `model`, `effort`, `speed`, `permissionMode` | A Bot in the given existing workspace or the caller’s current one. Returns `workspaceId`, `botId`, `botPath`, the initial `name` and applied `agentSettings`. |
| `update_bot_agent_settings` | `botId` and exactly one of `model`, `effort`, `speed`, `permissionMode` | `botId`, `botPath`, `revision` and `appliedSettings`. |
| `update_task_agent_settings` | `taskId` and exactly one of `model`, `effort`, `speed`, `permissionMode` | `taskId`, `taskPath`, `revision` and `appliedSettings`. |
| `send_bot_prompt` | `botId`, `prompt`, optional `replyTo`, `muteCompletionPush` and new-turn settings | Delivery details with `botId` and `botPath`. |
| `send_task_prompt` | `taskId`, `prompt`, optional `replyTo`, `muteCompletionPush`, `model`, `effort`, `speed`, `permissionMode` | The request ID, sender, recipient and accepted turn and message IDs. A new turn also returns the applied settings. |
| `notify_user` | `message` (plain text) | `{queued}` counts browser notifications queued for the calling conversation. Zero means no active subscriptions. |
| `subscribe_task` (Bots only) | `taskId` | Follows an active regular Task for the calling Bot and returns `{taskId, subscribed: true}`. |
| `unsubscribe_task` (Bots only) | `taskId` | Ends that Bot's subscription and returns `{taskId, subscribed: false}`. |
| `archive_task` (Bots only) | `taskId` | Archives one regular Task and returns `{taskId, archived: true}`. |
| `restore_task` (Bots only) | `taskId` | Returns the Task to the active list with `{taskId, archived: false}`. |

For `create_task`, `cwd` is the absolute path of an existing directory inside the
browsing root. The Task works in that directory and shares the placement of
`POST /api/tasks`: it joins the Section of the main checkout when the directory
is in a Git repository, including a linked worktree, and otherwise the Section
of the directory itself. When that Section does not exist, creation adds it at
the top of the list. The result includes its `sectionId`.

`create_bot` shares the creation path and defaults of `POST /api/bots`.
The provider defaults to Codex. `titleSource` supplies a temporary `[REQ]`
preview. Without it, the initial name uses the conversation ID prefix.
To start the first turn, pass the returned `botId` and a separate prompt
to `send_bot_prompt`. Include any exact name the user requested in that prompt.

`archive_task` and `restore_task` use the [ordinary archive and restore rules](#archive-and-permanent-deletion).
A Bot can restore a Task by its original ID regardless of who archived it.

Use a Section ID to inspect the choices before creating a Task, or a Task ID to
use its provider and working directory. A provider-only query uses the caller's
working directory. `permissionModel` identifies the model used for the lookup.
`permissionModes` includes the default, each mode's ID, label and availability,
and whether the provider fixes the mode at conversation creation. A failed
permission lookup returns `permissionModesUnavailable` alongside the model
catalog. Pass an available mode's `mode` value as `permissionMode`.

For example, `update_task_agent_settings` with
`{"taskId":"<task-id>","speed":"priority"}` selects Fast on an open, idle
Codex Task whose model offers that tier. The tools send no message and start
no turn. Read the full confirmed selection from `appliedSettings`.

The Composer and both prompt tools submit through the same runtime function.
Sending to a running Task adds the message to its current turn. Sending to an
idle Task opens a turn. If the driver reports that the selected turn just ended
or a new turn already started, the runtime refreshes its view and tries the
current target once.
Model, effort, speed and permission mode apply when a new turn starts.
Omitted options use the recipient's saved settings. On a model switch, the
model's advertised default effort and ordinary speed supply any omitted values.
The recipient's driver accepts the settings or reports an error.
When the driver leaves its default model implicit, `agentSettings.model` can be
`null` while the Task runs on that default.
Acceptance updates the Task and Section defaults through the same path as the
Composer. Only direct human input enters the permission reviewer's recent prompts.

On either prompt tool, `muteCompletionPush: true` skips the successful completion
notice for the recipient's newly admitted turn. Omission and `false` keep normal
delivery. Agent steering preserves the running turn's policy. Each reply makes its own
choice. Both roles can call `notify_user` during a turn and keep working,
independently of that choice. See [Web Push delivery](web-push-notifications.md#delivery-path).

`app/tasks/sent_by_agent.rs` opens every prompt Caffold delivers for an agent
with a fenced `caffold` block of TOML keys, then a blank line, then the message:

````text
```caffold
type = "task-prompt"
fromTaskId = "<sending Task>"
requestId = "<new request ID>"
replyTo = "<request answered>"
```

<message>
````

Both prompt tools use `task-prompt`. The header has exactly one of `fromTaskId` or
`fromBotId`, based on the sender. The field `replyTo` appears only when
the call gives one. The recipient's ID is left out; the call already names it.
The follow-up from `isolate_current_task` is `worktree-continuation` with an
`instruction` key. Values are escaped TOML basic strings, so any `replyTo`
text stays on one line. The agent and `read_task_history` receive the prompt
whole. `task_event_from_item` reads the block back only when it is the
prompt's first line: the conversation event holds the message as `text` and
the block's keys and text as `sentByAgent`, and keys added later are ignored.
A block that is malformed, repeats a key, lacks a required key, names an
unknown type, or has no message after it leaves the prompt as written.

To report back, use `send_task_prompt` for `fromTaskId` or `send_bot_prompt` for
`fromBotId`. The recipient can
include the original `requestId` as `replyTo` so the agent reading the message
can associate it with the request. The MCP session supplies the actual sender
of each message. The reference and message live in the conversation history.
A successful call confirms delivery. A driver rejection returns the same error
code and message as the Composer. If the connection fails or times out during
submission, the tool returns `submission_unconfirmed`. Check the recipient's
history for the request ID before sending the prompt again.

### Bot subscriptions to Tasks

A Bot can follow a Task without sending it a prompt. To track a delegation,
subscribe before sending the work. Sending a prompt or a reply leaves all
subscriptions unchanged. `list_tasks` with `subscribedOnly: true` intersects
the calling Bot's subscriptions with the Section and title filters. Omission
and `false` search all active regular Tasks. A regular Task cannot supply the
option. The session supplies the Bot identity for every subscription operation.

The live session's first current terminal transition selects the subscribers
of the active Task in one store read. A successful turn with a reserved
`continueWith` is preparation and produces no event. Other completions and
execution failures each send a `task-turn-event` prompt to every selected
Bot. Starting, waiting, interruption, renaming and history replay produce no
event. Delivery needs neither a browser nor Web Push.

The header holds `taskId`, `title`, `taskPath` and `kind` (`completed` or
`failed`). The body states the outcome. The source turn ID stays internal.
The Bot can read recent history if it needs context. The event establishes
neither resolution nor approval. Direct reports remain separate messages.
The Bot considers any action it already took before following up.

Each recipient uses its own prompt reservation and saved settings. The runtime
checks the Bot mapping under that reservation. A slow or unavailable Bot
does not block other recipients. Only a definite turn conflict gets the
usual single target refresh. Delivery is best effort. A server restart or an
unconfirmed submission can lose an event. The subscription survives.

### Bot issue boards

Each workspace has one board. Mutations and `list_closed_issues` resolve
the bound Bot's current membership. Only the owning Bot can change a schedule.
`get_board` and `get_issues` accept `workspaceId` for any workspace, including
an empty one. MCP integrations using `botId` for these reads must switch to
`workspaceId`. Find it via `list_workspaces`, `list_bots` or `get_task`'s
`linkedIssues`. Linked schedules include `botId` and `botName`.
Reading a board sends no notifications and starts no turns. Read the board
before choosing cells or making connections. A link to a regular Task leaves its
[subscription](#bot-subscriptions-to-tasks) unchanged. Board changes update
open views without submitting prompts.

An issue can have one assigned Bot from the same workspace, with or without a
linked Task. The assignment records who is responsible. It sends that Bot no
prompt and grants it no extra access. Moving the Bot to another workspace or
deleting it clears its assignments and leaves the issues and their linked Tasks.
Board and issue reads describe each assigned Bot once in `bots`, with its
`name`, `botId` and `botPath`.

| Tool | Input and effect |
|---|---|
| `get_board` | Tasks must pass `workspaceId`. Bots may omit it for their current board. Read open issues with paths and placements, directed edges between board nodes, `labels` with `sectionId`, all `labelSections`, boxes and lists including empty ones, assigned Bots, linked Tasks and remaining schedules. |
| `get_issues` | Tasks must pass `workspaceId`. Bots may omit it for their current board. Pass `issueIds` in the desired order for descriptions, boxes, lists and neighbors in both directions, including closed issues. An ID from another board fails the whole call. |
| `list_closed_issues` | Pass the optional `cursor` from the preceding page for up to 20 summaries, newest first. |
| `create_issues`, `reopen_issues` | Supply a title for each new issue or an `issueId` to reopen. Choose a cell (`row` and `column`, optional `boxId`) or a `listId` with optional `listPosition` for each. A new issue also accepts `description`, `labelIds`, `taskId` and `botId`. |
| `close_issues` | Supply `issueIds` to release placements. Content, labels, connections, the assigned Bot and linked Tasks and schedules remain. |
| `create_lists`, `delete_lists` | Each list needs a name, palette color, top-left cell and `rowSpan` of at least two. Delete empty lists by `listIds`. |
| `create_labels`, `delete_labels` | Supply names, palette colors and optional `sectionId` and `position`. Deleting by `labelIds` clears assignments on issues. |
| `create_label_sections`, `delete_label_sections` | Send `labelSections` with a name and optional `position` for each. The result gives the new `sectionId` values in request order. Delete by `sectionIds`. |
| `create_boxes`, `delete_boxes` | Supply names and palette colors. Deleting by `boxIds` moves each surviving child to its nearest remaining ancestor, or to the board root. |
| `update_board` | Send one or more of `issues`, `lists`, `boxes`, `labels`, `labelSections`, `setEdges` and `removeEdges`. Identify each object by its ID and each directed edge by `sourceNodeId` and `targetNodeId`. |
| `set_schedule_issue_links` | `links` pairing a remaining `scheduleId` with an `issueId` or null. |

Every supplied array must contain at least one item. Caffold checks the
final state in one transaction and publishes after commit. Signed rows grow
downward and columns to the right. Each list reserves one column across
its rows even when empty. A card and a list can swap locations in a single
`update_board` call. Boxes can overlap.

A card uses `boxId` for its direct box. A list or box uses `parentBoxId`
on creation, on reads and in `update_board`. Choose an existing box on this
board, omit the field to keep the current parent, or pass null to detach.
A new object defaults to the board root. A box cannot contain itself, even
through other boxes. Visual overlap does not change membership.

A list's `joinLeft` flag lets it share the gap with the list one column
to its left when their starting rows and `rowSpan` match. `create_lists`
defaults it to false. Omitting it in `update_board` preserves it. The flag
moves with the list, so a different neighbor can match later. Board reads
return the stored preference even when the boundary is open. Joined lists
must have the same direct parent, including when a move or resize restores
a join. Move the whole run or break the affected joins in the same call.

Moving into a list releases the cell and box. `listPosition` reserves a
distinct zero-based slot in the final list. Other members retain relative
order and arrivals without slots follow in request order. Closing or moving
a member compacts the list. The optional `position` on a list or box
controls its menu order independently.

Labels follow label section order, then their order within each section,
with uncategorized labels last. Both levels sort by increasing `position`
and break ties by ID. A new label defaults to uncategorized. In
`update_board`, omit `sectionId` to keep membership or set it to `null`
to clear it. New sections, new labels and labels changing membership
append in request order unless given a position. Automatic positions
start at 0 and advance by 1024 from the highest position in the
destination. Board reads return the stored signed integers, so a Bot
can place a label at 512 between 0 and 1024 without moving its neighbors.
Assigning the same section preserves the position by default.

Label section names must be unique on the workspace board after all edits, so one
`update_board` call can swap names. Deleting sections appends their labels
to the uncategorized group in prior display order. Issues keep their label references.

For content edits, omitted fields stay unchanged. Clear a description with
`""`, an assigned Bot, a Task or a box with `null` and labels with `[]`.

Use `setEdges` to add a directed pair and `removeEdges` to remove an
existing one. Both accept only the two endpoint IDs. Use the original
issue, list or box IDs from this board. Each direction can occur once.
The endpoints must differ. No connection may link an ancestor and a
descendant in either direction. Moving a box also checks the connections of
its contents, including issues in lists. Remove any conflicting directions
in the same `update_board` call. Reopening
an issue checks its new placement against retained connections. Deleting
an object removes its incoming and outgoing edges.

### Bot voice calls

A call uses the selected Bot's current conversation and composer settings.
The server reserves that conversation for admission and checks its main
thread is idle. Once the server records the attempt, it starts the voice
connection and requests background from the Bot in parallel.

The server reads recent direct messages from the Bot's conversation and
utterances from its retained call transcripts. It orders chat by turn start
and item order, and speech by connection time plus utterance offset.
It takes the newest 6,144 UTF-8 bytes including source and speaker labels,
then supplies them in conversation order. Slow or missing history can leave
a partial or empty excerpt. Changing voice services preserves continuity.

The Bot can call `submit_call_context` once during connection or conversation
with up to 6,144 additional UTF-8 bytes. The driver sends background without
requesting speech. The first greeting waits for the caller's audio socket
and the voice service. A missing supplement leaves the call running.
Canceling before the Bot submits context releases the call
immediately. Caffold sends one cancellation notice to the preparation turn
if it is still running, even when its ID arrives after cancellation. The
notice cannot interrupt the Bot, start a turn or join another turn. Once
the Bot submits context, canceling the connection sends no notice.

The server streams mono PCM between the service and the calling window.
The driver translates
provider speech, interruption and delegation events. A delegation delivers
the call ID, delegation ID, absolute transcript path and any supplied
arguments to the Bot. The Bot can answer outstanding delegations in any
order with `send_call_message`, or omit the delegation ID for an independent
update. Work delegated to another Bot uses the existing prompt request and
reply IDs. Those messages establish whether work ran and what came back.

Each connected call owns one `call-transcripts/<callId>.jsonl` under the
data directory. The first line identifies the call and the Bot at connection.
Each following line stores a speaker, first observed offset in milliseconds
and current text. An identified utterance can be revised after another
speaker has started. Without an ID, consecutive fragments from the same
speaker share a line. On hangup the Bot receives the path and instructions
to record decisions as usual. It can replace the call summary with
`save_call_summary`. Deleting a day checks the confirmed IDs against the date
range and the active call. The server stages the transcripts and removes
the matching rows in one transaction. Single-call and day deletion retain
chat and the Bot's memory. Deleting a Bot removes its calls as well.
If deletion stops midway, startup restores a staged transcript when its
call row still exists and removes it when the deletion was committed.

Only Bots receive the six call tools. `list_calls` defaults to the calling Bot
and accepts a different Bot ID, a cursor and a limit of up to 100. The other
five tools check the Bot associated with the call. See [call permissions and
external services](security-and-approvals.md#voice-chat) for the approval
tools. Preparation, delegation, approval checks and wrap-up mute the success
notification of a turn they start.

### Bot schedules

A Bot manages its own schedules through HTTP MCP. The server resolves
the Bot from the bound conversation. A name can occur more than once. Check
`list_schedules` before registering a request or repeating an interrupted call.

| Tool | Arguments | Result |
|---|---|---|
| `create_schedule` | `name`, `prompt`, `dtstart`, optional `rrule` and `issueId` | New `scheduleId`, stored request, conditions and `nextRunAt` |
| `list_schedules` | None | Remaining schedules including overdue runs, ordered by next instant and ID |
| `read_schedule` | `scheduleId` | One active or ended schedule with its full prompt, timing, `active`, `previousScheduleId` and `nextScheduleId` |
| `replace_schedule` | `scheduleId`, `name`, `prompt`, optional timing and `issueId` | New schedule and ID. The old ID has no remaining runs. |
| `cancel_schedule` | `scheduleId` | Ends remaining runs. Submitted prompts stay in their conversations or queues. |
| `list_schedule_runs` | Optional `cursor` | Latest 20 submission attempts, their original settings and `nextCursor` |
| `transfer_schedules` | `transfers`, a nonempty array of `{scheduleId, targetBotId}` | `transferred` lists the active schedules and their new owners. |

Both lists omit `prompt`. Pass `schedules[].scheduleId` or
`runs[].schedule.scheduleId` to `read_schedule` to retrieve the saved text.
Each adjacent ID is null when no link is known. The Bot can follow these
links even if it replaced a schedule before its first run. Create and replace
responses still include the full prompt.

A replacement inherits the link to an issue when `issueId` is omitted.
Pass null to unlink. Closing the issue leaves the schedule active.

Only the owner can transfer a schedule. Each target must be another Bot in
the same workspace. The transaction checks the entire batch before moving
the active schedules and their previous versions. Issue links, timing and
run history stay with each schedule. A run already claimed goes to the
original Bot. Future runs go to the new owner.

Moving the Bot to another workspace clears issue links on all its schedules,
including ended versions. The move preview lists linked schedules with
future runs. The Bot keeps its schedules, run history and Task subscriptions.

Use a future minute such as `TZID=Asia/Seoul:20261216T090000` or
`20261216T000000Z`. Omit `rrule` for one run. For repetition, supply one
Gregorian RFC 5545 rule such as `FREQ=DAILY;INTERVAL=3`. The first local
time must match the rule. Seconds, extra dates and exclusion lists are
unsupported. `occur` handles daylight saving changes in the registered zone.
Use separate schedules for independent rules. A replacement with neither
time field keeps the original anchor, rule and remaining occurrences. A new
`dtstart` alone changes it to a single run. Invalid changes leave it intact.

The persistent server checks due schedules at startup and each minute. After
reserving the Bot, it computes the first instant strictly after the current
time from the original rule. It rechecks ownership and the due instant and
commits the advance before submitting the saved prompt. Cancellation or
replacement wins if it ends that occurrence first. After downtime the server
submits one overdue prompt per schedule and skips intervening occurrences.
The `schedule-prompt` header carries `scheduleId`, `name`, `timeZone`, the
original `scheduledAt` and the actual submission attempt `attemptedAt` in UTC.
The Bot can decide whether delayed work is still appropriate.

The server records the outcome separately. `accepted` includes a new turn,
queue admission or steering an existing turn. `rejected` indicates a known
refusal. `unconfirmed` means the server could not establish acceptance.
For rejected and unconfirmed submissions, history returns any available
error message in `reason` alongside the schedule summary. Work may still
fail after acceptance. A crash after the advance can lose an occurrence
or its receipt. The server never retries from history or rewinds the
schedule. Missing receipts cannot establish non-delivery.

### Recorded Task history

`read_task_history({taskId, cursor?, limit?})` reads a managed source Task,
including an Archived source, for an active managed caller. The Task application
resolves the recorded provider and native binding; the caller supplies no paths
or provider override. Each driver reads its native ledger without opening a
conversation or sending a prompt: Codex full `thread/turns/list`, Claude's
transcript under its watched session's settled cwd or its recorded cwd when cold,
with a unique native Session ID fallback if that file is absent; Grok's bound
leader updates, with native session directory access checked before and after
the read; and Antigravity's
SQLite/protobuf record through the bundled Rust reader. The receiving agent
needs no additional history reader package.

The response is `{source:{taskId,provider}, turns:[{id,status,partial,items}],
nextCursor, warnings}`. `limit` counts whole items (default 20, maximum 100).
Turn status is the status reconstructed from that ledger, without live overlays.
The first window contains the latest items; groups and items within each
response are chronological. `nextCursor` continues toward older items,
including within one large turn. An individual item is never split or truncated
by Caffold. A cursor binds the Task, native source and exact item boundary;
a missing boundary or changed binding is an error, not a text-based repair.
Grok's native prompt index includes interjections within a turn. Both latest
and older native windows extend back to the real turn start before projection
and item pagination, preserving the turn's preceding messages and tool results.

Items use Caffold's conversation vocabulary: user and assistant messages,
reasoning, plans, commands with available output and exit code, file-change
paths, tools with available input/results and the image path a call looked
at, generated-image references, other work and failures. The projection is
not a byte-for-byte transcript export.
Known unreadable Claude records and omitted inline image/binary content produce
warnings. File-change records contain paths; the receiving agent inspects the
current files and Git diff for their content. A native read failure is reported
as an error rather than empty history. No second transcript is persisted.

### Preview tools

Bots and Tasks use the calling conversation's internal Task ID. The tools
accept no owner or directory argument.

| Tool | Input | Result |
| --- | --- | --- |
| `create_preview` | Nonblank `title`, optional `description` | One entry with an empty directory |
| `list_previews` | None | The caller's entries, newest first |
| `update_preview` | `previewId` and a title, description or both | The same entry with the supplied fields replaced. An empty description clears it. |
| `delete_preview` | `previewId` | The ID and `filesRemoved` after serving stops |

Each entry has `previewId`, `title`, `description`, an absolute `directoryPath`
and a root-relative `url` of the form `/previews/<previewId>/`. The agent
writes `index.html` and relative assets in the directory and shares the URL
in a descriptive Markdown link. It can append a page such as
`views/week.html?day=1#morning`. The [preview server](security-and-approvals.md#static-previews)
address is resolved when the browser opens the link. An existing entry
needs no further tool call when only the files change.

The shared previews directory is an extra runtime workspace root for Codex
and Muse. Claude receives it through `--add-dir` when its process starts.
Each provider's native permission policy still applies.

### Notes tools

The same catalogs serve the Notes tools: `list_notes`, `read_note`,
`list_note_versions`, `read_note_version`,
`create_note`, `update_note_content`, `rename_note`, `move_note`, `delete_note`,
`create_note_directory`, `rename_note_directory`, `move_note_directory`, and
`delete_note_directory`. One definition in `agent/notes_tools.rs` supplies their
names, descriptions, input schemas and argument checks. Claude Code 2.1.259
omits tools with a top-level `oneOf`. Its endpoint leaves that keyword out of
the two content-writing tools and retains the choice in their descriptions.
The shared parser checks that choice on every call. Notes tools require
a managed Task record, including for a [Bot](#bot-conversations). Caffold
records the underlying Task ID for each creation or change. For a live
Bot, the server also returns the Bot ID so the browser can link to it.

`create_note` and `update_note_content` accept exactly one of `content` or
`contentPath`. Existing files use `contentPath` so the agent need not send their
text back through the tool. For a Bot, relative paths start in its current
workspace directory. For a Task, they start in its ready managed worktree or the
current directory owned by its agent. An unavailable base fails without a
fallback. Absolute paths require no working directory lookup. Both forms
allow files outside the working directory when their resolved targets remain inside the
server's configured `RootedFs` root, including the default `/` root.

File input accepts regular UTF-8 files up to 1 MiB (1,048,576 bytes), including
empty files, and preserves their bytes. The reader resolves symlinks against
the server boundary and opens the resolved components through directory handles
without following replacement symlinks. It checks the opened file and bounds
the read even if the file grows. File reads finish outside the Notes store
transaction; the update's `expectedContentVersion` is checked inside the write
transaction. A failed read or version conflict leaves the Note unchanged.
Inline content keeps its existing size behavior. Success returns the Note id
and content version without echoing the content.

`list_note_versions` returns body metadata in descending numeric version order,
including the earliest readable body. `changedAt` and `changedByTaskId` can
be null for a pre-history body. A known Task ID survives deletion of the Task.
`read_note_version` takes a Note ID and version and returns that body. A caller
restoring it uses the current version from `read_note` as the write precondition.

The application handles both requests through the same Task and Git lifecycle.
The Task runtime owns the optional `continueWith` submission and the adapters
own the working-directory transition. Codex accepts a new cwd for the next
turn. A Claude process changes cwd only between turns, so Caffold completes the
Git preparation, ends the setup turn, then moves the session before another
turn can begin. A Grok session is forked into the worktree when the setup turn
ends, and the Task is re-bound to the copy. Antigravity loads its same native
UUID at the destination before the next input. The full safety and recovery
contract belongs to [Managed Worktree Lifecycle](worktree-lifecycle.md).

## Source of truth

| State | Owner |
| --- | --- |
| Codex conversation, cwd, turns, and runtime status | Codex app-server |
| Claude conversation history | Claude's transcript file |
| Live Claude process and pending control requests | Claude process, supervised by the Caffold runner |
| Grok sessions, turns, approvals, and the session record | Grok leader |
| Antigravity turns, items and history | Native SQLite trajectory |
| Antigravity pending input, approvals, settings and context | Live official ACP child; private control and observation checkpoint in the runner |
| Which native session a Grok Task runs on, and a worktree move in progress | Caffold's driver-private binding file |
| Which native session an Antigravity Task runs on, its cwd and MCP header | Antigravity driver's binding file |
| Muse history, turns, queue, pending requests and approvals | Muse session daemon and native session log |
| Muse Task to session identity, effective root and tool binding | Muse driver's private binding |
| Goose conversation and provider configuration | Goose session store and CLI profile |
| Goose picker additions and Task binding | Private files under `goose/` in the Caffold data directory |
| Task membership, provider, display name, Section placement, composer state, and managed-worktree recovery | Caffold Redb |
| Workspaces, Bot membership and order, Task subscriptions, boards, schedules and run history | Caffold Redb |
| Notes, their directories, and the Tasks that created and last changed them | Caffold Redb |
| Current plan documents and checklist markers | Filesystem under the Task's effective working directory |
| Files, diffs, branches, and commits | Git checkout or worktree |
| Presentation, selection, and transient request state | Browser/PWA |

When an owning source is unavailable, Caffold reports that condition or uses a
strictly Caffold-owned fallback. The selected Active-list row may keep Detail's
header identity and Archive action present, and an archived row may keep its
list entry present. Neither becomes canonical conversation content or status;
Caffold does not infer provider state from the browser, a prior event, or a
copied transcript.

## Extending agent support

Caffold currently compiles support for Codex, Claude, Grok, Antigravity, GitHub Copilot, Muse Code, and Goose. It does not
discover drivers or load provider code at runtime. Its Antigravity ACP
integration has a minimum CLI version and is reviewed with the native reader. This closed set is an
intentional safety and review boundary: adding an agent requires source,
protocol fixtures, lifecycle and approval behavior, compatibility checks, UI
decisions, and tests in the same repository.

For a new capability or a future agent:

1. identify the durable Caffold product meaning, if one exists;
2. preserve the originating harness's native behavior in its driver;
3. add shared vocabulary only after the semantics are demonstrated across the
   drivers that use it;
4. keep agent-specific data and controls behind that driver; and
5. expose unsupported or unavailable behavior honestly rather than emulating a
   stronger guarantee.

An additional ACP agent would require another reviewed driver; ACP wire data
is not Caffold's canonical product schema.

## Code and verification map

```text
caffold/src/agent.rs                    shared agent vocabulary and session instructions
caffold/src/agent/driver.rs             closed driver choice and shared Task operations
caffold/src/agent/fork.rs               fork dispatch and source revision comparison
caffold/src/agent/history.rs            recorded-history tool, item projection, and continuation
caffold/src/agent/codex.rs              Codex entry point
caffold/src/agent/codex/                app-server transport, protocol, readiness, contract, MCP bindings
caffold/src/agent/claude.rs             Claude entry point and live session state
caffold/src/agent/claude/               protocol, transcript, settings, config directory, HTTP MCP registration, instruction carrier, runner client
caffold/src/agent/grok.rs               Grok entry point, sessions, MCP carrier, and the Settings report
caffold/src/agent/grok/                 leader transport, protocol, binding, history, translation, worktree switch
caffold/src/agent/antigravity.rs        CLI ACP client, native history and account observations
caffold/src/agent/antigravity/          private protocol, input/checkpoint, record reader, binding, settings and setup owners
caffold/src/agent/muse.rs               shared MSP client and per-session subscriptions
caffold/src/agent/muse/                native bindings, transport, events, approvals, history, and deletion
caffold/src/agent/goose.rs              Goose CLI, ACP child and native binding
caffold/src/agent/goose/                inventory, choices, checkpoint and native ledger
caffold/src/agent/http_mcp.rs           HTTP MCP framing, tool catalog, and signing key shared by HTTP MCP agents
caffold/src/agent/notes_tools.rs        Notes tool catalog and argument checks shared by every agent
caffold/src/app/notes.rs                Notes operations and the answers to Notes tool calls
caffold/src/app/tasks/runtime.rs         per-Task routing and cross-agent orchestration
caffold/src/app/tasks/runtime/bridge.rs  shared handling of agent session events
caffold/src/app/tasks/runtime/bridge/    Codex, Claude, Grok, Antigravity, Copilot, Muse and Goose runtime bridges
caffold/src/app/tasks/http_mcp.rs        shared handler for the agents' HTTP MCP addresses
caffold/src/app/tasks/detail.rs          canonical Detail and history membership
caffold/src/app/tasks/events.rs          observation reconciliation and publication
frontend/pages/(task-workspace)/task-events.ts
                                        exact-identity projection operations
frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/conversation.ts
                                        per-Task event lists and snapshot/delta application
runners/caffold/                         transport-only runner crate
```

Deterministic Rust and browser suites use stand-in transports and fixtures;
the Grok driver's suite plays the leader from recorded `grok 1.0.30` answers.
The ignored Codex, Claude, and Antigravity live suites verify real agents and
may consume model usage. Commands and prerequisites are indexed in
[Testing Caffold](../development/testing.md).

## Independent conversation forks

`agent/fork.rs` dispatches source snapshots and native child creation through
the closed Driver set. The preview reports `backgroundWork` and `canFork`.
Preview and both source reads around child creation use the same eligibility
check. Running background work blocks a fork even after the foreground turn ends.

`app/tasks/lifecycle/fork.rs` holds the managed source's
mutation lease, checks source revisions and target around creation, and claims
only a verified child. A Section fork names its target Section, which must
still be the same at the claim. A Task fork names a folder below the server
root, checked as a new Task's is, and the child is claimed into that folder's
Section, made when there is none. HTTP request ownership survives a browser
disconnect. A claimed child whose detail response fails is returned as
`task_fork_created` with `createdTaskId`, so clients can open it without creating
another child. Cleanup before claim deletes only the known child; cleanup
failures log its identity. Preview never resumes or registers the source. Codex retains its
native thread/fork path and fresh MCP binding.

Claude resolves UUIDs read-only across its native project transcripts. Missing,
duplicate, malformed and unreadable files remain distinct from successful
lookup. The snapshot fingerprints the source contents. A child starts with
`--resume <transcript> --fork-session --session-id <child>` at the target cwd;
initialization alone does not persist the fork. The native local `/rename`
command both names the child and commits its inherited transcript without a
model turn. Only a verified persisted child is claimed. The runner uses the child
ID. The first prompt gets a new HTTP MCP binding for that same ID.

Grok resolves Task IDs through its current binding and external native IDs
through read-only session/info or session/list. Native update revisions detect
observable source changes. An independent child gets a fresh binding with empty
history, then native fork and a verified load with its own MCP binding. The
worktree-switch state machine is not reused: it would rebind and close the
parent, and its deletion history would give the child ownership of the parent.
Native history remains provider-owned. External live state unavailable means
stored-history access, not a claim that no other client is working.

Antigravity resolves managed Tasks through their private native binding and
reads external session IDs directly from SQLite. Managed activity comes from
the live ACP connection or confirmation that Caffold has no native writer.
An external session without a known owner can supply saved history with live
status and working directory unavailable. The driver compares the identity and
durable conversation records around the fork. It starts a separate ACP process
at the target cwd and binds it to a fresh Caffold Task and MCP header before
sending `session/fork`. It checks the returned native ID against existing records and verifies
the child record before persisting the binding. Child history is read from the
new native SQLite record. Worktree relocation reloads the same native session.

Goose checks the source session and its complete message history in read-only
transactions before and after the fork. A separate Runner child sends
`session/fork` with the target folder and a new Caffold MCP binding.
Goose 1.64.0 handles this method without advertising it. It omits the working
directory from the reply and does not save a Task tag on the copy. The driver
checks the directory and the new Task UUID in the stored Caffold extension
before accepting the child. The UUID is a URL fragment that stays local to
Goose. Tool calls still require the binding header and its signed MCP session.
A missing or mismatched identifier blocks reuse and deletion.

Muse reads external session IDs directly through `session/read`. It checks
the native ID, session directory, working directory, turn count, active turn
and view cursor around the fork. The source stays outside Caffold. For an
external source, `session/fork` replaces the inherited configuration with an
empty one. The driver verifies the child ID and `forkedFrom` command and
parent, then reloads only the child with the Section root, `:ask-me` and its
own MCP binding. The sandbox must remain enabled and Muse must confirm
workspace trust. A fork inherits the source's recorded trust choice or the
daemon default when there is no choice. Caffold never changes that default.
