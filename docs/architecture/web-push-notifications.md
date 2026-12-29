# Web Push Notifications

Caffold can send a best-effort system notification when a managed task's
canonical active turn becomes `completed`, `failed`, or `interrupted`, when
an approval needs a person's answer, when a Task or Bot calls `notify_user`,
or when a device registers.
Notifications are disabled by default. The browser asks for permission only in
response to the user's explicit **Enable** action in **Settings →
Notifications**.

## Subscription lifecycle

Each browser installation generates a random UUID and stores it in
`localStorage` under `caffold:push-client-id`. The ID is not a credential. It
lets the backend idempotently replace that installation's endpoint and lets the
Settings page distinguish otherwise similar browsers with a short ID fragment.

Opening the Notifications setting reconciles the current browser
`PushSubscription` with the backend:

- an unknown installation with a live browser subscription is registered;
- an active server registration with no browser subscription is revoked;
- a server-side revocation tombstone causes any surviving browser subscription
  to be unsubscribed and is never silently cleared;
- only a later explicit Enable action creates a subscription and clears the
  tombstone.

The page represents unsupported, install-required on platforms where Web Push
requires an installed PWA, denied, permission-granted-but-not-subscribed,
syncing, subscribed, and disabled states. It also lists every active browser
installation. Removing an installation remotely writes the same revocation
tombstone as Disable.

## Persisted state

The `caffold.redb` database owns Web Push state in two application tables:

- `push_installations`, containing the client ID, generated installation label,
  endpoint, `p256dh`, `auth`, optional expiration, timestamps, and either active
  subscription material or a revocation timestamp;
- `push_vapid_keys`, containing the server's singleton VAPID private key and
  creation time.

The VAPID keypair is generated once. The backend derives and exposes the public
application-server key through `GET /api/push/config`; the private key is never
placed in repository assets, frontend assets, API responses, or application
logs. Installation-list responses omit the endpoint and key material, and
delivery diagnostics never log endpoints or subscription keys.

Subscription mutation endpoints accept bounded JSON and require an `Origin`
that matches the request `Host`. Endpoints must be credential-free HTTPS URLs,
client IDs must be UUIDs, labels and endpoints are length-bounded, and the
decoded Push keys are structurally validated. This remains within Caffold's
trusted-host deployment boundary; it is not a general account or authorization
system.

## Delivery path

Each native driver translates its live protocol into Caffold's shared session
events before Push sees it. The shared Task runtime handles one agent-neutral
`TurnEnded` path.

While applying that event under the session lock, the session reports whether
it is the first terminal transition for the current in-progress turn. A
canonical open or resume establishes the initial terminal-transition
candidate; replayed lifecycle events received before that baseline cannot
create one. A live turn start replaces the candidate, and an early idle status
clears the UI-facing active turn while retaining the candidate until its
completion arrives. Terminal turn projections cannot regress to in-progress.
Keeping these rules in the canonical session makes delivery independent of
provider ordering details. Known terminal replays, stale runtime generations,
non-terminal updates, and completions for an older turn while a newer turn is
active are rejected. The runtime maps only the three terminal statuses.

The runtime shares an in-memory set of muted (Task ID, turn ID) pairs.
Accepting a [worktree follow-up](worktree-lifecycle.md) adds the preparation
turn to the set. Canceling the follow-up or failing to start it does not
restore the notice. A [prompt tool](agent-runtimes.md#working-with-other-tasks-on-the-host)
can also mute a new turn. A [Task update](agent-runtimes.md#bot-subscriptions-to-tasks)
or [scheduled prompt](agent-runtimes.md#bot-schedules) that starts or queues
a Bot turn mutes its successful completion by default.
[Voice call inputs](agent-runtimes.md#bot-voice-calls) use the same rule for
preparation, delegation, permission checks and wrap-up.
The runtime takes the exact ID from the driver's start or queue receipt under
the recipient's mutation lock. An accepted Composer message steering the
same turn clears its mute regardless of how the turn began. Agent steering
leaves the policy intact. Successfully canceling a queued input removes
only that turn's mute. If a turn ends
before the receipt arrives, its push decision waits off the session event loop.
The first current terminal transition removes the pair
and skips delivery only for a successful completion. If the event is lost,
the entry can remain until the server restarts.

On completion, the session can attach a finished assistant
message that the current connection reported as final for the same turn. The
server can use a final message that arrives after it reconnects to a running
turn. The answer comes from the live report, before any merge with history.
When the current observation has no final answer, the notice carries the status
alone.

For both Tasks and Bots, a successful turn whose final answer is exactly
`[ACK]` after trimming outer whitespace skips the completion notice
regardless of who sent the inputs. The runtime compares the answer before
building the notification preview. Progress messages do not count.

The native driver identifies the final message before it reports the turn
end. Claude uses the live message ID on its normal message stop together with
the successful result. Grok uses the current turn's last contiguous assistant
message when the turn ends normally. If an intervening activity closes that
message or the driver misses part of the turn, Grok supplies no final message.

A question the agent is blocked on reaches the same delivery path from the
waiting list every driver registers on, whichever agent asked and whatever it
asked for. The list answers to the identity the question was asked under, so a
question that arrives again — which app-server replays for everything still
pending on `thread/resume`, which a Claude session reports when it is taken
up again, and which a Grok leader asks again when its session is loaded — lands
on the question already waiting and sends nothing. Only the
arrival that made a Task wait is delivered, and only for a conversation that
still belongs to an active Caffold-managed Task.

An explicit `notify_user` call uses the conversation bound to the MCP session.
Each call queues its own notice. A failure to enqueue any or all jobs returns
a tool error. Provider delivery happens asynchronously. For conversation notices the
Push service checks membership and reads the display name and Bot
ownership under the same store lock.

A successful [device registration](security-and-approvals.md#device-registration)
signals the Push service. The server can hold up to 64 such signals in memory
while the Task store starts. Each gets its own topic and tag. A full queue
or a failed delivery leaves the registration in place.

One bounded in-memory job is attempted per active subscription. Task and SSE
processing never waits for queue capacity or a provider response. The current
delivery bounds are four concurrent provider calls, a five-second connect
timeout, a fifteen-second overall timeout, no redirects, normal urgency, and a
24-hour TTL.

The Push `Topic` is derived from the Task conversation ID with the turn ID and
terminal status, or with the approval identity for a waiting Task. An explicit
message gets a fresh topic per call. The notification `tag` is derived from the Task
conversation ID alone: every notice about a Task takes the place of the
notification that Task already shows, and `renotify` makes it alert as a new
notification would. A device therefore holds at most one Caffold notification
per Task, which keeps the count under per-app limits such as Android's, past
which new notifications are dropped. A bounded in-process recent-delivery set
suppresses common replays. HTTP 404 and 410 delete the
subscription only when the stored client ID and endpoint still match the
attempted job; a replacement subscription cannot be deleted by an older
in-flight response. Other Push-provider, network, encoding, queue-capacity, and
shutdown failures are sanitized, reported, and dropped without changing
canonical Task state.

On graceful shutdown the sender closes and the current dispatcher drain bound is
three seconds, staying within the macOS wrapper's five-second termination
window.

## Notification privacy and navigation

A finished turn's encrypted payload contains:

- one destination ID, `taskId` for a Task or `botId` for a Bot;
- the turn ID;
- terminal status;
- the host display language when saved;
- the Task's Redb display name, truncated at a Unicode boundary;
- for completion, an optional bounded plaintext excerpt of the final answer;
- the deterministic notification tag.

A waiting conversation's encrypted payload contains only its kind, the
destination ID, the bounded display name, the saved display language, and the
same deterministic tag.
Which question is waiting is not sent at all: the approval identity travels
only inside the hash the Push `Topic` is made of, which is enough to tell two
questions apart and cannot be read back. The approval notification omits the
tool, command, requested path, working directory, network destination, and the
agent's reason.

An explicit notice carries `kind: "agentMessage"`, the same destination, name,
language and tag, and the agent's plain-text `message`. The server normalizes
whitespace, keeps up to 100 graphemes and appends an ellipsis when it cuts
the text. The 1,024-byte UTF-8 budget includes the ellipsis. The message can
appear on a lock screen.

For completion notices the server extracts the excerpt's plain text from
Markdown and normalizes its whitespace. The service worker displays it in the original
language as the body of a completion notification. It bounds the excerpt at 100
graphemes including any ellipsis. When there is no preview, the worker displays
the status in the host language, with English as its fallback. An excerpt can
appear wherever the device shows system notifications.
A missing Task name uses Caffold as the title. Notifications are shown even
when a foreground Caffold client is open.

For a conversation the worker requires exactly one destination ID and
builds the canonical `/tasks/<taskId>` or `/bots/<botId>` path. A device
registration contains only `kind`, a tag and the display language. The
worker supplies its fixed destination, `/settings/devices`. Click handling
accepts only these paths without a query or fragment. It focuses an open
Caffold window, preferring one already showing the destination, and posts
the path for that window to apply. It
calls `clients.openWindow()` once if no client accepts the focus and message.

The worker waits for the API to settle or for the destination to confirm
startup. A top-level navigation must match the exact URL of a single pending
`openWindow()` call. Once the app shell is ready and the document has loaded,
the window sends `caffold:startup-ready`. The worker accepts the signal only
from the window with that URL and the navigation's `resultingClientId`.
Without a match it keeps waiting for the API. It never repeats the call or
adds an identifier to the link.

Startup shows that a matching document exists. It cannot establish which
action opened it, whether the user saw it, or whether the API completed.
An API result received after startup can update diagnostics only.

## Accepted reliability limits

Delivery is deliberately best-effort:

- a terminal turn or a question can be missed while the Caffold backend is
  stopped;
- a transient provider or network failure is not retried;
- there is no durable queue, outbox, dead-letter state, startup catch-up, or
  persistent per-turn delivery history;
- an unexpected replay that cannot be matched to retained canonical turn history
  can produce a duplicate because recent-delivery suppression is process-local,
  despite the deterministic provider/browser identifiers;
- a question still waiting when the backend is replaced is announced again for
  the same reason, because the waiting list it is recovered onto is also
  process-local. It takes the place of that Task's notification and alerts
  again;
- VAPID rotation and reliable background subscription renewal are not
  implemented. Opening Notifications remains the explicit reconciliation path.

These limits keep Push delivery isolated from canonical task processing and
preserve the existing foreground SSE lifecycle.
