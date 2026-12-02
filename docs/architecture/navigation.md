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
/tasks/:threadId
/tasks/:threadId/terminal
/tasks/:threadId/review?scope=...&nav=...&view=...&file=...&base=...&find=...&at=...
/tasks/:threadId/git/compare?base=...&head=...&file=...
/tasks/:threadId/git/log?page=...&sha=...&file=...
/tasks/:threadId/github/issues?page=...
/tasks/:threadId/github/issues/:number?page=...
/tasks/:threadId/github/pulls?page=...
/tasks/:threadId/github/pulls/:number?page=...
/tasks/:threadId/github/pulls/:number/files?page=...&file=...
/notes
/notes/:noteId
/settings
/settings/appearance
/settings/keyboard
/settings/files
/settings/language-servers
/settings/notifications
/settings/remote-access
/settings/voice
/settings/codex
/settings/claude
/settings/grok
/settings/about
```

Section routes are frontend-only projections over the locally managed Section
list; they do not imply a backend Section detail endpoint. The route list above
is the complete frontend schema. Any other frontend path uses the server's
general unknown-route response.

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
narrow surface shows the primary Note without discarding the pair route, and
its Back requests `/notes`. A missing Note displays its own missing state
without replacing the other pane. Workspace tab history retains the pair URL.

## Canonical Task context

Every Git and GitHub route includes the selected Task's `threadId`. The field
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
ordering are locally owned. It never carries a synthetic `threadId`, and shared
child route intents are translated back to the Section query schema by the
common Detail layout.

## Task Detail routes

`/tasks/:threadId` selects Conversation. Task Detail exposes five stable
sibling surfaces:

- Integrated Review owns Working Tree and current Task Branch review.
- Git owns arbitrary-ref Compare and bounded Log/commit inspection.
- GitHub owns Issues and Pull Requests.
- Terminal (`/tasks/:threadId/terminal`) shows the Task's shell
  ([Terminals](terminal.md)). The route names only the screen; the backend owns
  which terminal it shows.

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
`log`, `issues`, or `pulls`) and add the mandatory `threadId`; they are not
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
   by `threadId`;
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

`parentRoute(route)` defines deterministic visible parents:

- Integrated Review file -> the same Review route without `file`;
- Git Compare file -> Compare list with the same refs;
- Git Log file -> commit; commit -> Log list;
- Issue detail -> Issues list;
- PR file -> PR Files; PR Files -> PR detail; PR detail -> PR list;
- Task child root or Conversation -> Tasks home;
- Section child root or fixed-context New Task -> Tasks home;
- New Task -> Tasks home;
- Note -> Notes list;
- Settings section -> Settings list.

Visible Back requests the parent route. Browser Back follows the entries
described in [History policy](#history-policy). On compact layouts exactly one contextual
Back is shown, with deepest-visible priority: file, domain detail, then the
active Task, Section, or New Task. Desktop does not add a file Back when the
corresponding navigator is simultaneously visible.

Conversation, fixed-context New Task, Terminal, Integrated Review, Git, and
GitHub share the same parent for their active subject. A root child Back
therefore targets Tasks home; switching siblings uses the common Detail
controls.

## Workspace tabs

`routeTab(route)` assigns every route to the bottom-tab surface that presents
it. `/notes*` belongs to Notes and `/settings*` to Settings; every Task,
Section, Git, and GitHub route belongs to Tasks. The Task Workspace reads its
current mode from that assignment rather than deriving one from route shape.

Each tab keeps the last route it showed, however the person reached it: by a
request, with browser Back or Forward, or through a link. Selecting a tab
reopens that route, so a tab returns to the depth it was left at. A tab that
has not been visited opens the route its owner supplies: Tasks and Notes open
their own home, and Settings opens its Codex page while blocked Codex
operations need repair. The App Shell keeps those routes in the browser tab's
`sessionStorage` under `caffold:workspace-tab-routes`, so a reload keeps them
and another window keeps its own.

Selecting the tab already shown while a compact layout shows that tab's detail
in place of its list requests the current route's parent, as Visible Back does,
so the history treats it the same way. Otherwise it requests no route. Its route
stays, an open Task included, and the Task Workspace scrolls that tab's
navigator back to the top; a Notes pair shown side by side stays as it is.

## History policy

Browser and system Back share the browser's history. The Tasks, Notes, and
Settings lists (`/`, `/notes`, and `/settings`) occupy the first retained
Caffold entry of the current visit. Back from any of them leaves the visit in
one action. A browser tab can return to the preceding site. An installed app
hands Back to the platform. Scroll position and the panes visible beside the
active route do not change where Back goes.

A route request decides its own history treatment; individual screens request
a route and do not choose whether it is worth an entry. The first rule that
matches applies:

1. The current route again leaves the history alone.
2. Opening a workspace list reuses the first entry of the visit. A Section
   selected at `/?section=...` and lists inside a Task have their own routes.
3. Choosing a different Task from the Task Switcher while in a Task opens
   its Conversation immediately above the Tasks list. Back returns to the
   list after any number of switches. A file opened after switching still
   has the chosen Task screen beneath it.
4. Choosing the Notes tab from another tab reopens the remembered Note
   directly above the Notes list. Back opens the list, and Forward restores
   the full Note route, including its side-by-side companion.
5. A route that shows the same screen another way replaces the current entry.
   Two routes show the same screen when `routeSamePlace` holds: they differ at
   most in query fields that only change how a screen is shown. Those fields
   are Integrated Review's `scope`, `nav`, `view`, `base`, `find`, and `at`;
   Compare's `base` and `head`; the `page` that Log and GitHub routes carry;
   New Task's `cwd`; and a Note's `beside` companion, in Task and Section
   routes alike. A find lists its places in the navigator's place, so like
   `nav` it keeps the place; where Review shows one pane at a time, its list
   takes the file's place, which closes the file, so there it adds an entry.
6. A route the current one sits under, as Visible Back requests, never adds an
   entry. It rewinds one entry when the entry under the current one shows that
   screen, so Forward returns to the screen left. The rewind opens the
   requested route on the entry it reaches, so a field such as Review's `view`
   that the person changed after coming down stays as they left it. When the
   entry underneath shows another screen, the requested parent takes the
   current entry's place.
7. Every other route adds an entry: a screen below the current one, another
   surface of the same Task or Section, another Task, Section, Note, or
   Settings page, or another file, line, commit, Issue, or Pull Request.
   Choosing the Tasks or Settings tab when it remembers a detail adds that
   detail directly.

Two kinds of request are exempt because they are not moves from where the
person was.

A correction to a workspace list uses the first entry, including when an
archived Task or a missing Section returns to Tasks home. Other corrections
replace the current entry. Examples include Task recovery, a submitted New
Task opening its Conversation, and a Section returning from Git to its
fixed-context New Task after losing repository access. Canonical URL updates
also replace their entry.

An arrival from outside, an address the browser loaded or a notification
opening its Task, writes the screens the route sits under beneath it, so Back
walks up them instead of leaving the application or returning to whatever the
arrival interrupted. Screens already under the route are not written again. An
address the browser loaded takes the entry the browser created as the chain
grows from it. A route with no parent, such as Tasks home or either tab root,
stays one entry.

Every route writer preserves all fields owned by the active domain when
changing one field.

Each entry records the route beneath it and its depth in the visit. The shell
can rewind to a list in one traversal. When an older entry records only its
predecessor, the shell follows those records until the visit begins. A browser
with the Navigation API exposes the current index. On the History API path,
the shell records the oldest surviving depth for the visit when appending an
entry evicts older ones. Intermediate screens in a rewind do not update a
tab's remembered route. Each screen's content is recoverable from its URL
and canonical Task or domain APIs.

An entry the browser created itself, following a native link, arrives without a
record and is given one once it is committed, which it is not yet while the
navigation is being intercepted. An internal link to a detail records the
screen the link was followed from, including across tabs. For example, Back
from a Note opened by a Task conversation link returns to that conversation.
On the History API path, the shell handles same-window app links in the
current document.

Writing an entry reports an arrival at it, so while a chain is being written
those reports are held off rather than read back as a person navigating. While
a rewind the App Shell asked for is arriving, it ignores new route requests.

Entries are written through the History API on both paths. A chain of entries
has to be written synchronously and repeatedly, and state written that way is
not readable through `navigation.currentEntry`, so one writer keeps the record
in one place. The shell handles Back and Forward at `popstate`, when
`history.state` belongs to the reached entry. It observes other Navigation
API entry changes through `currententrychange`.

## Server fallback and tests

The Rust server serves the application shell for `/`, `/notes*`, `/settings*`,
and known `/tasks*` frontend routes. API and asset paths retain their own
errors. Unknown frontend paths return the general unknown-route response.

Route changes require pure route-helper coverage plus browser coverage for
direct entry, reload, internal navigation, deterministic Back, browser
Back/forward, stale-response rejection, and desktop/foldable/phone presentation
where layout changes the visible controls.

History changes additionally require pure coverage of each request and browser
coverage of the actual Back and Forward destinations. Cover workspace lists,
Task Switcher selections, ordinary detail links, parent navigation, direct
entry and each tab's remembered route across reloads.
