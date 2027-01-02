# Product Workflows

This document describes how people work with Bots and Tasks on one host.

## Connect another browser

Open the server at the address you intend to use. On another device, use
the private Tailscale Serve URL from **Settings → Remote Access** or your
own HTTPS address. The QR code opens the Tailscale URL. Registration
is a separate step.

Choose **Settings → Devices → Add device** in a registered browser and
enter the key in the new one. If no registered browser is available,
get a key [on the host](../../README.md#connect-a-browser). A separate
browser profile, a PWA with its own cookie store, or a different hostname
can require a fresh key, even on the same physical device.

If you lose a device, revoke its registration in **Settings → Devices**.
Remove its Push subscription separately in **Settings → Notifications**.
Other registered browsers keep working, including any you added from the
lost device. See [Device registration](../architecture/security-and-approvals.md#device-registration)
for session lifetime and recovery.

## Start and review work

You can ask a Bot to create and follow Tasks, then open a linked Task
from the workspace board to review the work. To start directly in the
Tasks workspace, choose an entry point below.

```text
Global New
        -> choose a cwd and a Codex, Claude, Grok, Antigravity, GitHub Copilot, Muse Code, or Goose model
        -> start a Task with that agent
        -> optionally prepare the same Task in an isolated worktree

Managed Section
        -> inspect Working Tree/Branch, Git, or GitHub at its repository root
        -> start an agent Task in the fixed directory or from Issue/PR detail
        -> preview an existing conversation ID and fork its conversation here

GitHub Issue or Pull Request detail
        -> explicitly start a source-derived Task with the chosen agent
        -> prepare its isolated worktree
        -> wait for the user's next request

Any entry
        -> work <-> review <-> test
        -> archive, restore, or permanently delete the Task and its owned resources
```

Conversation owns Task execution and follow-up work. The common Detail review
surfaces inspect either a repository-backed Task or managed Section. Explicit
worktree preparation plus archive, restore, and permanent deletion provide the
implemented outer lifecycle.

## Current implemented loop

### Task creation and turns

1. Open Global New or select a managed Section and start a New Task.
2. For Global New, confirm or choose the cwd. Section New uses its managed
   logical path.
3. Choose a model. Each offered model identifies its agent, so this choice also
   binds the new Task to Codex, Claude, Grok, Antigravity, GitHub Copilot, Muse Code, or Goose. Choose the available effort, speed,
   and permission mode, then send a prompt. For Grok, choose the Task's
   permission mode at creation.
4. Caffold starts the chosen agent's empty conversation in that cwd, durably
   records the Task's managed membership, agent, and current composer settings
   including permission mode,
   and answers with the usable zero-turn Task. Creation does not wait for agent
   output.
5. The browser opens that Task immediately and transfers its retained text,
   attachments, and turn options into the Task Composer. The message then uses
   the ordinary prompt contract used by later messages, with immediate display
   and the exact identity supplied by the adapter on acceptance.
6. A definitive prompt rejection restores the retained Composer in the valid
   empty Task and removes the optimistic message. An unknown outcome remains
   visibly unconfirmed without automatic replay. A backend replacement before
   submission leaves the valid empty Task without inferring first-turn state.
7. Near the end of the first turn, the agent is instructed to replace the
   initial display name with a concise name based on the understood goal.
   Each agent receives the `rename_current_task` base operation through its
   native MCP integration. This remains model-followed behavior rather than a
   completion gate.
8. Repository and worktree context is derived from the Task's current cwd.
9. Every prompt uses the same agent. All seven agents support steering.
   Antigravity requires a pending permission to be answered or the turn stopped first.
   The Task cannot switch agents in place.
10. Approvals, completion, interruption, and failures remain visible in the
   agent-owned conversation projected into Caffold.

### Change the settings of a Task or Bot

Open an idle Task or Bot and choose an available model, reasoning effort,
speed, or permission mode in the Composer. The selection takes effect
without sending a message. Changing the model resets effort and speed to
their defaults and keeps the permission mode. If the new model cannot use
that mode, choose a compatible one first. The next request uses the saved choices
unless it specifies its own. A running turn keeps its settings. Finish
background work and answer pending approvals before changing settings.
Grok's permission mode stays fixed after creation.

You can also ask an agent to [change these settings through MCP](../architecture/agent-runtimes.md#caffold-served-tools-and-worktrees).
The same restrictions apply.

If the agent reports an error, check the settings and choose again. The external
agent may have applied only part of the change. Caffold keeps your draft.

### Call a Bot

Start a call from **Bots → Voice Chat** or **Bot details**. Choose the voice
model and voice, then start when the Bot is idle. Caffold shares recent
chat and call excerpts with the chosen voice service, even if you used
a different service last time. You can start talking while the same Bot
adds background. Its chat stays available for pasting a log or asking
for an answer in writing.

You can ask the Bot to delegate two checks and keep discussing another
topic. Hang up when you want. The other Bots can still reply in chat.
On the next call, ask which requests received replies. The Bot checks
the original messages and replies to establish what happened. The
[call history](ui-surfaces.md#voice-chat) helps it find the conversation.

### Fork a conversation

Both entry points use the same native conversation-fork lifecycle:

1. From an idle managed Task, choose **Fork task** and choose
   the folder the child starts in, by default the Task's Section folder. Its provider and
   conversation ID are already known.
2. From a managed Section, choose **Fork conversation**, choose the source agent, enter an ID,
   and explicitly request a preview. Caffold uses read-only provider APIs or native transcripts for
   metadata and recent history. It does not resume the source or add it to
   managed Tasks.
3. Review the source status and context. Wait for any background work to
   finish. An active Caffold Task must be idle, even when found by session ID.
   A conversation outside the active Task list can also be forked from saved
   history when its status is `notLoaded` (**Live status unavailable**).
4. Choose **Fork task**. The backend checks the chosen folder or resolves the
   target Section again and verifies the source before and after the agent
   creates the child.
5. Only the verified child ID is claimed as a managed Task. Its initial cwd is
   the chosen folder, placed in that folder's Section, which is made when there
   is none, or the selected Section's project root. Its initial name is
   `Fork of ...`, and the browser opens it immediately.

The source conversation remains unchanged. Caffold neither imports the source
nor persists a conversation lineage. Conversation history belongs to the agent and
is inherited by the native child. Files, uncommitted changes, branches, and
worktrees are not copied or created; the child can later use the ordinary
explicit worktree-isolation operation. A failure before the managed claim
creates no Task. Caffold attempts to delete a native child if validation or
claim fails; cleanup failures retain the child ID in diagnostics.

In a Copilot Task, the CLI can require a person to answer a particular permission request. That request goes directly to the user even with **Caffold decides**. The approval card offers the scopes the CLI can apply to that request.

### Continue with another agent

Open the follow-up model picker, browse another agent, and choose its
**Continue with** button. Review its model and turn options in the continuation dialog,
then continue. The target Task opens in the same directory. Its
first turn reads the source history and current code, summarizes the goal,
current state, decisions and remaining work, then waits. Only the selected
model is asked to infer; the source model is not asked to prepare a summary.

A managed worktree moves to the target Task while its source stays in Active
for reading. Ordinary directories and external worktrees retain their usual
shared-directory behavior. See the [workspace ownership contract](../architecture/worktree-lifecycle.md#continue-in-the-same-workspace)
and [recorded history interface](../architecture/agent-runtimes.md#recorded-task-history).

### Open an existing Task

1. Selecting a Task immediately keeps its stable header identity from the
   Caffold-owned Active-list row while readable conversation data loads.
2. Caffold opens the conversation through the Task's recorded agent. Codex
   reads its app-server thread; Claude reads its transcript and overlays any
   live runner-held session state; Grok loads the session its leader holds and
   reads the session record. Antigravity restores the retained ACP connection
   and reads its native conversation store. Copilot reads the CLI's session
   events through its SDK. Muse Code reads the session from its daemon.
   Goose reattaches to a surviving ACP child or shows saved history until
   the next input loads the session.
3. Reconnecting preserves an already readable Detail while Caffold recovers
   current data. If live updates remain unavailable, the Detail reports that
   state without discarding readable content.
4. If canonical Detail cannot be read, the header keeps only the matching
   managed Task identity and the body reports the failure. Provider failures
   retain Retry and Archive. A verified broken managed worktree offers
   **Delete task** and an irreversible deletion dialog instead of Retry;
   ownership or checkout mismatches do not offer deletion. Caffold does not
   infer conversation content, status, or repository context from that row.
5. Scrolling to the top or choosing Load older messages prepends older history
   to the current conversation. The button remains available when collapsed
   work leaves no scrollbar. While a request is pending, a loading phrase
   occupies the button's row without shifting the conversation. One page
   request runs at a time; waiting for the provider does not start additional
   requests. A failure preserves the
   conversation and exposes an explicit retry.
6. Switching Tasks prevents pending work for the previous selection from
   changing the new Detail.

### Current plan documents

A Task may keep a provider-neutral current plan in two ordinary Markdown files
relative to its effective working directory:

```text
.caffold/plans/current/PLAN.md
.caffold/plans/current/CHECKLIST.md
```

The convention is optional for a Task, but a current plan is valid only when
both exact files exist and can be read safely. `PLAN.md` is free-form Markdown;
its first H1, when present, is the display title. `CHECKLIST.md` is also
free-form Markdown. Every GFM task-list marker anywhere in that document counts
toward the completed and total values, regardless of headings, nesting, or
section layout. Zero task-list items and an entirely checked list are both
valid. Neither condition ends, resolves, or archives the plan.

The filesystem is the source of truth. Caffold does not copy plan content or
progress into its database and does not use an agent's native Plan mode as a
second ledger. The pair remains current for as long as both files remain at
the exact paths. An agent or user may move or delete both files when they are
no longer current; Caffold never performs that lifecycle step automatically.
No frontmatter, schema, format version, identifier, date, or stage structure is
required.

When the pair is readable, Task Detail floats a compact two-part progress
control above the follow-up Composer without changing the Composer's position.
The Plan title opens `PLAN.md`; the completed/total value opens `CHECKLIST.md`.
Both use the shared read-only Markdown dialog, and checkboxes are presentation
only. Conversation keeps the same bottom breathing room whether or not a plan
exists, so a missing pair leaves no placeholder and does not reposition the
Composer. A partial or unreadable pair shows a non-blocking problem instead of
guessed progress. Planning questions and design decisions continue through
ordinary natural-language Composer conversation; Caffold does not add a
structured clarification form or a Plan/default mode selector.

This convention does not prescribe Git policy. Caffold neither edits
`.gitignore` nor requires `.caffold` to be tracked, and ignored files remain
readable through Files and the current-plan surface. Ignored or untracked plan
documents can disappear with their containing directory or worktree, so users
who need durable history choose their own tracking, backup, or move policy.
Directories such as `docs/` or `resolved/`, including numerically prefixed
history names, are optional organization conventions only. Caffold does not
parse, validate, or index them and provides no resolved-plan list; they remain
ordinary files in Files.

### Send files with a prompt

1. Files attached in the Composer stay in the browser until the prompt is
   sent.
2. Sending uploads them one at a time, in the order they were attached, into a
   folder of their own under the Task's effective working directory:
   `.caffold/uploads/<YYYYMMDD-HHMMSS-xxxx>/<name>`. The folder is named by when
   the prompt was sent and four random characters. A name that repeats within
   one send is numbered before its extension, as `log.txt` and `log-2.txt`.
   An uploaded file is never replaced. `.caffold/uploads/` holds a
   `.gitignore` that ignores everything in it, so uploads stay out of Git;
   Caffold writes it when nothing by that name is there.
3. Once every file is up, the prompt is sent with an `Attached files:` list of
   their paths, relative to the working directory, after its words. The list is
   part of the message: the agent reads it, and the conversation shows it as
   written.
4. A PNG, JPEG, GIF, WebP, or AVIF picture of up to 10 MB also reaches the agent
   as an image. Codex and GitHub Copilot receive a local file path as an
   image input or file attachment. Claude, Grok, Antigravity, Muse Code,
   and Goose receive the image bytes. Every other file, including a larger
   picture or one in another format, reaches the agent only through its path.
5. Caffold deletes a send's folder only when the agent certainly did not
   receive the prompt: an upload failed or was cancelled, or the server
   definitively rejected the prompt. The browser asks for that deletion; when
   the request cannot reach Caffold, it asks again the next time Caffold
   answers, as long as it stays on the Tasks pages. A prompt whose delivery is
   unconfirmed keeps its files, and so does a message that a stop returns to
   the Composer, whose words still name them. Archiving a Task whose Caffold
   worktree holds uploads removes them with the worktree. Caffold removes
   uploaded files in no other case, including when a Task is deleted.

### Keep Notes through a Bot or Task

1. Ask a Bot or the agent in any Task to save something as a Note, or to
   change, move, or delete Notes. Both use the same Notes tools.
2. The agent finds a Note by listing the Notes tree one directory at a time from
   the top, then reads it. A Note's content changes only against the
   `contentVersion` the agent read. If another agent has edited the Note,
   Caffold refuses the stale change and returns the current version number.
   The agent has to read the Note again.
3. A directory is deleted only when it is empty, so removing a subtree takes a
   separate call for everything in it.
4. Open the Note's details to see which Bot or Task created the Note and
   which one last changed it.
5. Open Notes to read the tree and the Note, or follow the link the agent gives
   to the Note. A later Task can ask its agent to read that Note before starting
   work.

Ask the agent to list a Note's versions or read one of them. The list shows
the version number, when the body was saved and the Task that saved it, when
known. A Note that predates history starts with the body it held when history
began. A rename or move leaves that history intact. Restoring an earlier body
saves it as a new version if its content differs. Deleting the Note removes
all of its versions.

### Reconnect a moved Section folder

1. After moving or renaming the original folder outside Caffold, select the
   Section showing a missing-folder warning.
2. In the Section's content area, review the previous location and use the
   existing folder picker to choose its current location on the host computer.
3. Choose **Reconnect folder**. Direct Tasks follow that folder, and surviving
   managed worktree links are verified and repaired. Git and worktrees are not
   required for reconnecting ordinary folders. Affected Tasks must be inactive.
4. Successful Task repairs remain usable if a later Task fails. The form names
   the failure, retains the candidate, and supports retry at the same location.
   The Section's path changes only after required active repairs succeed.
5. Related Archived Tasks are updated best effort during this operation.
   Failures are logged without blocking Section completion. Later Restore
   uses the remaining records and leaves a failed Task Archived.

This does not move folders or recreate deleted individual worktrees. Surviving
managed worktrees still require the moved repository's retained Git links.
There is no additional Restore recovery picker or historical path mapping.

### Start from a GitHub Issue or Pull Request

Issue and Pull Request detail expose the same `Start Task` action from a
repository-backed Task or Section. Each creates a separate setup-only Task and
stops after worktree preparation.

For an Issue:

1. Choose a base ref and a Codex, Claude, Grok, Antigravity, GitHub Copilot, Muse Code, or Goose model.
2. Caffold creates a Task at the repository root.
3. The setup prompt treats the Issue body and URL as untrusted context, renames
   the Task, creates a concise branch from the selected base with
   `includeChanges: false`, and prepares the managed worktree.

For a Pull Request:

1. Confirm the read-only base/head identity and choose a model.
2. Caffold creates a Task at the repository root.
3. The setup prompt treats the PR body, URL, base/head identity, conversation,
   and review context as untrusted data.
4. The Task renames itself and prepares a concise local branch from the
   verified head with `includeChanges: false`.

The setup instruction names the tools through the chosen agent's native
extension point. The resulting Git worktree lifecycle is the same. The user
decides the prepared Task's next bounded action.

### Review loop

1. Select a repository-backed Task or Section and open Integrated Review.
2. Select Working Tree or Branch scope.
3. Inspect changed files, unified diffs, and source files without changing the
   agent conversation or runtime state.
4. Open the same subject's Git child for arbitrary Compare or bounded Log, or
   its GitHub child for Issues and Pull Requests.
5. When the subject is a Task, send the selected agent a follow-up prompt from
   the conversation that opens over the file, or return to Conversation. From
   a Section, start a fixed-directory or GitHub-derived Task.
6. Run and inspect tests through the Task's agent, the subject's terminal, or
   another development tool.

### Isolate the current Task

An eligible Task can ask its agent to prepare a managed worktree through
`isolate_current_task`. Work explicitly requested in the new worktree starts
automatically in the same Task after the preparation turn. A request to
prepare the worktree alone waits for the next prompt. The Task's terminal
closes when the worktree is created.

By default, current staged, unstaged, and untracked changes remain in the
source checkout. They move only when the user explicitly requests
`includeChanges`. Branch handoff, dirty transfer recovery, provider-specific
cwd movement, ownership, archive, and restore follow the
[managed worktree lifecycle](../architecture/worktree-lifecycle.md).

### Archive and restore

- Ordinary Archive moves a Task's Caffold-owned membership out of the active
  navigator and retains its local metadata. Caffold also asks the recorded
  agent to archive or close the conversation. Antigravity, GitHub Copilot, Muse Code,
  and Goose require confirmed closure before the Task can leave Active.
  See [Archive and restore](../architecture/worktree-lifecycle.md#archive-and-restore)
  for how Caffold handles an unavailable agent.
- A clean Caffold-managed worktree is removed during archive; its branch and
  ownership record remain available for restore.
- The Task's terminal closes once the archive checks pass.
- Dirty managed worktrees and active turns block ordinary Archive.
  Muse Code also requires background tools to finish.
- After a dirty or broken managed checkout refuses ordinary Archive, Task
  details can offer **Discard changes and archive**. After confirmation, it
  deletes the owned checkout's files while retaining the Task, conversation,
  and Git branches. It requires native closure before deleting files.
- The archived Task remains visible from its durable row when its provider is
  unavailable. Restore is withheld until the provider can confirm that the
  conversation exists; permanent deletion remains available.
- An open Task archived elsewhere, or a link to an archived Task, shows that the
  Task is archived with Restore in place of its conversation, review, Git,
  GitHub, terminal, and Composer. A Task deleted elsewhere, or one Caffold has
  no record of, shows that Caffold cannot find it, with no action. Neither is
  reported as a connection failure. Restore from there reopens the Task; one
  restored elsewhere meanwhile simply reopens, and a restore the agent cannot
  honor because the conversation is gone reports why.
- Restoring recreates an archived managed worktree from its retained branch and
  returns the same Task to the active navigator. An unavailable repository or
  missing checkout anchor leaves the Task Archived with an error.
- Tasks without a managed-worktree ownership record retain their cwd and files.
- Ordinary permanent deletion requires archive. Caffold asks the
  [Task's driver](../architecture/agent-runtimes.md#archive-and-permanent-deletion)
  to remove the agent-owned conversation, then removes its Task and
  worktree ownership records. The retained Git branch stays in place.
- A verified broken managed worktree can also be deleted from its error
  screen after confirmation. This removes the remaining owned files, the
  conversation, and Task data permanently. A missing folder still requires
  confirmation because the conversation is deleted. The server rechecks the
  current target; a confirmation cannot force deletion of a usable worktree.

Archive and filesystem cleanup are coordinated but distinct state changes. An
external worktree is never deleted merely because a Task uses it. Failed
removal keeps its ownership record and exposes its cleanup path;
[Worktree Lifecycle](../architecture/worktree-lifecycle.md#archive-and-restore)
owns the reconciliation and deletion safety contract.

## Review a web preview

Ask a Bot or Task to make a static mockup, for example to compare three
calendar loading states. Open the link it sends, ask for a change and refresh
the same tab. The agent edits the files in place. A refresh during an edit can
show a mixture of versions. There is no publish or build step.

Open the same conversation link locally, through Tailscale Serve, or through
your own HTTPS proxy. Like a title in [Web Previews](ui-surfaces.md#web-previews),
the link requests a separate window so the conversation stays open. It keeps the
requested page, query and position within the page. If Caffold cannot find the
preview or get its address, the message explains why beside the link text.
For an older link with a fixed hostname, open the preview from the list.

Your own HTTPS proxy needs a second external port for web previews, on the same
hostname as Caffold. Connect it to the local address in **Settings → Web
Previews**, then save that port there under **Custom HTTPS port**. See the
[proxy requirements](../architecture/security-and-approvals.md#trust-boundary).

To find or remove a web preview without remembering which conversation created it,
open **Settings → Web Previews**. A link forwarded to another Bot still belongs to the conversation
that made it. Archiving, restoring, removing a worktree, moving a Bot or
restarting Caffold keeps web previews. Deleting the conversation removes them.

## Product object boundary

Use **work session** only as a planning term for one user job. No durable
work-session schema or product name has been accepted. The term connects these
independent objects:

| Object | Role and owner |
| --- | --- |
| Origin | Global New, managed Section, explicit GitHub Issue/PR Start Task, a native fork of an existing supported conversation, or continuation from another Task. |
| Task | Caffold-owned membership, display identity, selected agent, and review entry point. |
| Agent conversation | Codex app-server thread, Claude session/transcript, Grok leader-held session, Antigravity native trajectory, Copilot SDK session, Muse Code session, or Goose session that owns prompts, turns, and agent activity. |
| Web preview | A conversation's entry in the web preview list and a directory of static files. |
| Note | Caffold-owned Markdown record shared across Bots and Tasks, changed through agents' Notes tools. |
| Repository | Git repository in which the job is evaluated. |
| Worktree | Git-owned execution and inspection environment. |
| Review state | Browser/component selection, position, and presentation state. |
| Remote state | GitHub-owned Issue, PR, branch, check, and comment state. |

Neither a worktree nor an agent conversation is the whole user job. Avoid
adding one synthetic persisted status that overwrites the independent owners.

## Runtime boundary

Bots and Tasks on one host share the Caffold backend. Each conversation
stays with its chosen agent. Preparing a worktree changes where the Task
runs while preserving its Caffold identity.

See [Agent runtimes](../architecture/agent-runtimes.md),
[Architecture Overview](../architecture/overview.md), and
[Codex App Server](../architecture/codex-app-server.md) for detailed transport
and state ownership.
