# Navigation Routing

This document defines Caffold's browser routes and navigation ownership.
Routes preserve semantic Task orientation across reload, bookmarks, and browser
Back/forward. They do not encode desktop, foldable, or phone presentation.

## Application route boundary

`caffold-task-workspace` is the only routed workspace below
`caffold-app-shell`. The App Shell parses and forwards routes, owns the browser
history and each tab's last route behind `frontend/pages/navigation-history.ts`,
applies application bootstrap data, and presents build updates. It does not
select a Task child, derive repository context for Git or GitHub, or implement
domain-local Back behavior.

A [web preview link](security-and-approvals.md#static-previews) opens a
separate document outside the workspace. The browser replaces that document
with the preview or shows the reason it could not open it. Reloading the
error page reads the catalog again.

Readiness does not change the top-level route, and no readiness state causes
a transient or automatic route switch. A blocking Task-store readiness state
replaces the ordinary Tasks content with persistent retry guidance; a blocking
Codex readiness state holds only Codex surfaces, and its guidance is in Codex
Settings. Settings remains reachable.

`/` is the canonical Tasks home. `/tasks` canonicalizes to `/` with history
replacement. A selected Section also remains on the root path and uses a
canonical query route; Task URLs use path routes:

```text
/
/?section=<managed-section-id>
/?section=<managed-section-id>&surface=review&scope=...&nav=...&view=...&file=...&base=...&find=...&at=...
/?section=<managed-section-id>&surface=git&tool=compare&base=...&head=...&file=...
/?section=<managed-section-id>&surface=git&tool=log&page=...&sha=...&file=...
/?section=<managed-section-id>&surface=github&tool=issues&page=...&number=...
/?section=<managed-section-id>&surface=github&tool=pulls&page=...&number=...&files=true&file=...
/?section=<managed-section-id>&surface=terminal
/tasks/new?cwd=...
/tasks/:taskId
/tasks/:taskId/terminal
/tasks/:taskId/browser
/tasks/:taskId/browser?request=<request-id>
/tasks/:taskId/review?scope=...&nav=...&view=...&file=...&base=...&find=...&at=...
/tasks/:taskId/git/compare?base=...&head=...&file=...
/tasks/:taskId/git/log?page=...&sha=...&file=...
/tasks/:taskId/github/issues?page=...
/tasks/:taskId/github/issues/:number?page=...
/tasks/:taskId/github/pulls?page=...
/tasks/:taskId/github/pulls/:number?page=...
/tasks/:taskId/github/pulls/:number/files?page=...&file=...
/bots
/bots/calendar
/bots/voice-chat
/bots/new
/bots/:botId
/bots/:botId/browser?request=<request-id>
/workspaces/:workspaceId/new
/workspaces/:workspaceId/board
/workspaces/:workspaceId/board?issue=<issue-id>
/workspaces/:workspaceId/board?bot=<bot-id>&issue=<issue-id>
/workspaces/:workspaceId/board?list=<list-id>
/workspaces/:workspaceId/board?box=<box-id>
/workspaces/:workspaceId/files
/workspaces/:workspaceId/files?file=...&view=source
/workspaces/:workspaceId/files?bot=<bot-id>&file=...
/notes
/notes/:noteId
/settings
/settings/appearance
/settings/display-language
/settings/keyboard
/settings/files
/settings/language-servers
/settings/notifications
/settings/remote-access
/settings/previews
/settings/voice
/settings/voice-chat
/settings/browser-use
/settings/codex
/settings/claude
/settings/grok
/settings/about
```

Section routes are frontend-only projections over the locally managed Section
list; they do not imply a backend Section detail endpoint. The route list above
is the complete frontend schema. Any other frontend path uses the server's
general unknown-route response.

A Task address that names a Bot's internal conversation shows **Task not
found** in Tasks. The address stays in place. The navigator remains available
on wide screens, and compact Back leads to the Tasks list.

The Bots menu opens `/bots/new` with a workspace picker. The add button beside
a workspace opens `/workspaces/:workspaceId/new` with that workspace fixed.
Folding the group leaves the address alone. The workspace header switches
between New Bot, Board and Files without selecting a Bot.

`/bots/voice-chat` opens recent calls across workspaces. With no history it
opens Contacts when a voice service has a key, or `/settings/voice-chat`
otherwise. Opening a call from chat keeps the underlying route.

`/bots/calendar` shows every Bot's schedules without selecting a Bot. The month
and the open date stay out of the address. The month lasts until the app loads
again.

Board and Files belong to the workspace in the path. The optional `bot`
query selects a conversation for the floating card and Back. Opening a saved
link with a Bot that no longer belongs there drops that query and keeps the
workspace and target. If the open Bot moves while the page is live, the
page follows it to the destination workspace and clears the selected board
item or file. Addresses under `/bots/:botId/board` and `/bots/:botId/files`
have no redirect.

A Board address names the issue independently of its cell. Each visit or
activation of the link finds the open card once at its current position or
opens the closed issue. For a list member the board centers a fully exposed
row or fits the list and opens a clipped issue directly. A list link fits
its frame even when empty. A box link fits its visible contents and title, including nested
boxes and empty lists. With no visible contents it reveals the box in the
popover. The first nonempty target wins in
the order `issue`, `list`, `box`. Scrolling and zooming leave the address unchanged.

Files uses paths relative to the workspace's `files/` directory. Opening a
`file` reveals its row in the tree. Expanding or collapsing folders leaves
the URL and history unchanged. Switching between the default preview and
`view=source` replaces the current history entry.

## Tasks home presentation

`/` owns both the Task navigator and the default New Task detail without
encoding a responsive pane choice in the URL. Wide layouts keep the navigator
visible and render New Task as the default detail. Compact layouts show the
navigator first while either the active or Archived list contains Tasks. Once
both lists finish loading and are empty, the same `/` route shows New Task
instead of requiring a separate empty-state action.

Agent availability does not select the top-level surface. Codex readiness and
Claude or Grok operation failures remain visible inside their own Task or
Settings surfaces and must not cause a transient or automatic switch to another
workspace.

Selecting a managed Section opens its fixed-context New Task surface. Recovery
group headings are not selectable. A Managed Section ID that is absent after
the active list loads is not a recoverable remote resource and replaces the
route with Tasks home.

## Notes routes

`/notes` shows the Notes tree with no Note open. `/notes/:noteId` names the
primary Note. `/notes/:noteId?beside=:secondaryNoteId` names a pair; the primary
is on the left and the companion on the right. An empty or identical companion
normalizes to a single Note, and `/notes` cannot carry a companion. Replacing
the primary Note opens another Note. Opening, replacing, or closing the
companion only changes how the primary Note is shown (see
[History policy](#history-policy)). The parent of both single and paired routes
is `/notes`. Opening or cancelling a selector changes only transient component
state.

The [Notes layout](frontend.md#notes) determines whether both panes fit. A
narrow surface shows the primary Note and keeps the pair route. A missing
Note displays its own missing state without replacing the other pane.
Workspace tab history retains the pair URL.

## Canonical Task context

Every Git and GitHub route includes the selected Task's `taskId`. The field
name is the stable browser/API name for the Task's agent conversation ID; it
does not imply that every Task is a Codex thread. Task Detail loads that
canonical Task independently of navigator pagination and derives the
repository/worktree context from its Task snapshot. Git and GitHub routes never
carry `cwd` and must not borrow another selected Task or an app-level fallback
when context resolution fails.

`/tasks/new` is the sole route whose `cwd` query has application meaning. New
Task owns that selected directory. Its precedence is:

1. explicit `/tasks/new?cwd=...`;
2. the selected Task's canonical repository root for a New Task intent;
3. the bootstrap `initialPath` snapshot;
4. `.`.

The directory field owns only its folder list and typed path. Choosing a folder
updates New Task and its route; `cwd` only changes how New Task is shown, so a
route that differs only in it replaces the entry and Back still leaves New
Task. Typing does not change the route.

Section New never routes `cwd` and offers no directory field. Its fixed cwd is
the managed Section logical path. The Section's local repository capability
determines whether Working Tree, Branch, Git, and GitHub controls are available.

## Section Detail routes

`/?section=<id>` selects fixed-context New Task. Every Section also exposes its
terminal and the shared Integrated Review, on its folder's files outside Git,
and repository Sections expose the same Git and GitHub implementations used by
Task Detail. `surface` selects `terminal`,
`review`, `git`, or `github`; `tool` selects the Git or GitHub domain mode.
Review and domain query fields retain the same meaning and normalization as
their Task counterparts. The terminal surface carries no further fields.

After the local projection resolves, a Git or GitHub surface for a Section
without repository capability replaces the route with that Section's
fixed-context New Task surface, and Review canonicalizes its fields to the
folder's files. A capability change for the selected Section follows the same
rule and clears retained repository context before navigation settles.

The root query carries durable semantic state because Managed Section IDs and
ordering are locally owned. It never carries a synthetic `taskId`, and shared
child route intents are translated back to the Section query schema by the
common Detail layout.

## Task Detail routes

`/tasks/:taskId` selects Conversation. Task Detail also exposes these routes.

- Integrated Review owns Working Tree and current Task Branch review.
- Git owns arbitrary-ref Compare and bounded Log/commit inspection.
- GitHub owns Issues and Pull Requests.
- Terminal (`/tasks/:taskId/terminal`) shows the Task's shell
  ([Terminals](terminal.md)). The route names only the screen; the backend owns
  which terminal it shows.
- [Browser view](frontend.md#browser-view) follows the Task's selected tab.
  The optional `request` identifies a password request for a specific document.

Integrated Review carries independent semantic axes:

- `scope=working|branch`
- `nav=changes|files`
- `view=diff|source`
- `file=<task-root-relative-path>`, or a path from Caffold's root when it
  starts with `/`, as a definition outside the Task root opens
- `base=<branch-base-ref>`
- `find=references|definitions` with `at=<file>:<line>:<column>`: the places
  a [language server](language-servers.md) gave for the name at `at`, listed
  in the navigator's place; `at` names its file as `file` does and a one-based
  column

Defaults (`working`, `changes`, `diff`, no file, no base, no find) are
omitted, and `at` is kept only with `find`. Invalid
enums and root-escaping paths normalize to safe defaults. A Branch response
may replace an absent or invalid base with the normalized current base, but
asynchronous data does not decide the selected scope, navigator, viewer, or
path.

Git Compare preserves `base`, `head`, and `file`. Git Log preserves `page`,
`sha`, and `file`. GitHub lists and details preserve `page`; Pull Request Files
also preserves `file`. Paths are repository-relative and reject parent
traversal.

## Route definitions

`frontend/navigation-routes.ts` is the pure central schema. Its internal
`ROUTE_DEFINITIONS` entries own parsing, URL generation, query normalization,
which query fields keep a screen's place, parent calculation, and
surface/domain/target metadata. They do not own API requests, selected Task
state, or component activation.

The public helpers are:

- `parseRoute(url)`
- `parseLinkRoute(href)`
- `routeUrl(route)`
- `parentRoute(route)`
- `routeSamePlace(left, right)`
- `routeAscentSteps(from, to)`
- `routeEquals(left, right)`
- `routeSurface(route)`
- `routeTab(route)`
- `routeDomain(route)`
- `routeMode(route)`
- `routeTarget(route)`

`parseLinkRoute` reads the route a rendered link's href names only when it is a
path that keeps the browser on Caffold's origin; `//host/...` and `/\host/...`
name none.

`routeSamePlace` reports whether two routes show the same screen: their
addresses match once the query fields a definition declares `keepsPlace` are
left out. `routeAscentSteps` counts the parents between a route and one it sits
under. Both read only the route definitions, so they stay independent of
browser history and component state.

Git and GitHub route objects preserve their domain-local `kind` (`compare`,
`log`, `issues`, or `pulls`) and add the mandatory `taskId`; they are not
flattened into synthetic `kind: "tasks"` objects. Every canonical definition
reports `task-workspace` as its surface.

Section Detail remains `kind: "tasks"` and carries `sectionId` plus its
subject-local surface fields. `routeDomain`, `routeMode`, and `routeTarget`
derive shared-child metadata from those fields.

## Preparation and activation

Route handling is deliberately split:

1. parse the URL;
2. synchronously prepare the requested subject/domain/list/detail/file shell;
3. resolve a Section from the loaded local projection, or load a canonical Task
   by `taskId`;
4. derive repository context from that subject;
5. activate the requested shared child and reconcile canonical domain data.

`prepareRoute(route)` is API-free. A deep reload therefore presents the final
destination shell without flashing Tasks home, Conversation, or a domain list.
Missing Task repository or GitHub context remains in the requested Task shell
with Retry instead of redirecting elsewhere. Section repository capability is
resolved from the local projection and follows the Section normalization rule
above.

Task switches, route changes, repository-context changes, and child
deactivation invalidate the relevant request generations. A late response may
not patch or reactivate a stale destination.

## Parent and Back behavior

`parentRoute(route)` maps each detail address to its parent.

- Integrated Review file -> the same Review route without `file`;
- Git Compare file -> Compare list with the same refs;
- Git Log file -> commit; commit -> Log list;
- Issue detail -> Issues list;
- PR file -> PR Files; PR Files -> PR detail; PR detail -> PR list;
- Browser view -> the same Task or Bot's Conversation;
- New Bot from the menu or from a workspace -> Bots list;
- Calendar -> Bots list;
- workspace file -> Files tree;
- Board or Files tree -> Bot Conversation -> Bots list with a Bot, or
  directly to the Bots list without one;
- missing workspace -> Bots list, even when the address includes a file;
- Other Task child root or Conversation -> Tasks home;
- Section child root or fixed-context New Task -> Tasks home;
- New Task -> Tasks home;
- Note -> Notes list;
- Settings section -> Settings list.

Visible Back requests the parent in the current tab. For a Note read under
Tasks, that parent is the screen whose link opened the Note. For a Note read
under Notes, it is the Notes list. Browser Back follows the entries
described in [History policy](#history-policy). On compact layouts exactly one contextual
Back is shown, with deepest-visible priority: file, domain detail, then the
active Task, Section, or New Task. Desktop does not add a file Back when the
corresponding navigator is simultaneously visible.

Conversation, fixed-context New Task, Terminal, Integrated Review, Git, and
GitHub share the same parent for their active subject. A root child Back
therefore targets Tasks home; switching siblings uses the common Detail
controls.

## Workspace tabs

`routeTab(route)` chooses the workspace that renders the address. The selected
tab identifies the workflow that owns the current entry. The Notes workspace
can display a journal while Tasks remains selected.

The App Shell saves each tab's last position in this browser tab's
`sessionStorage` under `caffold:workspace-tab-routes`. An ordinary position
is a route URL. A Note opened from a Task or Bot also stores its path back to that conversation.
The bottom tab bar supplies the respective workspace list for a first visit.

## History policy

Browser and system Back share the browser's history. The Tasks, Bots, Notes, and
Settings lists (`/`, `/bots`, `/notes`, and `/settings`) occupy the first retained
Caffold entry of the current visit. Back from any of them leaves the visit in
one action. A browser tab can return to the preceding site. An installed app
hands Back to the platform. Scroll position and the panes visible beside the
active route do not change where Back goes.

A Conversation occupies the entry immediately above its Tasks or Bots list. Back from
the Conversation opens the list, and Forward from that list restores the
Conversation. A linked Note or Review opened from the Conversation can sit above
it and follow its own return path.

### Workspace transitions

The [workspace policy](../../frontend/pages/navigation-history/policy.ts)
takes the last confirmed entry, each tab's remembered position, and a semantic
event. Its result names the screen to show, the tab to select, and the browser
entries needed for Back. The shell passes the originating action even when two
actions lead to the same URL.

| Action | Screen and selected tab | Browser history |
| --- | --- | --- |
| Open a route | The same address keeps its tab. A presentation change keeps the current screen and its owner. Other destinations select their route's tab. | Keep an identical entry. Reuse the visit's first retained entry for a workspace list. Open a Conversation over the Tasks list. Replace a presentation change. Push an ordinary new screen above its source. |
| Open a parent, including Visible Back | Open the parent in the current tab with its display options. | Back from a Task-owned Note rewinds one link in its return path. An address parent rewinds one entry when the entry underneath shows that parent, and otherwise replaces the current entry. A workspace list uses the visit's first retained entry. |
| Close Browser view | Return to the previous screen of the same Task when available. | Rewind if the entry underneath is another screen of that Task. Otherwise open the parent. |
| Choose a Bot or Task in the conversation switcher | Open the chosen Bot's or Task's Conversation, or the Task's recovery screen. | Apply the route rules for a Conversation. The recovery screen of a Task other than the open one opens over the Tasks list. |
| Choose the Notes tab | Resume its own Note, including its companion, or its list. The owner is Notes even if the same URL was open in Tasks. | Open a remembered Note immediately above the Notes list. Back reaches the list and Forward restores the Note. |
| Choose Tasks or Settings | Resume the tab's last screen or open its supplied default. If Tasks remembers a linked Note, select Tasks while displaying that Note. | Apply the route rules to the remembered screen. For a Task-owned Note, reopen the source Task and each followed Note in order. |
| Reselect the current tab | From a Task-owned Note, return to the link's source under Tasks. From a compact detail occupying its own navigator, open its parent. | Retrace one link or apply the parent rule. A visible navigator scrolls to the top. A Notes pair shown side by side stays in place. |
| Follow an internal link | Open the linked detail. A Note linked from a Task, or from another Note on that Task's return path, belongs to Tasks. | Use the route rules for workspace lists and Conversations. Ordinary links keep the source immediately underneath. Record a push the browser already made in place. |
| Open an address or activate a notification | Open the destination in its route's tab. A shared Note address opens in Notes. | An initial address uses the entry the browser just loaded and writes the declared parent chain. A notification opens the Conversation above its own list in Tasks or Bots. |
| Correct a route or canonicalize its URL | Open the corrected screen. Updating a Task-owned Note's presentation keeps its owner. | A corrected workspace list uses the first retained entry. Place a corrected Conversation over the Tasks list and reuse its current entry when the list is already beneath it. Remaining corrections and canonical URL updates replace the current entry. |
| Reload, Back or Forward | Adopt the owner and route of the entry the browser reached. | Restore its recorded position. A list with older entries underneath rewinds before presentation. If a reached Conversation lacks the Tasks list in the required position, rebuild the pair from the first retained entry. |

A Section at `/?section=...` and lists inside a Task have their own routes.
Two routes show the same place when `routeSamePlace` matches. Presentation
fields include Integrated Review's `scope`, `nav`, `view`, `base`, `find`, and
`at`, Compare's `base` and `head`, the `page` on Log and GitHub routes, New
Task's `cwd`, and a Note's `beside` companion. These rules also apply within a
Section. In a one-pane Review, showing a find list in place of the file closes
the file and adds an entry. When a matched parent is reached by rewinding,
the requested presentation fields apply to that entry.

Route corrections include returning home from an archived Task or missing
Section, opening a Conversation after submitting New Task, and reopening a
Section's fixed-context New Task after repository access is lost.

Every route writer preserves all fields owned by the active domain when
changing one field.

Each entry records the route beneath it and its depth in the visit. The shell
can rewind to a list in one traversal. When an older entry records only its
predecessor, the shell follows those records until the visit begins. A browser
with the Navigation API exposes the current index. On the History API path,
the shell records the oldest surviving depth for the visit when appending an
entry evicts older ones. Each screen's content is recoverable from its URL
and canonical Task or domain APIs.

For a native link that calls for a new entry, the shell lets the browser push
and records the link's source on arrival. On the History API path, the shell
handles same-window app links in the current document.

### History transitions

`NavigationHistory` hands the workspace policy's proposed entries to the
[execution machine](../../frontend/pages/navigation-history/machine.ts). This
machine tracks whether the browser can accept a request and which traversal
is outstanding. The App Shell supplies the current index or retained depth,
performs the writes and traversals, and renders the confirmed destination.

A request leaves the selected tab and all remembered positions intact until
the browser accepts a write or delivers the reached entry. An intermediate
stop during a list rewind updates only the observed visit depth and predecessor.

| Phase | Event | Result |
| --- | --- | --- |
| Ready | Route request | Keep the entry, enter Writing with a chain, or enter Traversing and ask the browser to go back. If the browser cannot go back, replace the current entry with the requested destination. |
| Ready | Browser arrival or initial address | Adopt the reached record or resolve the link or external address. |
| Writing | Arrival or further request during a write | Keep writing the same chain. |
| Writing | Writes complete or a write throws | Return to Ready. If the chain stops partway, display the last entry the browser accepted. |
| Traversing | App route request | Keep waiting. Foreground recovery retries a notification after the traversal. |
| Traversing | Browser arrival | Return to Ready. Resume the pending request on its expected entry, or adopt the browser's new destination if a competing navigation superseded it. |
| Traversing | Browser traversal throws | Return to Ready. |

The App Shell writes through the History API on both paths. Back and Forward
deliver their records at `popstate`. Other Navigation API changes deliver them
at `currententrychange`. A Task-owned Note carries its return path in the
entry's `history.state`. Reload and traversal restore its tab even when its
URL also occurs in Notes. Entries from earlier versions use the tab of their URL.

## Server fallback and tests

The Rust server serves the application shell for `/`, `/notes*`, `/settings*`,
`/bots*`, `/workspaces/*` and known `/tasks*` frontend routes. API and asset
paths retain their own errors. Unknown frontend paths return the general
unknown-route response.

Route changes require pure route-helper coverage plus browser coverage for
direct entry, reload, internal navigation, deterministic Back, browser
Back/forward, stale-response rejection, and desktop/foldable/phone presentation
where layout changes the visible controls.

History changes additionally require pure coverage of each request and browser
coverage of the actual Back and Forward destinations. Cover workspace lists,
conversation switcher selections, ordinary detail links, parent navigation,
direct entry and each tab's remembered route across reloads.
