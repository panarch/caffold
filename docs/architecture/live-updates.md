# Live Updates

Caffold multiplexes backend-owned live observations through one physical SSE
connection per visible Task Workspace tab. Task List, Bot List, Task Detail
and filesystem Watch consumers use live events alongside REST reads and
mutations. The selected Bot's subscribed Tasks and the workspace's board and
current schedules arrive as live snapshots. A shown terminal uses its own
WebSocket
([Terminals](terminal.md#http-and-websocket)).

## Gateway contract

`GET /api/live` opens the tab's physical stream. Its first event is
`gateway-ready` with a server-generated `connectionId`. Only the device that
opened it can change its subscriptions. [Device revocation or expiry](security-and-approvals.md#device-registration)
ends the stream. The browser publishes
the complete desired logical subscription snapshot to
`PUT /api/live/{connectionId}/subscriptions`:

```json
{
  "controlRevision": 4,
  "taskList": { "generation": 1 },
  "botList": { "generation": 2 },
  "workspaceBoard": { "generation": 1, "workspaceId": "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d90" },
  "workspaceScheduleList": { "generation": 1, "workspaceId": "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d90" },
  "scheduleCalendar": { "generation": 1 },
  "voiceChat": { "generation": 1, "callId": null },
  "botTaskList": { "generation": 1, "botId": "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d91" },
  "taskDetail": { "generation": 3, "taskId": "task-id" },
  "watches": [
    {
      "subscriptionId": "watch-1",
      "generation": 2,
      "path": "logical/path"
    }
  ]
}
```

The control request must be same-origin. `controlRevision` is positive and
orders complete snapshots for one connection; an older or repeated revision
does not replace newer desired state. The browser therefore gives every
snapshot it sends, the first one after `gateway-ready` included, a new
revision. Each list and Task Detail have at most one logical subscription.
Watch is a set because independently active consumers may watch different
canonical scopes. A Watch `subscriptionId` is unique within the snapshot.

Each logical subscription carries its own positive generation. Replacing a
Task, retrying one channel, or changing a Watch scope advances only that
channel's generation. A late event or disposer cannot affect the replacement
generation. A physical reconnect receives a new `connectionId`, and the
browser republishes its current complete snapshot without changing logical
generations.

All logical output uses the `live-update` SSE event. Its JSON envelope contains
`channel`, `generation`, `type`, and an optional `payload`. Watch output also
contains `subscriptionId`. `channel-open` makes one logical channel ready;
`channel-error` terminates only the named channel generation. Its payload
carries a `message`, and the API error `code` when a refusal ended the channel.
Task and Watch event types and payloads otherwise retain their domain
contracts.

EventSource hands a page only whole events, so a message larger than 32 KB
goes out as consecutive `live-update-part` events that a browser on a slow link
sees arriving. Each part's data is a header line with the message's `channel`,
`subscriptionId` for Watch, `generation`, the part's `index`, and the `count` of
parts, then a line with that part's piece of the message's JSON. The pieces in
order join into the message, which the browser handles as a `live-update`.
Parts of one message keep their order; other subscriptions' messages may come
between them. The browser ignores parts of an older generation and drops a
message whose parts arrive out of order or that a new connection cuts off.

The physical stream sends one comment heartbeat every 15 seconds. Replay and
`Last-Event-ID` are not provided. Reconnection reconstructs current state from
the full subscription snapshot and each domain's initial snapshot or ready
event.

The server writes one `caffold::live_updates` log line as each physical stream
arrives, naming its `connectionId` and the browser by its shortened
`User-Agent`. The `caffold::foreground_recovery` line names the browser the
same way ([Frontend](frontend.md)), so the streams of a slow return can be
matched with its diagnostics.

The backend owns one independently cancellable producer and bounded queue per
logical subscription. A changed descriptor replaces only its producer; an
unrelated producer error does not end the physical stream. Dropping the SSE
response unregisters the `connectionId`, cancels all channel producers, and
makes later control requests for that ID fail.

The gateway sends `display-locale-changed` to connected workspaces after
a changed host language has been saved. Each client reads the current host
setting on that event and on `gateway-ready`, including after reconnecting.
A later read supersedes earlier responses. Applying the locale updates the
mounted components in place.

## Bot List

The first visit to Bots subscribes to `bot-list`. This subscription can coexist
with `task-list` and remains open when another workspace tab is selected.
Its generation is independent. A `bot-list-snapshot` carries the ordered rows
returned by `GET /api/workspaces`, including groups with no members. Each
group has `workspaceId`, `name` and `bots`. Each Bot includes its `workspaceId`,
public `botId` and the underlying Task's `taskId`. Membership and order come
from the store. The server observes changes before the first read,
coalesces refreshes and publishes only changed snapshots. It omits Bot rows
from Task List events.

The Bot conversation uses the same single `task-detail` channel as a selected
Task. Direct entry to Board or Files with a Bot resolves the Bot through Bot
List and defers Task Detail until the floating conversation first opens.
Switching from Conversation to either tab keeps its subscription without
marking replies read while the conversation is folded. Opening the workspace
alone requires neither Task Detail nor a Bot's subscribed Tasks.
Switching the detail or retrying the Bot list leaves the other list subscribed.
Deleting a Bot ends its open detail and refreshes Bot List.

## Subscribed Tasks

Bot detail requests `bot-task-list` by public `botId`. The channel stays
bound across Conversation, Board and Files and while the popover is closed.
Changing Bots replaces it. Leaving detail releases it. Each browser has
its own generation. These UI choices leave the [Bot's subscriptions and
event delivery](agent-runtimes.md#bot-subscriptions-to-tasks) intact.

The server listens for membership, placement, removal and Task publications
before reading the store. It joins the subscribed IDs to active regular
Tasks, Sections, worktree records and available runtime observations without
opening Task Detail or depending on a Task List consumer. Each open or
reconnect yields a full `bot-task-list-snapshot` with `botId`, `sections`
and `unsectioned`. Sections contain `id`, `name` and the same Task rows
as Active. In stored Section order, each nonempty Section lists its pinned
Tasks in pin order and then its other Tasks in position order.
The popover lists `unsectioned` Tasks last. They use the same row format
and open in recovery, where the destination loads the available actions.

A row publication patches the corresponding Task. As in
the Active list, a late detail revision cannot replace a newer one. Changes
to membership or order require a fresh read. Only a changed result produces
another snapshot. A missing Bot or lost receiver ends just this channel.

## Current schedules

Bot and workspace detail share one `workspace-schedule-list` subscription
by `workspaceId`. The server observes changes before reading the first
`workspace-schedule-list-snapshot`. It carries `workspaceId` and all remaining
`schedules`, including `botId`, `botName`, name, local start, zone, structured
recurrence, optional issue ID and next UTC instant.

The server compares snapshots when schedules change, advance or transfer,
when issue links change and when owners move, change names or leave.
It sends only changed snapshots. A reconnect starts with a fresh snapshot.
[Prompt submission](agent-runtimes.md#bot-schedules) continues when all
browsers disconnect.

Bot history uses `GET /api/bots/{id}/schedule-runs?days=...` on demand. `days`
lists the UTC RFC 3339 instant at which each day starts in the browser's time
zone, then the end of the last one, separated by commas. It covers up to 43
days, which is six weeks with room for a clock change. A longer or unordered
list returns 400. Each day has one entry for every schedule attempted in it,
with the first and last attempt, their count and how many were rejected or
unconfirmed. `earlierAt` is the latest attempt before these days, from which the
client reads on without asking for days that have none. An open history has no
live subscription or polling.

`GET /api/bots/{id}/schedules/{scheduleId}/runs?days=...&limit=...` returns the
attempts themselves, the rejected and unconfirmed ones first and then the rest,
each from the latest. `more` tells whether the limit left any out. There is no
cursor. The client raises the limit and reads from the start again, so an attempt
recorded in between causes neither a gap nor a repeat.

Both the live list and run history omit prompt text. On opening a schedule
or expanding a run, the client reads `GET /api/bots/{id}/schedules/{scheduleId}`.
It returns the same detail as [`read_schedule`](agent-runtimes.md#bot-schedules).
Expired and replaced schedules remain readable. A missing schedule and one
owned by another Bot both return 404.

## Voice Chat

Every workspace window subscribes to `voice-chat`. The first frame after
opening carries a snapshot of the active call or an empty state. A window
viewing the active transcript supplies its `callId` and receives current
lines from the transcript before subsequent indexed edits. Other windows
receive state and history or settings changes. Audio travels on the calling
window's own [WebSocket](security-and-approvals.md#voice-chat).

The active call carries `status` for controls and `progress` for the detail
view. Progress goes from `preparing` to `connecting` when the Bot supplies
context, then to `waiting` when the voice session opens. The first audible
output or nonblank Bot transcript clears it for the rest of the call.
While paused or reconnecting, progress is null. It lives only in memory.

## Schedule calendar

`GET /api/schedule-calendar?days=...` returns the runs and reservations of each
day for every Bot, or for one with `botId`. `days` is the same list as for
[Bot history](#current-schedules). An unknown Bot returns 404.

- `runs` holds what each schedule did in the day, by `attemptedAt`, in the same
  form as history.
- `reservations` holds the first and last instant still ahead of each remaining
  schedule in the day, and their count. An overdue schedule contributes its
  stored next instant, then only occurrences after the current time, as
  [submission](agent-runtimes.md#bot-schedules) does.
- `schedules` names each schedule the days refer to, with its current owner.
  Ended and replaced versions appear for their runs.
- `botIds` lists the Bots with any schedule, ended versions included, whichever
  days are asked for. A Bot whose schedules all moved to another is not in it.

The answer grows with the number of schedules, never with how often they run.
One read transaction supplies all of it, so an occurrence never appears as both
a run and a reservation. Between the advance and the recorded outcome it can
briefly be in neither. If a rule cannot be expanded, that schedule keeps its
stored next instant and the server logs the failure. Prompt text and conditions
come from the same schedule detail as above.

A calendar on screen holds the `schedule-calendar` subscription, which carries
no snapshot. The server subscribes to changes before `channel-open`, and the
client reads its days then and after every reconnect. Each
`schedule-calendar-invalidated` means a schedule, a recorded outcome or a Bot
changed, and the client reads the days again. A change during a read leads to one
more read after it. When the channel is refused, the client still reads its days
once over HTTP.

## Workspace board

Only the Board tab requests `workspace-board` with the `workspaceId` and a visit
generation. The server subscribes before reading, then sends a complete
`workspace-board-snapshot` at entry and reconnection. This contains open issues,
their cells, `boxId`, `listId`, `listPosition` and `botId`, labels in display
order, all label sections, boxes and lists including empty ones, and linked Task
states. Directed pairs (`sourceNodeId`, `targetNodeId`) include every
connection among these open issues, boxes and lists, even when the graph
hides an endpoint or a connection inside a joined run. Renaming a label section or changing list membership,
order or `joinLeft` updates the snapshot even when all cells stay put.
Each box and list includes its direct `parentBoxId`. Changing only this
field also produces a new snapshot.
The [schedule channel](#current-schedules) supplies remaining schedules, and
[Bot List](#bot-list) the name and state of each assigned Bot.
Neither Task List nor the subscribed Tasks popover needs to be open.

A committed change or a linked Task update triggers comparison with the
last snapshot. Task-only publications can identify the `changedTaskId`.
When a change affects only details or closed issues, `workspace-board-invalidated`
lets the client refresh the open read, optionally for a specific Task.
The browser requests `GET /api/workspaces/{id}/issues/{issueId}` for a detail and
`GET /api/workspaces/{id}/closed-issues` for 20 closed issues at a time. Pass
`nextCursor` as `cursor` for older issues. A confirmed `DELETE` on the
detail route rechecks that the issue is still closed in the same workspace.
The detail includes incident pairs in both directions. Resolve other
issues, including closed ones, in `neighbors` and containers in `lists`
and `boxes`.

## Task channels

Every agent's session changes reach the Task List and Task Detail channels
through one driver that runs from server start, whichever agent is reachable.
Task List subscribes to its event receivers before loading the canonical
runtime snapshot. Its first domain event is `task-list-snapshot`, followed by
Task update, removal, placement, Section composer-setting, refresh, and sync
events observed after that boundary. If a Task List receiver lags, or a
published Task cannot be turned into a list row, the producer ends instead of
skipping it, and its generation receives `channel-error`. The browser then
reopens the channel and reloads the list, so the new snapshot and list
response cover what was missed. The server publishes each list change, a
`task-placed-at-top`, `task-removed`, `task-updated`,
`section-composer-settings` or `task-list-refresh`, only after storing it, so a
list request already under way when one arrives may have read the list before
it. The browser applies what the event carries, discards that response, and
reads the list again; every caller waiting on the load receives the newer
answer.

Bot List, Subscribed Tasks and linked Tasks on the workspace board use the
same approval status as Task List and Task Detail, including on first load
and reconnect. The server sends `waitingOnApproval` only while a person
can answer a request for that Task.

Task Detail retains the existing viewer lease, agent subscription, bootstrap,
sync, and event projection owners. A Task Detail channel opens with a
`task-sync` whose reason is `stream-bootstrap`, sent before anything published
after the subscription. For a conversation the session already holds, that
bootstrap carries the Task record, composer settings, context usage, and the
agent's commands without the conversation: no events, no extent, `eventRevision`
0, and `historyLoading` set. The page itself follows at once as a `task-sync`
with reason `stream-page`. The bootstrap stays small whatever the conversation's
size, so the browser's wait for it measures whether the channel answers, not how
long a page takes to arrive. If the session has no conversation or its last
read or subscription failed, the channel opens with a loading answer.
The session asks the current agent for the conversation and sends its page
or a `canonical-source-error`. Status reports received during the open are
folded into the page before it reaches viewers. A worktree diagnosis can
travel in the bootstrap itself.

Opening the channel again, including through Retry, gives a failed session
another attempt. A direct Task Detail GET after a failure waits for the
current result so a REST fallback can display the conversation. Viewers that
stay connected receive the recovered page even when the agent is idle.

A Task switch replaces the logical Task Detail generation while the physical
SSE connection remains open. Browser
reconnection does not by itself invalidate the provider conversation cache; its
retention and membership rules belong to [Agent
Runtimes](agent-runtimes.md#backend-reconciliation).

A change beside the conversation, to the Task's status, activity, background
work, title, composer settings, context usage, the agent's commands, or whether
it is seen, reaches viewers as `task-state`: the session revision, the Task
record, its composer settings, its context usage, and the agent's commands,
without events. The conversation's start, a turn's start or end, and every
reread of canonical history reach them as a full `task-sync`, and conversation
items as `task-event` deltas. Task List takes its row from either publication.

The Task or Bot detail carries `previewCount` in both `task-sync` and
`task-state`. Caffold counts the conversation's preview records when it
builds the detail. Creating or deleting a preview publishes the updated
state. Reading the list and editing a title or description leave the count
unchanged. When viewers only have recorded history, a deletion refreshes
that history through `task-sync` with reason `preview-deleted`.

A Task or Bot is unseen while its latest completion is later than the latest
one seen. Every turn that ends moves the latest completion, and marking the Task
seen moves the latest one seen up to it. A turn that ends in an
acknowledgement, as [Web Push](web-push-notifications.md#delivery-path)
recognizes one, moves both when the Task was not already unseen.

Marking a Task seen moves its session's revision on before that `task-state`
goes out, so no state published earlier brings the Task back unseen. A session
that does not hold the conversation yet publishes nothing; its first snapshot
reads the Task as it is. A Task whose viewers read its recorded history hears
it as that history's `task-sync` again, with reason `task-seen`.

All drivers implement steering; Task state has no separate steering capability.
Prompt HTTP responses carry
`taskId`, `turnId`, `userMessageId`, the steer result, and the session
`revision` that recorded the prompt, null when the agent's connection changed
first. The browser uses that exact accepted identity to hand its optimistic
message to the ordinary conversation projection, and the revision to tell when
Task state includes the composer settings a started turn recorded. A prompt
that starts a turn also publishes a `task-state` at that revision, so viewers
receive it even when no agent report follows, as when the turn ended first.

An idle Task or Bot also publishes `task-state` after the agent confirms a
settings change from the Composer or an MCP tool.
Full detail and state frames show the same settings. On resume the agent's
reported model and effort take precedence over cached values. A direct change
advances the session revision without inserting a conversation item or
advancing the event revision. A late HTTP result cannot replace a newer frame.

When a driver discards its display conversation, the backend clears the
projection and publishes its replacement with `eventResetRevision` and
`eventEpoch`. The browser removes previous membership while preserving deltas
published after that boundary. A backend incarnation has a new epoch; ordinary
transport reconnects keep the epoch and older loaded pages. These fields belong
to conversation publication, not input control.

If either Detail broadcast receiver lags, the producer installs fresh receivers
before capturing a cached snapshot and emits `task-sync` with reason
`stream-recovery`. The same viewer lease and logical channel continue, and new
publications remain queued behind the snapshot. This delivery repair does not
invalidate provider history or initiate `thread/resume`/`thread/turns/list`.
Actual Detail EOF sends a `channel-error` for that generation so the browser can
resubscribe while other channels keep using the same physical connection.

A Task Detail channel streams only an active Task. For an archived Task, or
one Caffold has no record of, the channel is refused with that Task's refusal
code, `task_archived` or `task_not_found`
([Agent Runtimes](agent-runtimes.md#archive-and-permanent-deletion)). The
producer subscribes to Task List removals before it reads the Task's record. A
removal of its Task, or a removal its receiver fell behind on, makes it read
where the Task is now: a Task no longer active ends the channel with that
refusal, and one restored in the meantime goes on streaming. Removals are heard
before the Task's own events, so nothing the Task publishes after leaving the
list goes out first. The browser does not resubscribe a refused Task
([Frontend](frontend.md)).

## Filesystem Watch

Native filesystem watches are invalidation sources, not a second filesystem or
Git model. Visible state is always reconciled through the RootedFs and Git APIs.
A Watch `ready` event contains the canonical logical scope and optional
repository root. A `change` event contains a monotonic revision, up to 128
changed logical paths, Git status/ref invalidation flags, and an overflow flag.
Native events are quiet-debounced for 250 ms with a maximum batch latency of
one second. Overflow or an event that cannot be classified requests a full
reconciliation of the active scope.

Repository worktrees are watched recursively together with relevant linked
worktree/common Git metadata. Non-repository directory scopes are watched
non-recursively. Canonical scopes are reference counted by the backend, so
multiple logical subscribers may share one native watcher without sharing
selection or request state.

Each canonical scope's native watcher runs on the scope's own thread, which
registers the scope's paths and drops the watcher after the last subscriber
leaves. A subscription receives `ready` only after that registration
completes. The server's request threads never wait for a native
watcher to start or stop, and the backend's list of scopes is locked only to
find or change an entry, so a native watcher that never finishes starting or
stopping holds up only that scope's subscribers. Once the last of them leaves,
a new subscription to the same scope starts a new native watcher.

The backend also publishes the set of open canonical scopes, changed under the
same lock as a scope is added or removed. The language server supervisor reads
it to tell which repositories a screen shows; see
[Language Servers](language-servers.md#lifetime). It never reaches into a
scope's watcher or subscribers.

Paths outside the configured RootedFs boundary, including traversal and symlink
escapes, are rejected. Native watcher failure does not start polling. Active
surfaces retain current content and expose manual Refresh or Retry.

Filesystem event kinds are not domain semantics. Create, modify, remove, and
rename events invalidate affected file data. Repository worktree paths are
checked in one `git check-ignore --stdin` batch: an ignored-only batch may
invalidate loaded file data but does not invalidate Git status. Index changes
invalidate status; `HEAD`, refs, and `packed-refs` invalidate status plus
ref-derived Compare or Log data. Other internal Git object and lock events do
not refresh the UI.

Bot Files watches its root and each visible expanded folder while the tab
is active. The selected file keeps its containing folder watched even when
the branch folds. If `files/` is missing, the page watches for its creation
without listing the workspace directory. On registration and reconnection
the page rechecks the listing and any file open in that folder. Changes to
a sibling refresh only the listing. When the tree exceeds the gateway's
64 Watch subscriptions, Files offers manual refresh for the whole tree.
Leaving Files cancels pending reads and releases the subscriptions.

The Task current-plan projection uses the same invalidation contract. Its REST
response supplies the deepest existing logical directory on the path from the
Task cwd through `.caffold/plans/current`. The browser watches that
`watchPath`, rereads `GET /api/current-plan` after relevant changes, and moves
the subscription deeper as directories appear or back outward as they are
removed. A Watch event never supplies plan existence, title, or progress. The
first ready event triggers one reconciliation to close the initial
read-to-registration gap. A failed read keeps the last accepted projection;
while no Watch is subscribed, the browser watches the Task cwd so its ready,
reconnect, and change events retry the read. A Watch interruption lasts until
the current Watch reports ready or a change, which also rereads; a successful
read alone never clears it. Leaving Conversation or replacing the Task releases
the subscription and invalidates pending reads.

## Frontend ownership and recovery

`frontend/pages/(task-workspace)/live-updates.ts` is the workspace-scoped public
owner. Its private lifecycle graph owns physical connection attachment,
visibility suspension, native reconnection grace, silent-connection
replacement, replacement of a connection that stopped delivering, bounded
replacement, and automatic retries once that is spent. The Task Workspace
injects this capability into Task List, Task Detail, Integrated Review, and
Git; no global store or browser-wide worker owns the connection.

A browser `error` on the physical connection waits eight seconds for the
browser's own reconnection unless the source is already closed, then replaces
it. A connection that sends no `gateway-ready` within its eight-second limit is
silent instead: the browser is not reconnecting it, so it is closed and a fresh
one opens at once. If that one is silent too, the attempt ends and the next
attempt follows the bounded retry delays. Each attempt allows two silent
connections, so the bounded retry is spent after the same number of attempts
whether connections fail or stay silent. The connection is then unavailable,
and while the page is visible a fresh attempt follows after 5, 10, 20, and then
every 30 seconds until one connects; Retry starts one at once, and a connection
that delivers again starts those delays over. Logical consumers hear of the
trouble once per attempt, when its first connection fails or goes silent. The
owner also reports each physical connection's opening, first answer, and end;
the Task Workspace raises those reports for the App Shell's foreground recovery
diagnostics ([Frontend](frontend.md)).

A subscription snapshot that gets no answer within thirty seconds fails its
connection like any other failed snapshot. From the moment a snapshot is sent,
every channel it carries must open before the connection goes eight seconds
without delivering anything. Every delivery, each part of a large message
included, starts that limit again, so an opening queued behind a large message
on a slow link waits for it. The server opens each channel it is given before
sending anything else on it, so a channel that stays unopened while nothing
arrives means the connection has stopped delivering while requests still
succeed. That connection is closed and replaced through the bounded
retry delays, and logical consumers hear of the trouble. A replacement's
greeting does not show that channels open again, so that attempt ends only
when one does; a server that greets every connection but never opens a channel
spends the bounded retry and leaves the connection unavailable between
automatic retries.

Task List and Task Detail keep their domain lifecycles. Shared `tasks/stream.ts`
adapts those lifecycles to logical gateway subscriptions through a control graph
in which every wait ends on its own ([Frontend](frontend.md)), including
canonical reconciliation and stale-generation rejection. `frontend/watch.ts`
reference-counts listeners by gateway and logical scope, then maps each scope to
one Watch subscription.

Hiding the document or entering the App Shell's definite offline suspension
closes the physical SSE. Watch and Bot list subscriptions stay in the desired snapshot,
while Task List and Task Detail release theirs and keep only their context.
Returning to visible or starting foreground recovery opens a new connection
and republishes the snapshot. After the Task-store check, foreground recovery
resubscribes Task List. It also resubscribes Task Detail when its route is still
current. Opening another Task during the check establishes that Task's own
subscription through navigation. The App Shell owns the shared recovery
notice. A physical error is reported to every logical consumer, while a
`channel-error` affects only its named subscription.

Integrated Review uses filesystem invalidation for Files and Source, and
`gitStatusChanged` and `gitRefsChanged` for both Working Tree and Branch, since
each compares the working tree with a commit.
Shared Git listens only for ref-derived Compare and Log
invalidation. GitHub creates no filesystem Watch and performs no polling.
Switching shared Detail children releases the inactive child's logical Watch
subscription and invalidates its pending refresh generation.
