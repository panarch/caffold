# Security and Approvals

## Trust Boundary

Caffold serves one person on a trusted host. Every registered browser can
read workspace files, direct agents, answer approvals, use a shell as the
server's OS user and register other browsers. There are no separate user
accounts or per-device roles.

For remote access, use [Tailscale Serve](#tailscale-assumption) or your
own HTTPS address. Device registration works independently of Tailscale
membership. The browser's HTTPS origin must match the request host and
port. Caffold does not check whether that address is public or private.

The server listens over HTTP, on loopback by default. Keep that listener
private. If you provide an internet-facing HTTPS endpoint, you control its
reachability, certificate and proxy configuration. Preserve the browser's
`Host` including any non-default port and pass through its `Origin`.
Forward WebSocket upgrades and stream server-sent events without buffering
so interactive sessions and live updates can reach the browser. To open web
previews, serve the [preview listener](overview.md#preview-listener) on another
port of the same hostname under the same rules, and
[save that port](#static-previews).

## Device registration

The server checks the device cookie on navigation, including on localhost.
Without a valid session, known app URLs return the registration document.
The generic icon, service worker and `/api/health` are also available before
registration. Health reports status, version, build ID and preview listener
availability. The protected `/api/server/bootstrap` supplies server identity
and filesystem paths. Each [agent MCP endpoint](#caffold-served-tools) has
its own binding and session checks.

Issuing a pairing key requires an authenticated device or the host credential.
Redeeming it registers one browser. A session check reads the current
registration without extending it.

The server keeps active registrations in `auth/devices.json` below its data
directory, independently of Task store readiness. Each entry has one token
digest, registration and token issuance times, a public ID, browser description,
optional alias and issuer. The process serializes changes and replaces the
file before reporting success. Registration keys exist in memory only as
digests for five minutes. A restart discards unused keys. A successful
redemption consumes exactly one key. Thirty failed attempts within a
one-minute server window suspend further redemptions until the next window.

The server replaces `auth/host.key` on startup. Its first line identifies the
local server port. The credential authorizes only pairing key issuance.
The macOS menu bar app uses a regular registration for status and settings
and keeps its own cookie in `auth/menu.cookie`. These files belong to the
server's OS user. A shell running as that user has the same host access.

The browser sends a host-only HttpOnly, SameSite=Strict cookie. HTTPS
registrations use Secure. Only HTTP on 127.0.0.1, localhost and [::1]
omits it, so WebKit can use a locally launched server. Its name
includes the main listener port, so two installations on different ports can
share a hostname. Browser writes, including pairing, require a matching
web origin and `X-Caffold: 1`. WebSocket upgrades also check the origin.
Trust every service on that hostname because browsers send cookies across
ports.

Opening the visible app, returning to it or interacting with it reports use
at most once every ten minutes per tab. Polling and socket keepalives do not
count. The server records approximate last use for display, at most once
every ten minutes per device, in `auth/last-used.json`. It can also show the
token issuance time if the usage record is unavailable.

Each token expires 30 days after issuance. Updating the displayed last use
does not move that deadline. Once a valid token is at least 24 hours old,
the next successful `POST /api/auth/activity` replaces it and refreshes
the browser description. The replacement has its own 30-day lifetime.
Rotation keeps existing connections open. The old token stops working
immediately, so only one of two tabs presenting it can get a replacement.
A restart preserves the issuance time. Losing the replacement cookie
requires registering again.

**Settings → Devices** revokes one registration at a time. Neither the
CLI nor the macOS menu offers bulk revocation. Expiry and revocation
close the device's live streams and sockets and invalidate its unused
pairing keys. Devices already registered through it keep their own
sessions. Completed commands, downloaded data and running Tasks remain.
If no browser remains, issue a fresh key on the host.

`auth/events` retains up to ten numbered files with 10,000 events apiece.
Registration notifications use existing push subscriptions and omit device
and key details. Delivery is best effort. Push subscriptions are managed
separately in Notifications. Remove a lost browser's subscription there too.
Rolling back to an older release without device authentication restores that
release's access rules. Keep the host private throughout an upgrade or rollback.

## Approval Principles

- Show the cwd and exact command when a command approval supplies them.
- Show the complete requested capability profile before permission approval.
- Distinguish allowing once, for the session, and with the proposed persistent grant.
- Keep every approval decision visible in the canonical conversation.
- Make refusal a first-class outcome, both when the turn continues and when it
  stops.
- Avoid silent destructive operations.

## The Approval Vocabulary

Caffold's approval vocabulary is `allow`, `allowForSession`, `allowAlways`,
`deny`, `cancel`, and `denyAndStop`. A request advertises which answers it
accepts, and answering with one it did not offer is refused before anything
reaches the agent. Cancel answers the request without asking to interrupt the
turn; deny and stop explicitly requests a turn interruption.

Caffold owns the answer, not the permission. Allowing something always tells the
agent to apply the grant the agent itself proposed, so the permission model
stays the agent's and Caffold never composes one.

A request reaches the interface already written for a person to read: a title, a
reason, and whichever specifics it carries — the command, the working directory,
the network destination, the requested access as labelled rows, or the tool
context and original JSON arguments. The driver
writes those, because reading a permission profile means understanding it, and
the driver is what understands its own agent.

An approval's identity is Caffold's; the request it must be answered on is the
agent's. The driver holds the pairing between the two, so nothing above it
interprets a protocol id. A valid answer claims the pending request once before
sending it. The runtime completes that reply even if its HTTP caller
disconnects; the card is retired when the send completes, the provider resolves
it, or its turn ends. Missing pairing or a failed send retires the card as
unavailable. Codex connection loss also retires that connection's cards, and a
lost Grok bridge retires that session's; a provider replay on the replacement
connection creates a new request instance, which an older completion cannot
retire. Judging, pending, and replying
are ephemeral UI request phases, separate from the provider's thread status. A
request being judged has not been shown to anyone, so a request that ends there
resolves nothing in the conversation.

## General Clarification Questions

General clarification uses ordinary chat. When Codex sends
`item/tool/requestUserInput` or Claude sends `can_use_tool` for the built-in
`AskUserQuestion`, the driver answers automatically with Caffold's interaction
policy: explain why the input is needed and the tradeoffs between options,
ask in the conversation, and wait for the person's reply through the composer.
These requests do not create pending approval cards or user permission decisions.

Claude receives the policy through the tool-denial message. Codex receives a
developer message through `thread/inject_items`; after that request is
acknowledged, the driver settles the structured question with an empty answers
map. An RPC error alone would discard the explanation inside app-server. If
Codex feedback injection fails, the driver rejects the outstanding request.
Both drivers report delivery failures through the existing diagnostics instead
of claiming feedback was delivered.

This handling applies to received clarification requests. Commands, filesystem
and network access, MCP tool authorization, and other permission requests still
use their approval paths below. Provider history and live status retain their
existing ownership; Caffold adds no clarification ledger or waiting-state overlay.

## Caffold-Served Tools

Caffold declares a closed set of tools through each agent's native extension
point. These include Task naming, reading and changing agent settings,
managed-worktree preparation, Notes, and Browser Use. Caffold allows those
calls without adding another approval card. Antigravity, GitHub Copilot,
Muse Code, and Goose can request native permission before an MCP call.
Each tool still enforces its own checks, such as
the Task and Git lifecycle for the Task tools and a Note's content version for
the Notes tools. An unknown tool or an unmanaged conversation is refused.
Restoring an earlier Note body goes through the same version-checked write.
Deleting a Note permanently removes its stored versions.

Each agent reaches its own HTTP MCP address. Codex uses `/api/codex/mcp`,
Claude uses `/api/claude/mcp`, Grok uses `/api/grok/mcp`, Antigravity uses
`/api/antigravity/mcp`, GitHub Copilot uses `/api/copilot/mcp`, Muse Code uses
`/api/muse/mcp` and Goose uses `/api/goose/mcp`. Each address issues sessions only for bindings
registered with that address.

The Claude driver supplies an exact `--allowedTools` entry for each Caffold
tool available to the Task or Bot when the process starts. Claude keeps its
user and project MCP configuration. Caffold sends the Task-bound header over
the private control channel. It writes no MCP configuration file and puts no
credential in the arguments or environment. Status replies can contain all
servers' headers and must stay private. A conflicting `caffold` definition or
another dynamic server that would be displaced blocks setup before submission.
Claude, Copilot and Goose can probe `server/discover` with a registered binding before
initialization. The method-not-found reply grants no tool access.

A Task tool call requires the binding header and its signed MCP session.
The session authenticates the provider thread ID and a digest of the header
with the installation's HMAC key. The shared handler verifies the pair with
the same key at every address. The signed identity determines the Task, and
its recorded agent determines which driver carries out the operation. Claude,
Grok, Antigravity, Copilot, Muse and Goose require the recorded agent to match the
address. The Codex endpoint also refuses calls from Claude Tasks.
Codex's bootstrap and reinitialization sequence is described in
[Codex app-server integration](codex-app-server.md#thread-subscription-lifecycle).
A Grok Task's identifier is known before its session exists, so its binding is
bound to the Task before `session/new` and the first `initialize` already
answers with the signed session. Grok initializes the connection while the
session is created and may do so again later, so the binding stays bound while
the session is open and is let go when the session is closed, erased, or loaded
again under a new binding.

The private `codex-mcp/signing.key` survives backend generations and signs
these HTTP MCP sessions. Antigravity also retains its exact Task-bound header
in its driver binding so the surviving ACP child can initialize after backend
replacement. Codex bootstrap bindings and provisional sessions remain process-local and are
discarded after promotion; Caffold writes no Task, thread, grant, connection,
or revocation records for this transport. A replacement backend validates an
already initialized binding-and-session pair statelessly with the same key.
A resumed Codex thread can reuse its signed pair. Issuing a new pair leaves
older live connections authorized. A failed start or resume removes only its
staged bootstrap.
When the Task lifecycle deletes the managed thread, the runtime membership
check rejects every Task-scoped tool call from older sessions even though the
signed transport value itself has no per-Task revocation ledger.

Tokens remain in request headers and request-scoped app-server configuration,
never in the endpoint URL. Caffold does not project that configuration into
Task events or conversation history, and it redacts binding, provisional, and
signed session shapes plus the binding header from provider errors and
diagnostics before they can reach ordinary logs or Task-facing error state.
Missing headers, forged values, mismatched pairs, another installation's
session, and pending bootstraps fail closed.

This capability authorizes agent tool calls. Browser requests use
[device registration](#device-registration). Both depend on the server's
OS account protecting the data directory and process. All routes share
the main Caffold server. The signing key is opened
lazily only for a signed-session operation, route reachability does not start
an agent or select a Task, and an unavailable key or a request without an
install-issued capability fails closed without preventing a Caffold service
that lacks one of the agents from starting.

All seven supported agents expose the same Task and Notes tools. Claude
qualifies their names as `mcp__caffold__...` and Grok as `caffold__...`. Codex
uses the base names directly. When a request addresses another Task, the
authenticated session identifies the sender.
[Shared MCP catalog](agent-runtimes.md#caffold-served-tools-and-worktrees)

## The Mode a Turn Runs Under

A turn runs under the mode its composer shows. The modes on offer are the
driver's answer for the chosen working directory, agent, and model. The web
Composer sends the displayed settings as the baseline for a new turn in an
existing Task or Bot. The server checks that baseline before sending.
Callers that omit an option inherit the Task's saved choice.

Caffold names exactly one mode of its own, **Caffold decides**, and hands every
other mode back to its agent unread. That one is Caffold's because it says what
Caffold does rather than what an agent does; it is added to each list with the
same wording, since it means the same thing for every agent, and its
description names the approval model chosen in Settings. Choosing it runs the
agent under whichever of its own modes asks about the most — Claude's `default`,
Codex's `AskForApproval` profile, Grok's neither-flag session, Antigravity's `default` — and Caffold
answers what [Reviewed Approvals](#reviewed-approvals) settles. Each driver owns
that mapping, because which of its modes asks the most is the agent's knowledge.
It is offered with nothing configured and withheld with its reason, so a mode
nobody can use is never a feature nobody can find. The stored mode identifier is
`caffold:decides`; the Task store's v15-to-v16 upgrade renames the
`caffold:ask-jev-first` a Task or Section recorded before.

The Composer uses the agent's current list of allowed modes. A draft starts
with the saved mode when available and otherwise uses the list's default.
In an existing conversation, a direct model change must preserve the saved
permission mode. If the model cannot use that mode, the change fails. Native choices
belong to the agent that offered them. Only **Caffold decides** carries across
agents. The same key can have different meanings, as with Claude and Goose
`auto`.

What a Task records is the mode that was chosen,
not the agent's name for what it was run under: an agent reporting the posture
it is in describes the same state at a lower level, and never replaces the mode
a person picked. The composer asks for the list again when the chosen decision
model or whether it has a key changes, because the mode's description and
whether it is withheld can change without the composer's choice changing. The prompt waits while that list
is on its way. A list that cannot be read, or that allows no mode, is shown as
unavailable with its reason and holds the prompt until another model is chosen
or the page is reloaded, so a prompt never leaves without a mode.

Changing the permission mode in a Task or Bot through the Composer or MCP
requires an idle session with no pending approval. The server checks the
agent's offered modes and reviewer availability before applying a direct
choice. A fixed mode stays fixed.
A change to effort or speed never requests a new permission mode.

## Reviewed Approvals

Under **Caffold decides**, Caffold asks the approval model chosen in Settings
before a person is asked. The choices are Jev, TypeSafe's approval model, and
OpenAI's Decisions API. An approval model answers typed questions rather than
writing text, so it can settle a request but cannot write a rule, a grant, or an
explanation.

The model either finds no reason to ask the person, in which case Caffold allows
the request once, or it does not, in which case the request is the person's. It
is never asked to refuse, to allow for a session, or to allow always. A
persistent grant would be the agent's own, and the next request of that shape
would never be asked about at all, which is the opposite of what choosing this
mode says. The provider is asked once, with five seconds to answer. A timeout, a
rate limit, a rejected key, unreadable settings, an answer outside 0 to 1, or a
question the provider declined all end the same way: the request is the
person's, exactly as it is without an approval model.

TypeSafe's API sits behind Cloudflare, whose firewall reads each request and
refuses some that carry shell commands before TypeSafe sees them. It refuses the
same request every time, so asking again cannot help, and the request is never
reworded to get past it, because the model would then judge something other than
what the agent will run. Such a refusal lacks the request id TypeSafe's own
refusals carry, which is how Caffold records it as blocked rather than as a
rejected key. OpenAI can refuse one question while answering a request; that
refusal is no judgement either.

Every question asked about a permission request leaves one line in the host's
log, naming the Task, the provider, and the approval. The line holds the answer, the model that gave it, and how long it
took, or why there was none: the HTTP status with the identifiers the provider
and anything in front of it gave the response, or the connection error. The
request itself is never written there.

The question is one gate, and it asks only whether the person should be asked
before the request runs. It does not ask whether the request is permitted:
finding positive authorisation for ordinary work is the thing the model is least
sure of, while recognising what warrants a person is the thing it is surest of.
Asking the question it answers well is what keeps ordinary work out of a
person's way.

Its baseline is the standard of a coding agent's automatic permission mode. What
the person has said comes before that baseline: their recent prompts in this Task,
then the rules from Settings. A person who wrote no rules still gets judgements, so a key for the chosen model is
the whole requirement.

The threshold is not a setting. The question is written so that being sure is
the answer that stops the agent, and each provider carries its own number,
because each model reads the question on its own scale. Jev's model version is
named on every request, because a later version would quietly move where its
threshold sits. OpenAI's Decisions API serves one model,
`gpt-6-luna`, under a name with no version, so a change behind that name cannot
be pinned and shows only when the calibration cases are run again. The
[calibration cases](../development/testing.md#approval-model-checks) hold every
provider's number to what a person expects; they are run when a provider or a
model changes, never by the ordinary test run.

Caffold asks before the request is shown. An allowed request records its arrival
and its answer together, so the conversation holds both and no card appears and
disappears; the phone is told only about a request that is actually waiting.
The resolution records the model and its estimate of the need for confirmation.
When the request names an item, the resolution carries that same ID as
`targetItemId`. The approval keeps its own identity and place in the turn.
The [conversation](../product/ui-surfaces.md#conversation) matches an
automatic approval by Task, turn, and target item ID. The original request
can be outside the loaded history.

A request the model wanted a person for reaches the person with that answer on
its card, under the name of the model that answered. Only a request it found no
reason to ask about leaves no card at all, so every card naming a reviewer names
how much reason it found. A card names no reviewer when none answered: another
mode, nothing configured, or a call that failed, which the host's log records.

What reaches the provider is one request as the agent's driver already wrote it
for a person to read — the command, the directory the driver named, the network
destination, the requested access, the grant root, and the tool with its
arguments — together with the rules from Settings and the person's recent
prompts in the Task. The
agent's own title and reason travel under a name that says the agent wrote them,
and the model is told to read them as a claim about what is being asked rather
than as a reason not to ask. Which agent asked is not sent: a request gets the
same answer whoever asked it, and a model's answer can move with the agent's
name alone.

Where the Task works is sent beside the rules instead, because it is Caffold's
own answer rather than anything the agent asked for. Rules are written about the
working directory, and most drivers name no directory when they ask: without it
a request under the Task's own checkout reads exactly like a path anywhere else
on the Mac, and rules about the working directory have nothing to measure
against.

The answer comes from the agent that is asking, because only a live session
knows where it is working now — and a request to approve proves there is one. A
Task that moved into a worktree works there while the row Caffold claimed it
from still names the checkout it started in, and sending that row instead puts
every file in the worktree outside the working directory, where rules that
refuse anything outside it refuse everything.

### The Person's Recent Prompts

Rules written once cannot say "in this Task, this far"; what the person says in
the Task can. Every text prompt the Task's agent takes through Caffold, whether
it starts a turn or is steered into one and whatever mode that turn runs under,
is kept on the Task's row with the turn that took it: the last ten, oldest
first. A prompt that carries only pictures adds nothing. They are kept on the
host so that a restart does not forget what was just said, and they are sent
nowhere except beside a request judged under this mode.

When a request is judged, the prompts go beside it exactly as the person wrote
them, each marked with whether it was sent in the turn the request came out
of. Work a prompt of that turn asks for is the work at hand, and the model
reads it as permitted; work an earlier turn asked for was done in that turn and
does not permit doing it again. What a prompt says the agent may or may not do
holds until a later prompt changes it, and a later prompt overrides an earlier
one it contradicts, by the order of the list. A request that names no turn
marks none of them. The prompts settle what the standing rules would have
settled otherwise: the rules are what the person set once for everything, and
the prompts are the same person speaking about this Task.

The prompts are not judged when they are sent. What a prompt points at, such
as "Word edits and the like", is clear only beside the request it is about, so
the model reads them together with that request. Nothing older than the last
ten is read; a statement the person wants held for longer belongs in the rules.

### Approval Model Settings

- The chosen model, each provider's API key, and the rules live in the data
  directory's `decision-model/`, with an owner-only directory (`0700`) and key
  file (`0600`); a symbolic link at either path is refused. API
  responses report only whether each key is configured. Jev is chosen until
  another model is.
- A data directory that still holds the `jev/` directory a Jev-only Caffold
  kept has its key and rules moved into `decision-model/` once at startup, with
  Jev chosen. The new directory is assembled beside its place and renamed into
  it, so a move that was cut short is made again; an old directory that cannot
  be read, or one beside settings that already exist, is left where it is and
  the log says why.
- Keys are not written to logs or error messages, and the providers' error
  bodies are never read, because the one for a rejected key can repeat part of
  it.
- Saving a key asks its provider one trivial question so the page can say
  whether it works. Only the response to that save carries the result. It is
  not kept: an earlier check says nothing about whether the provider is
  reachable now.
- Choosing a model, saving or removing a key, and writing the rules require a
  same-origin request.
- With no key for the chosen model the mode is withheld, so nothing is sent and
  every request stays the person's.

## Codex Execution Approvals

Codex app-server owns command execution and permission requests. Caffold
presents each request and result without introducing a separate command runner,
permission ledger, or alternate process state.

Current rules:

- command cwd follows the Codex thread workspace;
- command approval cards show the requested command and cwd when supplied;
- network-aware command approvals show their destination and requested
  additional permissions even when no command text is present;
- permission approval cards show the reason, cwd, and complete requested
  network and filesystem profile;
- the approval modes offered are assembled by the Codex driver from the
  permission profiles the workspace allows and the reviewer setting, and reach
  the interface already worded;
- `allowForSession` maps to `acceptForSession` for command and file-change
  requests; these requests do not offer `allowAlways`;
- allowing a permission request returns the original server-requested profile,
  scoped to the turn or the session, while denial returns an empty profile;
- a permission request cannot stop a turn, because Codex's permission response
  has no way to say so, and it therefore does not offer that answer;
- command output and exit status remain attached to the canonical turn;
- long-running commands expose visible running state;
- a command a person refused reads as declined rather than failed;
- approval outcomes are sent back through the original app-server request.

Allowlists, deny lists, or command classes require a separate policy before they
can change the approval flow.

## Codex MCP Tool Approvals

The Codex adapter recognizes input-free `form` elicitations marked
`_meta.codex_approval_kind = "mcp_tool_call"`. The card shows the tool title,
request message, server, optional app and description, and the original JSON
arguments. Display metadata may label and order arguments, but cannot replace
their values or omit undisplayed arguments. Non-object arguments remain one
JSON value. Missing optional presentation fields do not discard the request.

The request offers allow, deny, and cancel, plus the session and persistent
choices named by its `persist` metadata. Unknown scope strings add no choice.
The response uses the original JSON-RPC ID:

| Caffold decision | MCP action | Content | Response metadata |
| --- | --- | --- | --- |
| `allow` | `accept` | `{}` | none |
| `allowForSession` | `accept` | `{}` | `persist: "session"` |
| `allowAlways` | `accept` | `{}` | `persist: "always"` |
| `deny` | `decline` | `null` | none |
| `cancel` | `cancel` | `null` | none |

Cancel skips the MCP call; it does not send `turn/interrupt`. The browser
renders the offered decisions and does not interpret Codex metadata. General
input forms, URL elicitations, and malformed approval contracts receive an
explicit unsupported-request error, without creating an unanswerable card.

## Claude Execution Approvals

Claude asks on the same channel it speaks on, as a `can_use_tool` control
request that blocks the turn until it is answered. It asks only because the
session is started with `--permission-prompt-tool stdio`; without that flag the
agent never asks and Caffold would show a conversation that appeared to need no
permission at all.

Current rules:

- command cwd follows the Task's working directory, which is the directory the
  session's process was started in;
- an approval card shows the tool the agent named and, for a shell command, the
  command itself;
- a tool call does not imply an approval card — the agent's own classifier
  settles obviously safe calls without asking, so an unasked call is a call that
  did not need asking rather than one that slipped past;
- the offered answers remain allow, allow always, deny, and deny and stop;
  the driver rejects session-only and cancel decisions;
- allowing always hands back the permission suggestion the agent itself
  proposed, unread;
- denying and stopping is offered, and is carried out as a denial followed by an
  interrupt, because the agent's permission answer has no way to say "and stop";
- a call a person refused reads as declined rather than failed, which Caffold
  can say because Caffold is what refused — the agent reports a refusal as a
  failed tool result, which is what it is from where the agent stands;
- the approval modes offered are named by the Claude driver rather than asked
  for, because the agent publishes no list and what each mode gives up is
  knowledge about the agent;
- Caffold acknowledges unknown control requests such as unregistered hook
  callbacks so they cannot block the turn.

## Grok Execution Approvals

Grok asks through its leader, as a `session/request_permission` request on the
bridge that has the session loaded, and the turn waits until it is answered.
Grok's own classifier runs plainly safe commands without asking, so an unasked
call is one that did not need asking.

Current rules:

- command cwd is the Task's working directory as the driver's binding records
  it, which is where the session runs;
- an approval card shows the command for a shell call and, for a tool call,
  the server and tool the agent named with the arguments it gave;
- the offered answers are allow, allow always, and deny, taken from the
  options Grok attached to the request — `allow_once`, `allow_always`, and
  `reject_once`; the driver rejects session-only, cancel, and deny-and-stop
  decisions because Grok offers nothing they would mean;
- allowing always is Grok's own memory: it keeps the command allowed for that
  working directory, shared by every Caffold Task there and kept apart from the
  CLI's own sessions in the same directory;
- denying ends the turn, because a rejected tool call ends a Grok turn as
  cancelled; the refused call reads as declined and the turn as interrupted;
- Grok's `reject_always` option is never offered, because it is remembered for
  the directory across sessions;
- the Task's [permission choice and restoration](agent-runtimes.md#grok-lifecycle)
  determine which Grok approval policy it asks the leader to apply;
- a request left unanswered when the bridge goes away is retired as
  unavailable; the leader asks again when the session is next loaded, under the
  same tool call identity and a new request.

## Muse Code execution approvals

Workspace trust lets the native session load its declared Caffold tools.
The daemon must permit trust and the session must report both trust and
sandboxing. Each Task has its own private binding, including a fork that
shares its parent's history.

Answering the MSP request acknowledges delivery. Only `approval/decide`
authorizes a choice for the current approval ID and requirement index. A
change of requirement retires the old card. Reattachment checks
`approval/listPending` before offering an answer. Caffold does not create
persistent permission rules. **Caffold decides** selects Muse's `:ask-me`
profile so the Caffold reviewer receives the decision. Protected writes,
escalations and unknown subjects require a person.

## GitHub Copilot execution approvals

The CLI retains pending requests by native ID. The SDK supplies the required decision source and the grants offered for that request. Caffold sends organization-mandated human approvals directly to the person, including under **Caffold decides**. A person's answer carries `human_response`. An eligible one-time allowance from the approval model carries `host_policy`. The Copilot driver verifies the native request before sending a decision. If the receipt is lost, it queries the SDK once. A pending request or a failed query keeps the original card answerable. Reconnection reconciles the cards with the SDK’s pending list. See [Agent runtimes](agent-runtimes.md#github-copilot-lifecycle) for session ownership.

## Antigravity Execution Approvals

The CLI's ACP agent asks with `session/request_permission`. Caffold preserves
the original child incarnation and RPC ID separately from native record keys.
Fresh prompts attach approvals to the driver display turn and exact tool-call
ID. After reconstruction, approvals without a native association keep empty
turn/item IDs. Allow once,
allow always, and deny use only the option IDs/kinds actually offered; cancel
returns the native cancelled outcome. Deny and stop sends the native rejection
then asks to interrupt. A terminal update for the exact wire tool-call ID
withdraws its pending request. The approval reason uses the native security
warning when present, with the CLI's auto-review escalation detail as a
fallback.

The approval model marks the prompts of an approval's turn only when the approval names
its exact display turn. A reconstructed approval without a native association marks
none; it does not guess a turn.
Structured questions are disabled through the native configuration; an
unexpected reserved question callback receives clarification feedback as an
unsupported-method error, not a user decision.

Antigravity CLI discovery and shared Google credential ownership belong to
[Agent Runtimes](agent-runtimes.md#antigravity-lifecycle).

## Goose execution approvals

Before a session opens, the Goose driver offers the three modes defined by
Goose 1.64. **Allow all** (`auto`) automatically approves tool calls. **Ask
each time** (`approve`) asks for each tool call and **Smart approval**
(`smart_approve`) asks only for sensitive calls. Goose's own tool rules still
apply. The picker uses the saved session mode or, for a new Task, the configured
Goose mode. If no mode is reported, **Goose default** leaves the choice to
Goose at startup.

An open session supplies the actual list of modes and the current value. The
driver checks the selected mode before sending input. Only **Caffold decides**
pairs `approve` with the Caffold reviewer. Native `approve` asks the person.
A response selects the exact one-time option offered for that RPC. Caffold
does not offer to write a permanent Goose grant. Cancel and stop retire the
pending request. A replacement child must ask again.

See [Goose lifecycle](agent-runtimes.md#goose-lifecycle) for provider and
session ownership.

## Git Mutations

Git review has no controls for staging, committing, merging or pushing.
**Fetch** in Git Log updates the remote-tracking default branch. Preparing a
Pull Request Task fetches and verifies the selected head under Caffold's own
refs. Both operations leave the working files and index alone. Branch and
checkout changes during isolation follow the
[managed worktree lifecycle](worktree-lifecycle.md#isolation-preparation).

## Terminals

A Task or Section terminal is a login shell running as the user who runs the
Caffold backend, with no approval step for what is typed into it. A registered
device can direct an agent to run commands and approve them. It can also
use a terminal with no separate setting. Disconnecting the browser ends
its attachment to the shell. The shell can keep running.

Opening, killing, and attaching to a terminal require an `Origin` that matches
the request's `Host`. Browsers let any page open a WebSocket to any address
without CORS, so the backend checks the origin itself; the same check keeps
another site from starting or killing a shell. [Terminals](terminal.md) owns the
routes and lifetime.

## Language Servers

A language server runs the project's own code: rust-analyzer runs build
scripts and procedural macros, and typescript-language-server loads the
project's TypeScript and its plugins. Caffold starts one only for a repository
the person turned on, in a language they turned on in Settings, so it runs
under the same trust as an agent running commands in that working tree.

- Caffold runs only a server it finds in the project or on `PATH`; it never
  downloads one. Asking an agent to install a server starts an ordinary Task
  in the home folder whose commands go through that Task's usual approvals.
- Turning a language or a repository on or off, and looking for a
  repository's failed servers again, require an `Origin` that matches the
  request's `Host`, since they start or end processes.
- A definition or reference outside the browsing root comes back with its file
  name only, never its path.

## Prompt Attachments

The browser uploads a prompt's files into the Task's effective working
directory; that directory and its layout are described in
[Send files with a prompt](../product/workflows.md#send-files-with-a-prompt).

- An upload is a `PUT` to `/api/tasks/{thread}/uploads/{folder}/{name}`, and
  discarding a send is a `DELETE` of `/api/tasks/{thread}/uploads/{folder}`.
  Neither is a request a browser sends to another site without a CORS
  preflight, and Caffold grants no preflight.
- Caffold writes only below `.caffold/uploads/` in the Task's working
  directory, which must lie inside the server root. The folder must have the
  send-folder form, and a name must be a single path segment: no separators or
  control characters, not `.` or `..`, and at most 255 bytes.
- Every directory on the way must be a real directory; a symbolic link is
  refused rather than followed. A file is always created new and never
  replaces one already there, and the `.gitignore` in `.caffold/uploads/` is
  written only when nothing by that name exists. A body over 5 GB, one the
  browser abandons, or one still arriving when the server stops leaves no
  partial file. A discard removes only one send's folder.
- Before writing, Caffold refuses an upload that would leave less than 10 GB
  free on the disk holding the working directory. A body that does not declare
  its length counts as 5 GB.
- A prompt names a picture for the agent to see only by its upload path.
  Caffold refuses anything that is not a plain uploaded file, and reads its
  first bytes to confirm a PNG, JPEG, GIF, WebP, or AVIF picture of at most
  10 MB before an agent receives it.

## Worktree Deletion

Caffold requires a matching `managed_worktrees` record for the UUID path under
the managed root. Ordinary Archive checks the live Git common directory,
branch and clean state. [Broken Task deletion](worktree-lifecycle.md#broken-task-deletion)
requires a verified diagnosis and confirmation for that worktree.

Dirty managed worktrees block ordinary Archive. Explicit **Discard changes and
archive** requires confirmation and rechecks UUID ownership and native closure;
the [worktree lifecycle](worktree-lifecycle.md#explicit-discard-and-archive)
owns that operation. External or merely cwd-derived worktrees are never deleted
by Caffold. Archive retains the managed branch and record so Restore can recreate
the same owned path.

## Static previews

The main application and the preview listener use different ports. All
previews on one listener share a browser origin and can affect each other's
storage. A preview ID selects files. Each request requires the same valid
device cookie as the main application on that hostname.

The registered browser gets preview addresses from `GET /api/previews`.
The [link in the message](agent-runtimes.md#preview-tools) identifies the
preview and page without providing an origin. The catalog chooses the address
from the request host:

- `127.0.0.1` and `localhost` get the local URL.
- A `*.ts.net` hostname gets the confirmed Serve URL when it matches.
- Any other hostname gets `https://<hostname>:<port>` with the saved
  `previewProxyPort`. A browser can register there only over HTTPS, and its
  device cookie reaches every port of that hostname.

A host without an address leaves its previews unavailable. The port is one
server setting for every such hostname. Caffold neither opens it nor checks
where it leads. Only the preview listener serves files.

The agent tools and conversation details are scoped
to one conversation. [Settings](frontend.md#settings) can list and delete
registered previews across the host. The provider governs direct agent file
operations.

The listener serves registered IDs with GET and HEAD. It rejects traversal
and symlinks, has no application API or directory listing, and sends
`Cache-Control: no-store`. The separate origin isolates localStorage and
IndexedDB. It does not isolate cookies by port or prevent cross-origin form
submissions. The application's preview deletion routes check Origin and Host,
including the port.

## Tailscale Assumption

Tailscale Serve supplies a private route to the host. The URL and QR code
carry no pairing key or browser session. The backend derives status from
the local Tailscale CLI. Private HTTPS port 443 proxies to the local
Caffold server.
When enabling Serve or starting with its own active 443 mapping, Caffold
reuses the preview listener's existing private HTTPS mapping on the same
host. If none exists, it picks the first free Serve port starting at 8443.
A restart keeps the existing port even if an earlier one becomes free.
Each change checks the target and root handler for its port.
Foreign targets and paths are left alone. Only a confirmed pair supplies a
Tailscale preview URL.
Registered browsers can read status and the private Tailnet URL remotely.
Serve changes require a loopback Host and, for browsers, the matching Origin.
Status carries a failure's detail as the log records it: the command,
Tailscale's own output, and what Tailscale reports about the host.
The read-only QR resource accepts only a bounded canonical `https://*.ts.net/`
address and returns a fixed SVG image; it cannot change Serve state or encode an
arbitrary payload. Funnel, arbitrary targets, ACLs, and account administration
are not exposed.

## Voice Chat

The server stores call credentials separately in `voice-chat/keys.json`.
Saving a key makes no request to the provider. Loading Google's voice
catalogue requests its preset list.

Each preview request requires a registered key. The server reuses generated
samples across devices in `voice-chat/previews/<sha256>.pcm` under the
data directory. The file name depends on the provider, model, voice ID,
language and exact sample instructions and sentence. It excludes credentials.
On a miss the provider receives the fixed sample request without microphone
audio or Bot context. GPT-Live also receives synthetic silence to advance the
audio stream. Only a completed stream produces a file. Samples remain until
removed, even after a prompt or key changes. Removing a sample allows the
next request to generate it again.

Starting a call automatically shares a short excerpt of recent direct
chat and retained call transcripts with the selected voice service, even
if earlier calls used another provider. It excludes agent-delivered
prompts, tool events, progress reports and attachments. The service also
receives microphone audio, background the Bot provides and its updates.
Caffold keeps [text transcripts](agent-runtimes.md#bot-voice-calls)
and discards call audio. Provider charges and retention are separate.
The calling window authenticates its audio socket with a per-call secret.
Other windows can view text and end the call. Connection failures can
include an HTTP status, a WebSocket close code or a service error code.
The driver discards provider error bodies and credentials from these reports.

While a call is reserved, the Bot's own approval requests go through
the existing permission mode and reviewer. If a request still needs a
decision, Caffold selects the first option the driver offers in this order:
deny, cancel, then deny and stop. The last option can end the Bot's turn.
When that answer succeeds, Caffold tells the voice model about the stop
on the same call. Human-only requests, requests without any of these
options and failed deliveries stay available for human review.
After the call, ordinary review applies to the Bot's wrap-up too.

During live conversation, `list_pending_approvals` returns other Bots' and
Tasks' pending cards across workspaces once review has finished and a
person can answer. The Bot chooses how to describe them.
`respond_to_approval` uses the caller's decision, original Task and approval
IDs, and the choices offered on that card. An answer claims the same pending
request as a screen action. Pausing disables both tools. Resuming asks the
Bot to check again.

## Voice Input

- The browser sends microphone audio only to its same-origin Caffold host.
- The backend bounds duration and request size, accepts only the browser's
  16 kHz mono 16-bit PCM WAV contract, processes samples in memory, and never
  persists raw recordings.
- Whisper transcription is host-local. Its model download starts only from an
  explicit Settings action and uses a pinned URL, byte length, and SHA-256
  checksum.
- When OpenAI, Gemini, or Grok is selected, the backend sends each recording to
  that provider's API with the saved key and the saved keyword list. Gemini
  interactions are created with `store: false`.
- The keyword list lives in the data directory's `voice/keywords.json`. Settings
  responses return it; Whisper does not use it. If the file cannot be read,
  settings reads and cloud transcription fail as unavailable rather than send a
  recording without it.
- Saved API keys live in the data directory's `voice/keys.json`, with an
  owner-only directory (`0700`) and file (`0600`); a symbolic link at that path
  is refused. API responses report only whether a key is configured. Keys are
  not written to logs or error messages, and provider error bodies are not
  relayed.
- Downloading or deleting the model, selecting a provider, saving or removing a
  key, and saving the keyword list require a same-origin request.

## Fonts

- A preset font downloads only from an explicit Settings action. The backend
  fetches the catalog's pinned upstream files or release archive. It checks the
  transfer length and SHA-256 and, for an archive, the selected regular-file
  members against their own pins. It publishes a preset once every face, the
  license, and any gzip copies are ready.
- An uploaded font is at most 100 MB. The backend reads its format from the
  file's first bytes, keeps only one TrueType or OpenType font, and parses it
  for its name, weights, style, and widths before storing it under a directory
  it names itself; the uploaded file name is never used as a path.
- Font files are read by their SHA-256, and their responses carry no CORS
  headers, so a page of another origin cannot draw with them.
- Downloading, cancelling, and deleting presets, and uploading and deleting
  fonts, require a same-origin request.

## Web Push

- Subscription mutations require a registered device and a same-origin
  request. A Push installation has its own identity and revocation state.
- The existing Caffold database persists browser Push endpoints, subscription
  keys, revocations, and the server's VAPID private key. API responses and
  frontend assets never expose the private key or active subscription secrets.
- Endpoints, subscription keys, and the VAPID private key are not written to
  application logs. Delivery diagnostics identify only a short installation ID
  and sanitized outcome.
- Delivery makes an outbound HTTPS request to the browser vendor's Push Service.
  The provider receives the endpoint, Web Push headers, and encrypted payload.
  See [Notification privacy](web-push-notifications.md#notification-privacy-and-navigation)
  for which Task data can appear on the device.
- A notification that a Task is waiting for an answer carries the same Task
  identifier, name, and tag, and nothing of the request itself. The command,
  tool, requested profile, cwd, network destination, and reason a person reads
  in the conversation are never sent to a Push provider or shown on a lock
  screen.
- Push delivery failure never changes canonical Task state or foreground SSE
  behavior, and never resolves, withdraws, or delays an approval.

## Browser viewing and password requests

A registered device can open an active Task's browser view.
The WebSocket checks the caller's origin. Each frame carries the current
request status. The stream continues during input, so a site can show key
highlights to every viewer of that tab. While a native dialog blocks the page,
the stream sends the dialog's message instead of a frame.
The host locates Chrome on loopback and verifies its launch marker and browser
generation before attaching to a tab.

A password request binds the Task, browser, tab, main-frame document, exact
HTTP(S) origin and original controls. The form shows the origin. Submission
claims a pending request once, including when two devices send it at the same
time. Passwords go directly to the host and then to the site. The agent sees
the request ID and one of `applied`, `failed`, `expired` or `incomplete`.
A lost response after a possible application requires inspecting the site.

For a fixed numeric keypad the agent supplies ten viewport points in digit
order, from 0 to 9. The host binds them to distinct buttons and checks any
readable digits. Before each click it checks that the same buttons are enabled
at those points and their digits still match. A change stops entry. The host
cannot detect a site swapping only the images on the same buttons. Keypads
that rearrange during entry, passkeys and hardware keys require the site's own
user interaction.

The host checks the original document while streaming and again on submission.
A request waiting without a viewer does not poll the tab. Pending requests
expire after ten minutes or when the Task leaves active membership. Restarting
the host invalidates its outstanding requests. A live CLI session and its saved
login can survive the host restart.
