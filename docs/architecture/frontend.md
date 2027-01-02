# Frontend Architecture

The frontend is a small Lit Web Component application. Application
navigation enters one Task workspace. Its Tasks Detail layout binds a Task or
Section subject and owns the shared terminal, Integrated Review, Git, and
GitHub surfaces; subject-specific work stays below the matching Task or Section
layout.

## Source organization

Caffold does not use filesystem routing. `frontend/pages` is a hierarchy of
page-level custom-element ownership, not a URL router such as Next.js. The
directory path expresses ownership even when it does not appear in the browser
URL.

Use `layout.ts` and `layout.css` for container components that own nested
surfaces, shared chrome, state transitions, or pane behavior. Use `page.ts` and
`page.css` for leaf app surfaces. Intermediate `frontend/pages` directories
without their own `page.ts` are wrapped in parentheses, such as `(git)`,
`(log)`, and `(github)`; these are pathless ownership/layout nodes, not URL
segments. The root `frontend/pages/layout.ts` is the sole exception because an
additional parenthesized root would repeat the application hierarchy.

Lower-level or reusable leaves stay in `frontend/components` even when they are
rendered by one current screen. Page-specific helpers may live in that page's
`components/` directory when moving them to the shared directory would hide
their owner. A reusable component does not become a page merely because it
occupies most of a surface.

Tasks, Bots, Notes and Settings remain sibling pages. The workspace groups
conversation components shared by Tasks and Bots under
`components/(conversation)/`. Bots groups the schedule components shared by the
calendar page and Bot detail under `components/(schedule)/`. This optional single level groups files only.
A component still owns its same-stem directory. The browser viewer lives
directly under the workspace's `components/` because it also works without
an open conversation panel.

An expanded non-page module uses a same-stem file and directory pair. The root
`name.ts` is its public feature entry point; `name/` owns private model and
lifecycle implementation, plus a `components/` directory for Web Components
mounted by the feature's outside owner. Non-visual consumers import only the
explicit public API from `name.js`. A mounting owner imports the component path
directly so custom-element registration remains visible. Unlike page ownership
directories, an expanded module directory contains no `page.ts` or `layout.ts`.

`frontend/api.ts` is the public entry point for browser API requests and
response types. Each feature under `frontend/api/` owns its requests and
their types. The features share the JSON transport in `request.ts`.

## Native module imports

Modules run in the browser without a bundler, one file per module. Each is
TypeScript, `name.ts`, under the strict check. When the server is built, tsc
compiles it to `name.js` with a source map beside it, and the server serves
both under `/assets/`. tsc keeps import specifiers as written, so an import
names the `.js` file that runs, and the type check reads the `.ts` source
beside it. The service worker is typed for its own global scope, so
`frontend/tsconfig.worker.json` compiles it apart from the page modules. A type
error in either stops the server build.

A source map carries its TypeScript source, so browser developer tools show
`/assets/name.ts` without fetching it; the service worker does not cache source
maps. The type declaration files declare the modules the server build writes:
`build-info.d.ts`, and `stylesheet-modules.d.ts` for the module beside each
stylesheet ([Styling and assets](#styling-and-assets)). Unit tests run from
tsc's output too: `npm run test:unit` compiles the modules and their colocated
tests into `frontend/tests/unit-build/` and runs them there, where
`tests/support/stylesheet-modules.js` loads a stylesheet module as the build
writes it from the stylesheet in `frontend/`.

Shared imports can use three native aliases:

| Prefix | Frontend-relative directory | Example |
| --- | --- | --- |
| `#app/` | `./` | `#app/api.js` |
| `#components/` | `components/` | `#components/icons.js` |
| `#tasks/` | `pages/(task-workspace)/tasks/` | `#tasks/task-list-model.js` |

`frontend/index.html` declares the browser import map before the app module.
`frontend/package.json` declares matching `imports` patterns for Node unit
tests. Keep both mappings aligned; their targets describe the same files under
the browser's `/assets/` URL and the frontend package directory respectively.

Use relative imports within the same owner and aliases for shared dependencies.
Use `#components/` for shared components and `#tasks/` for Task-owned shared
modules; `#app/` covers other app-wide modules. Retain explicit `.js`
extensions and the existing public-entry-point and private-implementation
boundaries.
Aliases only change path resolution, not module ownership or registration.

Production imports that ascend three or more directories use these aliases.
Nearby relative imports remain useful within an owner. The native-import
contract checks that long relative imports do not return, that both runtimes
resolve aliases to the same files, and that those files are served and cached.

A module's stylesheet modules come last, after a blank line. The import
organizer that `frontend/biome.json` configures keeps them together there; it
sorts only up to a bare import such as `import "./child.js"`, so the stylesheet
modules go below the last one.
Worker and AudioWorklet modules do not inherit the document's import map;
their imports and asset URLs remain relative or explicit URLs.

Lit is imported through its `lit` package, as `lit` and `lit/…`, its standard
decorators included (`lit/decorators.js`). The import map sends those, and the
`lit-html`, `lit-element`, and `@lit/reactive-element` modules they import, to
`/assets/`, which the server answers with the release `frontend/package.json`
pins as a runtime dependency, embedded from `frontend/node_modules` when the
server is built. tsc writes the decorators as calls of helpers it imports from
`tslib`, which reaches `/assets/` the same way. A build therefore needs
`npm ci` in `frontend/` first and Node.js on `PATH` for the TypeScript modules.
Each package's modules reach its core through paths that resolve to one URL, so
a page loads one module per package. Node unit tests resolve the same
specifiers through the packages' exports to their Node builds, which stand in
for the browser globals Node lacks.

## Rendering

A component that renders through Lit extends `CaffoldElement` and renders into
an open shadow root ([Styling and assets](#styling-and-assets));
`@customElement()` registers it.
The state it shows lives in reactive properties, `accessor` fields that
`@property()` or `@state()` declares, and an owner hands a child what it shows
through property bindings in its template. When one changes, Lit calls
`render()` once the code that changed it has finished, so the DOM changes then
rather than at the assignment. Work
that reads the rendered DOM, such as scroll restoration, focus, or measurement,
runs in `updated()`, or, in a flow that is already asynchronous, after
`updateComplete` once it has checked that its request is still current. An
owner that needs a child's rendered DOM awaits the child's `updateComplete`.
A component that calls methods on a child its own template draws renders its
pending update, with `performUpdate()`, before it looks the child up, so the
child is there even before the component is in the document. A public method
renders at once in the same way where the same call goes on to use what it
drew, to measure or place it, to open or focus an element the change drew, or
to hand values to the children it draws, and where a component changes its
state in place rather than through reactive properties. The routed layouts
render at once whenever they change what they show, because each hands the
next layout or page its route right after drawing it. Other components,
including when they connect, render on Lit's update.
Icons come from lucide, which loads after the first render. `CaffoldElement`
starts that load when it connects and renders again when the icons arrive, so
a component that draws an icon does nothing of its own to wait for it.
Conversation accepts a snapshot immediately. It measures the committed rows
after Lit updates, including the runs inside open Work Details. Only the most
recent update of the visible Task can restore its reading position.
Event listeners bound in a template come and go with their nodes.
A custom event that carries a detail is declared once: its detail type and its
entry in the DOM event map (`WindowEventMap` for one sent on `window`) live in
the module that dispatches it, in the one module that listens when several
dispatch it, or, when several do both, in a `<name>-event.ts` module that also
exports the name. Listeners take the declared detail without casting, and the
custom-events contract checks where each declaration lives.

Lit keeps the nodes of a rendered template across later renders and commits
only the bindings whose values changed. Rendering a different template at the
same place, or reordering a list rendered without keys, creates new nodes
there. While a template stays rendered, Lit leaves alone the children of an
element that has no bindings inside. It escapes bound values; raw HTML goes
through its `unsafeHTML` directive. Components choose templates, list keys, and
binding-free containers so that the identity
[Incremental DOM updates](../review/frontend.md#incremental-dom-updates)
requires survives.

## Display language

The app shell reads the host's saved display language from
`GET /api/server/settings`. When `displayLocale` is null, it matches
`navigator.languages` in preference order and defaults to English. Chinese
preferences use `Intl.Locale` to choose the named or likely script. A plain
`zh` preference uses Simplified Chinese. The app sends `initialDisplayLocale`
to the settings PATCH endpoint. The host initializes the value under the same
lock that persists `server.json`. Settings sends `displayLocale` for an explicit selection.
The host sets the shell's `lang` and `dir` from its saved language.
`applyDisplayLocale()` updates both attributes before notifying Lit components
and updating their active `Intl` locale. Arabic uses `dir="rtl"`. The other
display languages use `dir="ltr"`. The manifest link follows the confirmed
language so the browser reads the host's description and direction after a
switch. Cache Storage keeps the last confirmed language for a cold
offline window and the service worker's response when the shell cannot load.
If that response has no saved language to read, it uses the first supported
browser language, defaulting to English. Each component reads its
adjacent message module when rendering. The conversation switcher and the
active and archived Task lists use the same three-character age notation in every
language, with localized descriptions for assistive technology. Interface text
wraps at word boundaries by default. Japanese and Chinese use the browser's
normal line break points with strict punctuation rules. An unbroken string wider
than the line can wrap within itself. Markdown blocks use their content's
direction. Free-text fields inherit the interface direction when empty and
use the browser's automatic content direction as text is entered. Paths,
thread and session IDs, code, diffs, and the terminal use an LTR reading
direction. Localized labels can isolate interpolated values, while paths and
user content retain their original text for copy, routing, and requests.
Setup, install and update dialogs send the same instructions to agents in every
display language.

## Routed hierarchy

```text
caffold-app-shell
|-- caffold-task-workspace
|   |-- Task navigator
|   |-- Tasks
|   |   |-- Global New Task
|   |   |   `-- Directory field
|   |   `-- Detail Layout
|   |       |-- Shared header
|   |       |-- Task subject
|   |       |   |-- Conversation
|   |       |   |-- Current plan
|   |       |   `-- Follow-up Composer
|   |       |-- Section subject
|   |       |   |-- Fixed-context New Task
|   |       |   `-- Existing-conversation shortcuts
|   |       |-- Terminal
|   |       |-- Integrated Review
|   |       |-- Git
|   |       |   |-- Compare
|   |       |   `-- Log
|   |       `-- GitHub
|   |           |-- Issues
|   |           `-- Pull Requests
|   |-- Notes
|   |   |-- Notes navigator
|   |   `-- Note documents and pane selection
|   `-- Settings
|       `-- Keyboard
|-- caffold-build-mismatch-alert
|-- caffold-update-dialog
|   `-- Update-local keyboard presentation
`-- Workspace keyboard presentation
```

Task Workspace stays mounted while Tasks switches among home, Global New, Task
Detail, and Section Detail. A Task `taskId` or Managed Section ID is the
subject identity throughout shared child transitions.

## App Shell

`frontend/pages/layout.ts` defines `caffold-app-shell`. It owns only
application-lifetime coordination:

- bootstrap health and initial-path loading;
- parsing and forwarding top-level routes;
- browser history ownership: what each route request does to it, the screens
  written in beneath a route entered from outside, and where each
  workspace tab reopens, with the Navigation API or `popstate` reporting arrivals;
- foreground/resume recovery coordination;
- settings application;
- build-update presentation;
- the one document-level keyboard-navigation coordinator and normal-context
  presentation; and
- composition of its own actions with Task Workspace and registered overlay
  context providers.

The app shell owns the only `KeyboardNavigationController` attached to the
document. Its one normal `kind: "workspace"` context is rooted at the shell and
uses a retained direct-child presentation containing the Action Hint dialog,
Scroll selector, and Scroll HUD. The shell merges only public owner scopes:
its bootstrap and foreground Retry buttons, the Build Mismatch Alert's Reload
button, and Task Workspace action and Scroll providers. It does not inspect
Task descendants or infer controls from DOM semantics. Every App Shell route
entry cleans the current keyboard session before route or history mutation.

The Update dialog publishes a separate modal context rooted at its exact native
`<dialog>`. Its retained local presentation stays inside that top-layer root,
and the dialog owns the hints for both actions. Later and Close dismiss the
dialog. Reload to update and Try again send the intent directly and keep the
dialog open with focus on Close. Opening the dialog first closes a background
Hint or Scroll session. The user presses `F` again inside the dialog.

The App Shell owns one `NavigationHistory`. Its workspace policy maps a tab
choice, link, or other navigation action to a destination, selected tab, and
required history entries. Its execution machine sequences browser writes and
rewinds. The shell supplies browser observations, performs the writes, saves
confirmed tab positions in `sessionStorage`, and passes the settled screen
and tab to Task Workspace. [Workspace transitions](navigation.md#workspace-transitions)
and [history transitions](navigation.md#history-transitions)

The app shell owns one `ForegroundRecoveryLifecycle` behind the public
`foreground-recovery.ts` entry point. It normalizes browser activation and
connectivity observations into one idempotent recovery request. Raw listener
wiring, the finite control model, and effectful lifecycle work remain private
under that same-stem boundary; consumers receive semantic operations and an
already derived presentation rather than private nodes, events, or selectors.

The control graph separates attachment and visibility, ordered recovery work,
bounded retry, known offline state, and exhausted recovery. Every node change
passes through one complete transition table. Activation intent, diagnostic
trigger, retry attempt, and in-flight generation remain control data instead of
duplicating graph nodes. Hidden observations stay pending without starting
HTTP or SSE work, overlapping visible observations share the current
generation, and the bounded retry stops on success, hide, disconnect, or budget
exhaustion. While the page is visible, exhausted recovery, and an offline pause
while the browser still reports a network, each start a new attempt on their own
after 5, 10, 20, and then every 30 seconds. A settled attempt, or hiding the
page, starts those delays over.

A visible `offline` signal is a pause, not a recovery attempt. It invalidates
in-flight foreground work, releases Task transports, stops the bounded retry,
and keeps the current workspace useful behind the shared no-network notice.
Recovery re-enters the ordinary sequence on a later visible lifecycle or
connectivity hint. While the browser still reports a network it also re-enters
on the next automatic retry, since no browser signal ends a pause that a failed
request started; a browser that reports itself offline announces its return,
so that pause waits for the browser. A fresh same-origin API response
or current EventSource open is stronger reachability evidence and re-enters
that same sequence even when the browser omits an `online` edge. The evidence
never jumps directly to ready: Task-store readiness, list, and detail still
validate through the current foreground generation.

A recovery attempt that fails with no response from Caffold, as a network
exception does, takes the same pause. An attempt whose request ran out of time
does not: getting no answer is no proof that the network is gone, so the attempt
fails into the bounded retry.

Browser-specific connectivity APIs such as `navigator.connection` are optional
hints rather than a second connectivity owner. Definite offline state takes the
same pause path, restoration requests the same canonical recovery, and
unsupported browsers continue through standard lifecycle and transport paths.
Every completion still has to match the active recovery generation.

Foreground recovery checks Task-store readiness first, after which the Tasks
page asks its navigator and selected detail to reconcile their separately owned
transports. Hiding suspends the navigator's Task list in every mode, so outside
Tasks recovery resumes that list alone. The selected detail's transports are
the Task stream and, while the terminal is shown, the terminal socket.
Parents call public child methods; the app shell does not inspect Task
transport internals. The foreground generation owns list recovery across route
changes. If another Task opens during the store check, its route opens its
detail and the pending return still reconciles the list. A detail recovery
failure belongs to the route that started it. A list failure follows the
foreground retry policy even if the route changed.

Task List and Task Detail each keep one Task stream through shared
`tasks/stream.ts`. Its private graph separates inactive, suspended,
subscribing, preparing, reconciling, ready, waiting for the gateway, backing
off, unavailable, and gone, and every node a stream can wait in ends on its own.
Subscribing ends through the live gateway's open check, preparing through
Detail's eight-second limit on its first bootstrap, reconciling through the
thirty-second limit on reading the Task list, waiting for the gateway through
the gateway's own retry budget, and backing off through its timer. A suspended
stream keeps only its context: hiding releases its subscription, and only
foreground recovery or a forced activation subscribes it again, so a return
does not subscribe twice. A channel that fails, cannot be prepared, or cannot be
reconciled backs off for 250 ms, 1 s, and then 3 s before
subscribing again. After that the stream is unavailable, and while the page is
visible it subscribes again after 5, 10, 20, and then every 30 seconds until a
subscription becomes ready; Retry, recovery, or a new activation starts one at
once. Physical trouble keeps the subscription for the gateway to reopen, and the
reopened stream reconciles before it is ready. A stream the gateway gave up on
keeps its subscription too and waits for the gateway's own automatic retries.
A stream is gone when the gateway refuses its channel because the Task is
archived or missing, or when its owner learns that from another request about
the Task: it releases its subscription and retries nothing, foreground recovery
and hiding leave it alone, and it presents as idle until the owner opens a
context again. The API's `taskAbsence` function maps the refusal code to
that absence. Owners read only the derived transport state: idle, connecting,
validating, reconnecting, ready, or unavailable. A Task list reconcile is
answered by a read that began after it, never by one already in flight; callers
waiting on the list share that canonical answer and each decide for itself
whether it still wants it.

The app shell also owns the single viewport-level recovery notice. Task list
and detail expose whether an active transport needs recovery; they do not render
independent connection Retry controls. Initial foreground validation remains
silent and preserves canonical Task status chips. The notice appears only after
a real transport failure or foreground backoff. Once the retry budget is
exhausted it exposes one Retry action that re-enters the same Task-store
readiness, pending-route, list, and detail recovery operation at once, ahead of
the next automatic retry. Known offline state uses the same notice without a
spinner or Retry action. Initial bootstrap and domain-specific requests such as
older-history loading retain their separately scoped failure UI. A Task that
reports an incomplete Archive settles Task Detail validation with the Task's
own diagnostic, including during foreground recovery.

The same boundary privately keeps foreground recovery diagnostics for the
server log. A record starts when the page becomes visible after being hidden,
so a recovery that only focus, `online`, or a notification starts is not
recorded. It ends when recovery has run and no active Task transport is still
connecting, validating, reconnecting, or unavailable, when the page hides
again, or after two minutes. The record notes, in milliseconds from the start,
how long the page was hidden, each recovery node, notice state, and Task
transport state change, each physical live connection's opening, first answer,
and end, and each completed same-origin API request other than the live stream
and the diagnostics' own delivery, with its first byte and whether it opened a
new network connection. Times come from the page's own clock as each thing
happens, so a late delivery changes no value. Records wait in `localStorage`,
at most twenty, and go to `POST /api/diagnostics/foreground-recovery` whenever
a recovery completes or a record settles. The shell route checks their shape
and writes one `caffold::foreground_recovery` log line per record, naming the
browser by its shortened `User-Agent`; nothing in the interface reads them.

The app shell owns one `PwaUpdateLifecycle` instance. That lifecycle is the
single owner of service-worker registration and build handoff, and publishes
`checking`, `ready`, or `settled` state. The shell uses the same snapshot for
the update dialog and About Caffold, and the task workspace passes it to the
navigation and the Settings navigator, which show the green dot while a
prepared update waits for a reload. While a reload or a newer release waits,
the Settings navigator also draws an update entry above its groups that opens
About, whose Updates button offers the reload before any release.
Presentation components emit user intent without inspecting service-worker
state.

The app shell owns `GET /api/caffold/update` and the health request used by
About. It reads update status at bootstrap and after successful foreground
recovery outside About; while About is selected, its page-owned
[refresh lifecycle](#settings) requests the reads. About's **Check for Updates**
emits a check request, for which the shell sends `POST
/api/caffold/update/check` and republishes its last answer marked as checking
until the server replies. The server enforces the [release check interval](../operations/release.md#checking-for-releases).
About uses the optional `releaseRetryAt` timestamp to disable manual checks
and redraws at expiry without starting a request. Concurrent reads merge, and a
read that starts during a check waits for the check. Only the request started
last is applied, so a read that left before a check cannot replace the
check's answer. The shell never holds recovery up for an answer, and passes it
down through the task workspace to the navigation dot, the Settings navigator,
and About. It alone decides to open `caffold-update-result-dialog` for a
rolled-back or unrestored attempt this browser has not seen, which it records
under `caffold:update-result-seen`. About's update request goes to the task
workspace, which owns `caffold-update-task-dialog` and hands the Task it starts
to the Tasks page's `startTaskCreation`, as Start Task does.

For each browser or PWA navigation the server checks the device cookie
before selecting a document. A registered browser receives the application
at the requested URL. A browser without a valid session receives a generic
entry document with inline registration instructions in the browser language.
The entry checks `HEAD /api/auth/session` without caching. A 401 opens the
form, a connection failure offers a retry and a 204 reloads the same URL.
After pairing, that check confirms the browser accepted its cookie.

The server owns its name and icon, and the authenticated document's head shows them: the
title, the `application-name` and `apple-mobile-web-app-title` names, the
`caffold-server-icon` meta, and the `icon` and `apple-touch-icon` links.
`server-identity.js` reads and writes that head. The page the server renders
carries both. Every protected `/api/server/bootstrap` answer and every answer of
Settings → Name & Icon is applied to the head. An answer equal to what the head
shows changes nothing. A changed one dispatches
`caffold:server-identity-change` on `window`, which `caffold-server-mark`
follows through `ServerIdentityController`, reading the head again when it
connects. The mark (`pages/(task-workspace)/components/server-mark.ts`), which
the Tasks, Bots, Notes, and Settings navigators place in their headers on a phone and
About Caffold beside its description, shows only the part of `caffold.png` the
meerkat is drawn in, at the height its owner gives it. The meerkat faces right,
and a right-to-left document mirrors it so it faces what follows it there too. Other
windows show a change the next time they read the server bootstrap. The server draws each
icon file at
`/icons/<icon>/<file>` from the gray meerkat: black stays black, white stays
white, and a middle gray takes the icon's color, so the meerkat's body is that
color. The eleven colors share the OKLCH lightness 0.62 at hues 360/11 degrees
apart from 25, with chroma up to 0.16 as sRGB allows, which gives each body at
least 3:1 contrast with white, the dark theme's surface, and Chrome's dark
tab. `/icons/current/<file>` is the icon the server shows when it is asked, for
the service worker's notifications, which no page draws.

For navigation the worker tries the network first. It caches only the
generic entry document as a fallback, fetching `/` without credentials.
When it installs without a session it fetches only the entry and the mark. Authenticated startup then
fills the static cache. With a valid session an update prepares the full
asset set, and Reload to update requests that prepared generation.
The static cache excludes API responses and the manifest, which
carries the host's name, icon, and localized description and is always read
from the server. The
server sends every `/assets/` file except the manifest with `Cache-Control:
no-cache` and an `ETag` taken from the file's contents.
While filling a replacement's shell cache, the service worker asks about each
file an earlier build's shell cache holds with that copy's tag and keeps the
copy when the server answers that it is unchanged, so an update downloads only
the files that changed whether or not the browser kept its own copies. The
viewport-fixed `caffold-build-mismatch-alert` remains a separate exceptional
diagnostic and appears only when UI and server builds differ after the
lifecycle is `settled`.

The new document shows the startup mark and progress bar before evaluating the
app modules. The controlling service worker counts cached startup scripts.
It excludes the audio worklets that Voice Input and Voice Chat load on demand.
The document uses Resource Timing to count completed reads of startup scripts
and keeps the bar filled once it reaches the total. A document without the
worker's count or Resource Timing shows an indeterminate bar.

The status uses the existing app-shell locale module. It appears with the file
count, when available, once the chosen interface face is ready. The document can
read the face from cached descriptors and keeps the face it displays for the
duration of the overlay. The overlay fades out when the workspace prepares its
first screen, independently of the font or module count. Reduced motion removes
the fade. An entry module load failure shows a reload message in the overlay.

The private update-handoff graph contains `detached`, `idle`, `activating`,
`claiming`, and `applying`. Prepared-worker metadata, registration and
update requests, server diagnostics, and the public checking/ready/settled
presentation remain orthogonal control data. An explicit update action selects
one target generation in the current page while that worker moves through
waiting, activating, active, and temporarily unowned registration observations.
A later prepared generation replaces that target without accepting stale
controller completion.

The browser's current registration and controller are authoritative for worker
phase. The worker's custom controlled message only requests another controller
reconciliation. Once the intended generation controls the old document, the
graph enters `applying` and requests navigation. A later page-resume rechecks
the worker phase without repeating an attempted navigation. An explicit retry
can repeat that navigation while the old document remains alive. The handoff
target is page-local. A discarded page reconstructs update availability from
the server and browser registration.

The runtime publishes progress for the dialog and About independently of the
graph node. A request, retry or replacement target starts five seconds of
applying feedback. If the document is still waiting, the action becomes
available again. The delay notice never triggers activation or navigation.
Shell-cache pruning remains disabled
until no handoff target or prepared generation remains and the active worker
controls the page. About Caffold copy diagnostics includes the Caffold version,
newest release, last update, handoff node, target and observed worker build IDs,
and navigation-attempt count. The tab keeps the latest handoff and most recent
delayed handoff in session storage. Each activation attempt records its trigger
and the target worker's acknowledgement when it calls `skipWaiting()`. If the
original worker still controls the page after five seconds, the page asks it
once per target for its pending operations and their elapsed times. A retry
does not restart that clock. The report distinguishes missing replies, observed
worker state changes and controller takeover.

For a notification click in that sample, the worker reports the current API,
elapsed times, candidate count and focus attempts. It reports the end of the
click's wait over the same port. A page or worker can disappear before this
reply arrives. The tab records whether it received the reply.

**Copy diagnostics** reads at most one notification record from the origin's
Cache Storage. A click qualifies when `openWindow()` fails, returns null or
remains pending at the handoff sample or at
[destination startup](web-push-notifications.md#notification-privacy-and-navigation).
The worker keeps the most recent qualifying click, which can predate the
current handoff. Times are relative to that click. The report distinguishes
what ended the wait from any API result the worker observed. Storage is
best-effort. Both reports omit routes, client IDs, notification content and
error messages.

**Copy diagnostics** also requests the Codex proxy's on-demand MCP
snapshot and appends its runtime generation, app-server version, and per-thread
server runtime/authentication states. Opening About does not make that request,
and an unavailable MCP snapshot is recorded without preventing the build and
update diagnostics from being copied.

The service worker also validates Web Push payloads for finished turns,
pending approvals, agent messages and device registrations. It presents
notifications even with a window open and accepts only
[Task, Bot and device settings paths](web-push-notifications.md#notification-privacy-and-navigation). It
does not infer Task completion, a pending approval, or subscription state; those
remain backend and Settings lifecycle responsibilities. The worker posts the
validated route to the window it focuses, and that page applies it through the
same foreground recovery entrypoint without reloading its document. A newly
opened window continues through normal bootstrap.

All known routes are forwarded to `caffold-task-workspace`. Tasks resolves the
active Task or Section subject; its common Detail owns shared child instances
and context binding. Git and GitHub own repository reconciliation and
domain-specific Back behavior after activation.

The Rust shell fallback serves only the known Tasks, Bots, Notes, and Settings
frontend routes. Every other frontend path receives the general unknown-route
response.

## Task Workspace

Workspace navigation belongs to the workspace, not to either pane: it is a child
of the master-detail grid after the master and detail panes, positioned
absolutely over them, so content takes the full pane height. Each button stacks
its icon over its label and is at least `3.5rem` wide.

The layout alone decides where the panel stands and publishes it on the grid as
`--task-workspace-navigation-placement`. Its own rules and Navigation's read the
value with style queries, so the widths and devices behind it are named once:

- `bottom`, in windows up to 899px. The panel is centered under the pane shown,
  between equal insets and no wider than 25rem. A long label takes the room it
  needs from the other tabs. What scrolls under the panel fades into the color
  of the pane, and Action Hints leave out what stands at the panel's height
  across the whole window. Two Notes side by side, which fit from 641px, leave
  the panel where it is under one Note, and both end above it.
- `corner`, in wider windows, which show two panes. The panel stands at the
  first pane's inline start. It uses intrinsic `max-content` width and four
  equal Grid tracks: the selected font and widest label determine all four
  button widths, and the column only limits the panel to its available width
  after insets. Window resizing does not stretch the panel.
- `strip`, in the [strip beside an iPhone Duo's screen](#side-strip), whatever
  the workspace shows. The tabs stand in a column with icons alone; their labels
  are not drawn and still name them.
- `none`, where one pane shows a Task or Bot detail, where the navigation pane is
  collapsed or gives way to a full-width detail, and in the strip while a
  keyboard is on screen. The panel is hidden.

iOS pulls the end of the page up over a keyboard, which would leave the strip's
tabs under the clock. CSS cannot see the keyboard, so the layout compares
`innerHeight` with the page's own height and marks itself `data-keyboard-open`.

The panel's inset, `--task-workspace-floating-inset`, is also the floating
follow-up Composer's bottom padding, so the panel and a Composer beside it end
on the same line. Its height, `--task-workspace-navigation-height`, counts the
label's line at `--interface-line-height`, so it stays the same in every font
and the overlay clearance is derived from it.

On an iPhone or iPad with one pane the inset is 1.25rem, as far in as iOS's own
tab bar, because the screen's rounded corners cut what stands closer. The panel
there has that bar's shape too: it and its tabs have fully rounded ends, and the
selected tab reaches a little into its neighbors. The layout and Navigation tell
iOS as the [floating conversation](#floating-conversation) does.

The layout owns the overlay clearance, `--task-workspace-navigation-clearance`;
each scroll owner under the panel consumes it as end padding and scroll padding.
Notes passes it to shared File Tree and Markdown Preview through their optional
`--file-tree-scroll-end-clearance` and `--markdown-preview-scroll-end-clearance`
tokens, which default to zero. The Settings layout adds it to the padding its
pages share. In the `corner` the detail pane has no panel over it, and its
clearance is zero.
Navigation owns the panel chrome and preserves the same buttons, input paths,
and semantic selection.
Above a phone's width, a navigator's header draws its shadow only once rows
scroll under it. Notes hands File Tree the name of its scroll timeline through
the optional `--file-tree-scroll-timeline` token.

`frontend/pages/(task-workspace)/layout.ts` is the only routed workspace. It
owns:

- the shared master/detail presentation;
- Tasks, Bots, Notes, and Settings content for the current route and the
  workspace tab selected by the App Shell
- Task, Bot, Notes, and Settings navigators;
- the user-resizable desktop navigation pane;
- the side pane toggle in the top-left corner;
- the compact top-level Back for a Bot, workspace, Task, Section, or creation
  page, and Switch conversation beside it;
- the conversation switcher and which of Bots and Tasks it starts on;
- the one physical live-update connection for this browser tab;
- public Action Hint, Scroll, editing-Escape, post-activation, and registered
  product-overlay context providers for the App Shell coordinator;
- forwarding routes to Tasks, Bots, Notes, or Settings.

The Bot navigator reads ordered workspaces and their Bots from
`GET /api/workspaces` and accepts `bot-list-snapshot` through the live gateway.
As in the Task navigator, the icon, name and chevron form one fold button.
Folding leaves the route and conversation alone. Both lists use
`list-fold.ts` for the status shown on a folded group and store their folded
groups under separate browser keys. Empty workspaces keep the add button.

The group's add button opens `/workspaces/<workspaceId>/new`. Its pressed
state identifies the open workspace across New Bot, Board and Files. The
three views share Automation and workspace information. Workspace detail
keeps the creation form mounted across these views and keys its draft by
workspace. A Bot opens its own Conversation, Board and Files with Bot tools.
It retains its `botId` when moved. The Bots page resolves the row to a
`taskId` for the conversation and to a `workspaceId` for Board and Files.

The navigator menu opens New Bot at `/bots/new` or selects one reorder
mode. The New Bot picker follows the New Task directory field. It preserves
workspace order and holds a proposed name locally until submission. Agent
handoff sends the source Bot ID so the server can check membership at
creation. Bot reorder keeps each Bot in its workspace and leaves the
fold buttons available. Workspace reorder shows only the compact headers
and their handles. The menu button or Escape finishes the reorder.

Bot detail owns the [subscribed Tasks channel](live-updates.md#subscribed-tasks).
The header's private `caffold-bot-subscribed-tasks` component owns the
opener, read-only popover, focus and relative times. Opening the popover
preserves read state and the Composer draft. Each Task has a button that
sends its ID and recovery flag to the workspace for navigation and focus.
If the channel fails, the popover keeps the last available snapshot and
offers a Retry button. Bot detail handles the retry.

Bot and workspace detail share the
[current schedules channel](live-updates.md#current-schedules).
Workspace Automation shows the owner's name for each schedule. A Bot filters
that list to its own schedules and keeps its own run history.
The header's `caffold-bot-automation` owns the read-only popover, the selected
schedule, the run history dialog and the dialog around one Bot's calendar.
`caffold-schedule-details` draws an opened schedule for all of them and for the
shared calendar, and `caffold-schedule-dialog` shows one version at a time.
Selecting a schedule, expanding a row or following a version link fetches the
corresponding detail. Board links use the schedule owner's Bot ID. Live updates
supply the next run and issue link. If an active schedule leaves the list, an
open view reads it again to distinguish a replacement from an ending. The
current request owns the result. Closing the view aborts it.

`caffold-schedule-items` lists what schedules have in one day, for run history
and for a date of the calendar. A schedule has at most two rows in a day, one for
its runs and one for its reservations, however often it comes up. A slow read
replaces the row chevron with a spinner after 180 ms, and the row expands once
the prompt arrives. A row for one run opens on that run. A row for several opens
on the runs themselves, and each "Show more" asks for twice as many. When the
owner gives it new items, open rows read again and keep as many runs as were on
screen. A reservation that became a run hands its open state and focus to the
row of runs. A version link sends `caffold:schedule-open`, and the owner decides
where the version goes.

Run history reads two weeks at a time, from today and then from the day of the
next earlier run, and keeps one list for each day with runs. A version link
opens a schedule dialog above it, preserving the original row, scroll position
and opener. Further links replace that dialog's body. Closing history releases
its observer and row requests.

Each view renders the saved prompt in the shared Markdown preview, keeps
leading YAML in the body and passes the original text to `caffold-copy-value`.
Rejection reasons remain plain text. Closing the outer dialog returns focus
to Automation unless a link or a change of Bot takes the reader away.

`caffold-voice-chat` stays mounted on the Task workspace across tab changes.
It owns the call bar, dialer, active audio stream and detail dialog.
The `voice-chat` live channel carries server state to every window. Opening
detail supplies a call ID for an initial transcript snapshot and subsequent
indexed replacements. Closing detail drops the transcript subscription
while audio and the bar keep running. The calling window can mute or pause.
Other windows can read and end the call. The Bot navigator and Bot details
use the same visibility setting. See [Bot voice calls](agent-runtimes.md#bot-voice-calls).

The Recent calls page groups records by local start date. It observes the
end of the list and requests 50 more calls at a time. For a partial day it
checks the full set of finished calls between local midnights. Confirming a
day's deletion sends the IDs counted when the confirmation opened.

The caller's audio context loops a locally synthesized five-note tone
every three seconds until connection, cancellation or failure. It goes
directly to playback while the microphone is muted. Once connected, the
calling window lists available microphone inputs in call details. Choosing
one replaces the input on the existing worklet, keeping the audio socket,
mute and pause state. Device names and IDs stay in the browser.

Dialing releases the preview player and opens the microphone before
creating the call output. This lets a phone select its communication
route before assigning a volume control to playback.
The microphone and remote voice share an audio context. Each has a
separate path. Only microphone frames enter the socket. The remote voice
feeds the call meter and the speaker.

When Voice Input starts recording, the Composer passes an abort signal
through the workspace to the local `CallAudio`. It gates the microphone
track and outgoing frames, and lowers the gain ahead of both playback
paths. Recording completion, cancellation or failure releases the gate
before transcription. The server's mute and pause states remain in effect.

`CallAudio` requests a screen wake lock once each time the calling document
is visible and the call is live. Muting and closing the dialog keep that
request. Hiding the page, pausing, reconnecting or ending the call releases
it, even if the browser grants it later. A denial or system release leaves
the call running without a retry until the next visible, live interval.

The calling window opens video Picture-in-Picture on user request.
Where WebKit exposes a per-video capability check, call details play the
muted video inline behind the transcript before offering the button.
The click requests the same video directly. Closing details releases an
unused video and keeps an open floating window. Other browsers that
support Picture-in-Picture prepare the video on demand.
`CallAudio` owns a muted, video-only 16:9 canvas stream. The canvas centers
the Bot's name above the call state and elapsed time, with both audio
indicators below. Names that exceed the line width end with an ellipsis
after a complete grapheme cluster. The call bar and the canvas share one
sampling interval. Both show the Bot's playback as eight bars and use
microphone color for the peak of frames sent to the socket. The canvas
never draws transcript text or opens another capture device. Leaving the window
releases the video track while the call bar continues to update. Ending the
call also releases a pending video and dismisses a late grant for that video.

On Android with WebCodecs and WebM Opus playback through Media Source
Extensions, a separate worklet sends the rendered remote voice to a local
Opus encoder in 20 ms frames. A single audio element plays the WebM stream
with an open duration. The player trims old audio and returns seeks to the
live edge. An interruption drops queued speech and opens a fresh stream.
Pausing and hanging up release the encoder, player and object URL.
The browser keeps no audio file.

Other browsers and calls where the live player fails use an audio element
fed by a media stream. If that element rejects playback, the context
routes speech directly to its output. The caller reports playback state to
the Media Session API and requests `play-and-record` where supported.
The microphone track and the socket send path both follow the live and
mute states. Calling `setMicrophoneActive` as well can leave the page muted
when WebKit rejects reactivation outside a user gesture.
Visibility changes, audio interruptions and input recovery can
resume the same context during an active call. If only the media element
pauses after the page becomes hidden, the calling window tries to resume
it once during that hidden period. A paused call stays paused. Hangup
releases both streams and restores the audio session type. A browser or
operating system can still suspend the page or withhold microphone input
in the background.

The dialer plays each voice preview as PCM arrives over HTTP. It requests
`playback` for the preview where supported, leaving an active
`play-and-record` session alone. Stopping, finishing or dismissing a
preview restores the previous type. Only the current preview can enqueue
sound. A superseded request can finish filling the dialer's in-memory cache.

Opening the dialer fetches a prompt hash for each language in
`previewHashes`. The dialer combines that hash with the model, provider,
voice and language to reuse samples across openings. Other tabs and
devices can reuse the [server's samples](security-and-approvals.md#voice-chat).
On a miss the server waits for the first audible samples before sending a
successful response.

The Composer and the call bar both use `caffold-voice-level-meter`. The
Composer supplies microphone levels. In the calling window, the bar gets
levels from the audio output as the Bot speaks. Playback stops sampling
when the call audio closes. The meter only draws the supplied readings.

`caffold-schedule-calendar` draws a month for `/bots/calendar` and for the dialog
in Automation. It owns the shown month, the
[calendar channel](live-updates.md#schedule-calendar) and the list of a day. It
asks for the days of its grid as they start in the browser's time zone, and the
server counts by them. The week starts on the day the display language expects.
Changing month drops the previous answer, while reading the same month again
keeps it on screen, including after a failure. Dates open once their month is
known. Reading a month that is on screen shows no loading state. After a
failure, the icon of Retry turns during a read.

`caffold-month-picker` draws the title and the popover below it. It owns only
the year whose months it offers, which starts at the year of the month on screen
each time it opens. Choosing a month or Today closes the popover and reports the
choice to the calendar, which owns the month. The popover stands outside the
title's live region, so opening it does not read its months out. While a month
waits for its first answer, `caffold-loading-text` stands over the title in the
same words, so nothing in the toolbar moves.

The calendar publishes the popover's keyboard context beside the one of a day's
list. Automation adds it to the context of the dialog it opens over.

The grid is at most as wide as a conversation, 980px, in the middle of its page.
Its weeks share the height that is left. The least height of a week fits a date,
an item of two lines and the total, and only a window too low for that scrolls.

The size of its text follows the interface's own condition for touch, a coarse
pointer or a window of at most 520px, and never the width of the calendar.
Names are 10px there and 12px elsewhere, times the interface scale. Under the
same condition the grid keeps the space a conversation has beside it, and as
much below: 0.625rem, or the workspace's edge line on a phone.

Items wrap into a second column outside the cell when they do not fit, so none
of them is cut in half and one comparison of widths tells whether the cell needs
its total. The calendar repeats it after a change of size or font.

The shared page opens another version of a schedule over the day's list.
Automation closes the list and opens the version in that place, then returns the
focus to the date, so at most two dialogs are open.

`caffold-bot-calendar` keeps its month while another screen is open and drops its
channel. Its filter offers the Bots with any schedule, which come with the
calendar's answer, and stays disabled until the first one arrives. It holds
either every Bot or a set of Bot IDs in this browser's storage and applies
without another request. The filter never reaches a Bot's own calendar.

`caffold-bot-board` owns the [board channel](live-updates.md#workspace-board)
and one pending [issue, list or box link](navigation.md). The workspace
gives Board the full width while Bot detail keeps the same conversation
and Composer in `caffold-floating-conversation`. Board tools own the zoom panel,
the labels, boxes and lists popover and the closed issue pages.

The Labels tab groups labels under their section names. Empty sections
show a notice, and any remaining labels appear under Uncategorized at the
end. With no label sections, the tab shows one list without a heading.
Cards, list rows, issue details and closed rows keep the
[server's badge order](agent-runtimes.md#bot-issue-boards).

The graph and the full list each own their row buttons. Both use
`caffold-board-list-item` for the title, labels, assigned Bot, linked task and
schedules. Bot detail passes the workspace's Bots from its Bot List groups, and
an assigned Bot missing from them has no row. The item measures its contents
for the minimap. The narrow Content Dialog
keeps the full list open underneath the selected issue. The issue's Content
Dialog takes the selected row as its opener. Dismissing it returns focus to
that row. The board compensates for rows moved or removed by live updates.
A detail opened directly returns to the board. Neither path adds browser
history. Neighboring issues and linked schedules replace the content of
the issue dialog. The assigned Bot's row closes it and opens that Bot's
Conversation. Following a connected list or box locates it on the board. A
selected card or row opens that dialog only after its issue is
read. A newer selection, closing the full list or leaving the board discards
a pending read. A missing issue shows the board's notice instead, and a
failed read opens the dialog with Retry.

`caffold-issue-graph` measures cards and titles in unscaled CSS pixels.
The board and each visible box lay out their immediate children on a
grid. Working from the inside out, a box reports its outer size and the
distance from its top to its first content line. Children starting in
the same row align the tops of cards, list bodies and nested content.
Later rows inside neighboring boxes can differ. The graph then translates
each child's local position into board coordinates.

Each row reserves space separately above and below the content line.
A list needs at least 120 pixels of body per row, plus one title and
one bottom inset. A box spanning several rows contributes only the
remaining height at the end of its span. Columns reserve room on both
sides of wider frames. The 16-pixel dot grid stays anchored to the
origin through pan and zoom.

The board leaves 40 pixels between tracks. Inside a box the gap on both
axes is 12 pixels. It grows to 40 when a visible connection crosses
between direct children or needs to reach a child enclosed on all four
sides. An edge inside a nested box counts only where its ends diverge.
A skipped row or column also keeps the wider gap. If a card or list from
outside the box occupies a hole, its members share the surrounding grid
so the occupied cells stay separate. Stored positions and membership
never change during layout.

The graph divides a [joined run](agent-runtimes.md#bot-issue-boards)
equally between its outer edges. Each list keeps its own hit area, fit
target and minimap panel. The router receives one obstacle for the run
or for a standalone list. A connection to a list or box uses its own
outline as the port boundary. The graph suggests an exposed side and
draws the endpoints MSAGL computes along the outline, so connections
on one side can spread apart.

The graph hides connections within the same joined run and those
with a closed issue, a list member or an empty box at either end. A box
with open members and each member card have separate endpoints. The
minimap uses the same paths. The clipped body exposes only fully visible rows
to pointer and keyboard activation. The first
graph with connections loads MSAGL Core from the pinned CDN URL in
`board/routing.ts` for routing. If loading fails,
the cards and the links in issue details remain usable. The graph stores
the center and zoom per workspace in local storage. Its scrollport handles
two-finger touch, Ctrl+wheel and WebKit pinch gestures. The graph adjusts
the center and scale together to keep the board point under the moving
midpoint or pointer. The zoom panel and minimap follow that same view.

The board orders parents before children for painting and counts open
issues from the inside out. An empty list contributes zero issues but
keeps its enclosing boxes visible and navigable. The graph wraps measured
cards, list runs and visible child frames from the inside out. Only the
outlines facing each other need clearance. Shared ancestors add padding
around the group. Membership changes update the outlines, fit bounds
and minimap. Edges may cross an
outline and its interior but route around its title. Anything that moves
or resizes a title, such as its name, membership, the interface size or
font, or the reading direction, reroutes them. Selecting a box from its
title, the popover or an issue detail fits that outline. A link to an
empty box reveals its row in the popover.

The canvas keeps left-to-right coordinates for scrolling, positions and
joined runs. Boxes, lists and cards on it follow the interface direction.
Box and list titles sit in the top corner where reading starts, and each
title, name and label keeps its own direction.

The board page stores each workspace's minimap choice separately so scrolling
in another window cannot change it. The graph passes measured cards, list rows,
box outlines and routed paths to its `caffold-board-minimap`. The minimap fits
the drawing to the occupied area, excluding unused space around the origin.
Scrolling and zooming move the viewport rectangle without routing edges.
The graph handles a minimap move through the same center and zoom it uses
for navigation.

`caffold-bot-files` requests `GET /api/workspaces/{id}/files-root` even for
a workspace with no Bots. It uses the resulting logical path with the
workspace file APIs. Its route selects the file and
representation. The page supplies relative entries to `caffold-file-list`
and a `FilePlace` to `caffold-review-file-viewer` for labels and copy actions.
The list and viewer occupy the slots of `caffold-split-view`. The Files page
cancels superseded reads and watches the displayed folders through
[Filesystem Watch](live-updates.md#filesystem-watch). A workspace change
discards the old view. Direct workspace links have no conversation. Views
opened from a Bot keep its conversation in `caffold-floating-conversation`.
Opening a file needs no conversation or Task Review session. Until the card
first [opens the conversation](live-updates.md#bot-list), the button's
unseen dot follows the Bot's row in the list.

Each detail owns a `TaskDetailSession`. It passes updates to its conversation
pane, which retains history, pending approvals, submissions and interrupted
input. The page decides whether the pane is visible. Opening the floating
conversation over the browser uses the same pane and keeps the browser
connected. Each page owns its handoff dialog and adopts the first input once.

The workspace consumes the semantic presentation snapshot published by Tasks:
`reading` or `code`, current Task target, Task-detail child, whether the
Detail header is hidden, and whether an Integrated Review or Git file is open.
It does not
query nested Git/GitHub DOM or read their private state.

Reading surfaces keep the Task navigator on desktop until the person collapses
it. Tasks uses the full-width `code` presentation for Integrated Review, Git
Compare, Git Log commits and their files, GitHub Pull Files, the terminal, and
[Browser view](#browser-view). Foldable and phone presentation is owned by the same
master/detail layout system. The workspace derives `data-workspace-detail-open`
once from the published presentation; the single-pane layout reads it to choose
the list or the detail, and the navigation pane collapses only while it is set.

The side pane toggle serves the one start pane on screen: the navigation pane
on reading surfaces, and on a code surface the list of Bot Files, Integrated
Review, Git Compare, Git Log commit, or GitHub Pull Files. The workspace
reaches the active host's `sidePane()` through the owning page and layouts along
the same parent-to-child path as its Action Hint scope. That snapshot carries
the pane's name, whether the pane sits beside its detail at the current width,
whether the detail has a file or page open, whether the pane is collapsed, and
the function that changes the choice. Each code-surface host lays out its tree
and viewer through `caffold-split-view` and hands on its answer: the tree
collapses only while a file is open, and at drawer widths the toggle opens and
closes the tree's drawer over the open file instead. The split view announces
every change with a bubbling `caffold:side-pane-change`.
The workspace re-reads the snapshot on route and presentation changes, on that
event, and when its own size changes. It shows the toggle while the pane sits
beside its detail and the compact Back is not using the corner, and keeps it in
place but disabled while nothing is open, so the header beneath it keeps the
same leading space. The terminal has no start pane, so Detail reports one that
is closed and cannot open, and the toggle stays in place, disabled. While Tasks
reports the Detail header hidden, the toggle, the compact Back, and Switch
conversation leave with the header they stand on. At 560px and narrower
a file opened in Bot Files, Integrated Review or Git replaces that header
and its controls with its own heading and Back. The workspace Back requests
the open route's `parentRoute()`, including a Bot's Files tree,
the Task or Bot list, and the Log for a Git commit. On a phone Switch
conversation stands at the title row's end, and the workspace
publishes the room both controls take as `--task-header-leading-space` and
`--task-header-trailing-space` for the Tasks and Bots headers under them, and
`--task-workspace-title-line`, where a title behind that Back starts. The
Tasks, Bots, Notes, and Settings navigator headers show no Back on a phone; each
lays out `caffold-server-mark` and its title in grid columns, the mark on the
[edge line](#git) and standing on the header's bottom edge, the title on the
title line or half a rem past a wider mark. A Note's and a Settings page's
header stand their own Back's icon on the edge line, start the title on the
title line, and take the navigator header's height. The navigators' rows,
Section headers, the Archived list, and a File Tree without a change-letter
column, whose icons stand there, start and end on the edge line too.

The App Shell keyboard-navigation coordinator is the only document-level key
owner. It derives normal versus editing state from focus and composition,
stores at most one mutually exclusive Action Hint, Scroll selection, or active
Scroll mode, and opens and closes keyboard shortcut help. Keyboard navigation
being disabled closes the stored mode and the help and leaves `F`, `S`, `T`,
and `?` unhandled. App Shell route changes,
disconnect, competing native overlay ownership, and composition changes run
through the same cleanup authority. Task Workspace does not install a second
document listener or global presentation.

Workspace, registered modal, and registered popover owners publish one thin
keyboard-navigation context identified by stable ID, ownership kind, and exact
retained root, with the presentation host it shows its modes in. Action Hint
and Scroll remain separate optional scopes on that context, and the context may
declare itself session-bound.

The coordinator checks `:popover-open` and `dialog:modal` in the document and
in every Caffold [shadow root](#styling-and-assets). It counts every modal and
every popover inside the App Shell. A popover outside the shell, such as a
password suggestion, counts only while it or a descendant has focus.
`F` and `S` use the same rule. A single registered popover takes precedence
over the workspace and must be inside the active modal if one is open.
The coordinator excludes covered dialogs before resolving the active modal.
Shortcut help records the open dialogs when it opens. A detail view names
the list it keeps open underneath and publishes only the detail context.
This applies to an issue opened from a full board list, including a move to
a linked schedule, and to a schedule opened from run history. Unrelated
dialogs, duplicate roots and competing owners still prevent entry.
The coordinator does not infer actions or scrollports from overlay descendants.

The coordinator enters Action Hint mode from a non-editing `F` key, or from
its key combination below, and pulls one-shot semantic descriptors from
explicitly participating owners. A non-editing `T` key first asks Task
Workspace to open the conversation switcher and, in the next frame, once the
switcher has drawn its rows, enters the same mode, so the session it collects is
scoped to that modal. A refusal leaves the key unhandled.

Each navigator reads its list when its own tab first opens. Opening the switcher
therefore activates the Bot and Task navigators first, which also retries a list
that could not load. `caffold-conversation-switcher-dialog` holds only what an
open window needs: the shown tab and each tab's order. Task Workspace hands it
both navigators' `switcherList()` and the open conversation from the current
route, because a navigator keeps its last selection while another tab is shown.
It sends a new snapshot whenever either list changes or fails.

The pointer openers reach the same Task Workspace method without entering the
mode. `caffold-conversation-switcher-button` stands in all four navigator
headers and emits `caffold:conversation-switcher-open`. The one beside the
compact Back belongs to Task Workspace, which shows it exactly when it shows
that Back.

Key combinations are a second set of keys the coordinator handles in editing
and with keyboard navigation turned off. `keyboard-navigation/shortcuts.ts`
lists them, each action with one combination for Apple keyboards, listed
first, and one without ⌘:

- `⌘J` or `` Ctrl+` `` asks Task Workspace to toggle the open Task's or
  Section's [terminal](terminal.md#browser). Task Workspace forwards it only
  while Tasks shows a Task or Section.
- `⌘B` or `Ctrl+Shift+B` asks Task Workspace to toggle the side pane, which it
  does only while the corner toggle is shown and enabled.
- `⇧⌘F` or `Ctrl+Shift+F` enters Action Hint mode as `F` does, in the same
  interaction context, so the terminal screen's own buttons are within reach
  from inside the terminal. While typing it takes the control graph's
  `editing -> hint` edge below.

Each combination holds Ctrl or ⌘, which typing leaves alone. A shell never
receives ⌘ and cannot tell `Ctrl+Shift+B` or `Ctrl+Shift+F` from the same key
without Shift, so the only key a terminal gives up is `` Ctrl+` ``. The
coordinator reads the physical key, because a Korean input source types `₩` on
Backquote, and matches the exact modifiers. A repeated key, composition, or a
stored mode leaves a combination unhandled. An open modal dialog does too.
A popover that owns the keyboard also blocks combinations unless the user is
typing in a Caffold field, as when the Composer's command menu is open beside
its prompt. The Action Hint combination works over both, showing that
overlay's actions. An action that did nothing leaves the
key to the page. They matter most in a terminal, which owns every other key.
Keyboard shortcut help and **Settings → Keyboard** list them last, under "Key
combinations", from the same table.

Each participating component provides its retained native control, stable
semantic identity, action meaning, accessible name, anchor, and clip
dependencies. This includes Workspace and Settings navigation and page
buttons; Notes tree entries, Back, Retry, the Note Info button, and the Task
links in its popover; Task and Section selection; the Switch conversation
buttons; the side pane toggle;
archived-list, recovery, and Codex
readiness buttons; Composer Model, Permission, Prompt, attachment, voice,
cancel, submit, interrupt, and context usage actions; Conversation retry,
image-preview, and approval actions; Section Fork; Current Plan document openers, status opener,
and status Refresh; the terminal button and the terminal screen's input, bar,
and state buttons; and direct Integrated Review, Git, GitHub, file-navigation,
and file-viewer actions. Git
declares Log's Fetch and, at 900px and wider, a commit's Back to log, while
GitHub detail declares
Start Task and Pull Files.
Activation reuses each owner's existing native button click, form, or
product-intent path.

Each owner declares these targets in its template, on the control they act on,
with the `ActionHints` it keeps (`action-hints/declarations.ts`), for example
`${this.hints.button({ id, label, action, when })}`. A declaration stays while
its element is drawn and leaves with it. The owner's public
`actionHintScope(pull)` returns `this.hints.scope(pull)`, which reads what the
owner last drew, puts the parent's scope ID in front of each declared ID,
and leaves out a declaration whose `when` is false, whose control is disabled,
or whose anchor has no layout box. Each target's `badgeAt` sets a vertical
position (`top`, `center`, or `bottom`) and a horizontal edge (`start` or
`end`). The renderer resolves that edge using the anchor's reading direction.
The default is `top-start`, and `center` centers the badge on both axes. A row that
starts with an icon names that icon as its `anchor` with `center`, so the badge
covers the icon and leaves the label clear. Task actions do so for every row,
the Language servers switch included, since the whole row toggles it. A menu
item that leaves room for a badge at its end, as the Task list actions, the
Git and GitHub menu, and a code name's menu do, asks for `center-end`.
The badge sits in the reserved space at the row's middle and follows the row's
direction. The floating conversation card's full-width header asks for
`center-end`. A container adds only
which direct children it merges, and reaches them through the `DrawnRef` it
drew them with rather than by selector. Scroll surfaces are declared the same
way with `ScrollSurfaces` (`scroll-scope.ts`), and modals and popovers with
`KeyboardContexts` (`keyboard-navigation/context.ts`) together with the
presentation host inside each. Content no template draws, such as the links,
disclosures, code blocks, and tables Markdown renders, keeps a list its owner
builds after drawing and checks when pulled.

Product-owned native controls use distinct closed action kinds rather than
pretending to be buttons. Appearance declares non-current Theme radios and the
three size ranges; Fonts declares its Interface and Code font selects; Files
declares its non-current ordering radio; the Settings provider list declares
the radios of the providers not chosen, and its key dialog the key textbox;
Voice Input declares its Keywords textbox and Approval Model its Extra rules
textbox; Name & Icon declares its Name textbox and
its non-current icon radios; Claude declares its Config directory textbox;
Keyboard declares its enabled On/Off switch;
and the Compare Tree declares its comparison-base select, and in Git Compare
its head select too, while Review and Git Compare inject the action meaning. A
ref target remains available while its compared File Tree is loading, empty,
or showing an error, provided the retained select and refs are still
available. Each badge is anchored to the stable visible ref, `vs <ref>` in
Branch, while the transparent native select keeps covering its column of the
heading: the whole heading in Branch, and Base's and Head's own columns in Git
Compare. This keeps selected-value label updates on one frozen binding,
while activation still uses the exact select. Radio and switch activation
focuses and clicks the exact retained input after Hint cleanup. A select
focuses and calls native `showPicker()` in the trusted key stack, with a
focus-only fallback when the browser cannot open it. A range target, and a
Settings textbox through `control.textbox.focus`, only receives focus. The
native control and its product owner continue to own option selection, value
changes, persistence, and subsequent keyboard input.

Keyboard-operable split separators follow the same focus-only handoff. The
reusable Pane Resizer publishes a child scope that Task Workspace merges and
Integrated Review, Git Compare, Git Log Commit, and GitHub Pull Files merge
through their split view; its badge is
anchored to the resize handle at the separator's vertical center. Actual layout
and resizing capability are required, so single-pane or hidden separators do
not become targets. Arrow, Shift+Arrow, Home, and End remain component-owned.

Product-owned disclosure uses the same one-shot flow through a distinct
`disclosure.toggle` action and `disclosure` control kind. The shared File Tree
declares only expandable directory buttons as disclosures. A folder row that
cannot expand keeps its meaning of opening that folder, and the File Tree
declares it as a row action for an owner that asks: the Files navigator for its
folder rows outside Git and its `..` row, and the New Task directory field for
its folder rows.
Work Details declares its root summary,
Run Group declares its summary,
Thinking declares its own summary, Conversation declares an acknowledged
turn's toggle, Git Log
declares its commit-body toggle, and GitHub Markdown declares the `summary` of
each `details` in the GitHub content it renders. Target identity stays stable
across open state while the accessible Hint label changes between Expand and
Collapse. The Hint overlay closes before the retained summary or button receives
focus and its existing click path. Opening or closing never starts a second Hint
session; the user presses `F` again against the new visible state.

Links use the distinct `link.open` action and `link` control kind. A component
that renders a direct product link declares that exact retained anchor: Remote
Access owns its current Tailnet link, Settings and Task readiness own their
conditional Codex guide, About owns its latest-release link, and GitHub Issue
or Pull detail owns its header, comment, and commit links. Each target freezes
the anchor's raw `href`, `target`, and `rel`. After Hint cleanup and final
revalidation, activation focuses and clicks that native anchor; the helper does
not call a router or `window.open()`. Consequently same-tab Caffold paths,
external tabs, and `mailto:` links preserve their existing browser semantics.
Changing any frozen link attribute retires that link's declared owner group,
while an accessible-name-only patch updates the existing badge and code.

Rendered-content owners register links only after their existing sanitizer and
final DOM mount. Conversation Markdown, the shared Markdown Preview and GitHub
Markdown enumerate the final anchors in their own open shadow roots.
Conversation Markdown also offers the preview buttons for standalone images
once they are drawn. A linked image contributes only its link.
The registry stores the exact anchor, a render-local ordinal,
and the frozen native binding. Generated IDs combine the stable parent scope
with that ordinal and never contain the URL, so duplicate hrefs or labels remain
distinct. A raw href beginning with `#`, an absent href, or an anchor without an
accessible name is omitted; a normal internal or external URL that contains a
fragment later is retained. GitHub Markdown reads the accessible name when a
session is captured rather than at mount, because a link inside GitHub content
that is folded in a closed `details` has no rendered name until it opens. At
capture and activation it also leaves out every summary and link that a closed
`details` folds away, since Chromium still gives them a layout box.
Loading, fallback, rerender, representation change, and content replacement
replace or clear the registry. A disconnected owner publishes no scope and may
reuse only its still-current mounted registry after reconnection. Markdown
table-scroll wrappers are explicit per-link clip and scroll dependencies, and
the Markdown Preview and GitHub Markdown publish both their host and shadow
root as mutation dependencies.

Document viewers find their links when a session is captured, among the slides
or cells they have drawn at that moment, since both draw only what is near the
viewport. The PowerPoint document component enumerates the anchors and
`role="link"` elements in its own open Shadow DOM and publishes its host and
Shadow root as mutation dependencies. Its renderer draws a link to another
slide as a focusable span with no `href`, and a link on a whole shape or picture
as an element that only a click reaches; as such an element is drawn, the component
gives it the `link` role, a tab stop, and activation by Enter and Space. The
component names these targets itself from the title the renderer gives them:
`Go to <text> (slide N)` for a link to another slide, `Open <text or address>`
for a link out of the deck, and `Go to <text>` when the deck gives the link a
tooltip. The Excel viewer enumerates the anchors of its drawn cells and merges
the scope of its sheet tabs, `caffold-xlsx-sheet-tabs`, labelled `Show sheet
<name>`. The file viewer merges the current document viewer's scope, passing
Integrated Review's `link.open` and `button.activate` actions.

Custom children retain their own action knowledge. Work Details merges its own
summary with its direct retained children. Run Group merges its summary
with its command or tool call rows' scopes only while it is open, since a
folded group's rows are not on screen. Command declares its View output,
Tool Call declares its View details, the Copy that Assistant Message and User
Message each mount declares its one button, Suggested Prompts declares one
action per request that can be chosen, Message Attachments declares one
Preview per picture it can open, and Code Block declares Format JSON, Wrap,
Copy, and Preview. Thinking
includes its Markdown links while its summary is open. Conversation merges the
scopes of its mounted rows, including Thinking, Assistant Message, User
Message, Message Attachments, Run Group, Tool Call, and Work Details. Reusable
controls such as the segmented
control, file tree, pagination, file navigator, and file viewer expose public
scope providers; their screen owner supplies the semantic action and scope
context. Ancestors never discover these actions by scanning descendant buttons,
`summary` elements, or `aria-expanded`.

Parent layouts merge these renderer-owned link scopes through the same public
child interface as other retained controls; they do not rediscover anchors.
App Shell bootstrap and unavailable-foreground Retry controls participate as
direct shell-owned targets, and Build Mismatch Reload participates through its
component-owned public scope. A native summary participates only when its
product component explicitly owns and declares that disclosure: GitHub Markdown
declares the summaries of the GitHub content it renders, and Task Markdown and
the Markdown Preview unwrap `details` in their sanitizers. Registered dialog
textboxes keep their owner-specific focus behavior, while dialog selects use
the same general native select contract as workspace controls. Popover and
dialog openers are ordinary workspace actions. A context that declares itself
session-bound continues Action Hints when a Hint activation makes it the
interaction owner and closes itself when the user dismisses that session.
The coordinator resolves the context in the next frame. If the owner supplies
`actionHintsReady`, it waits for the initial controls to render before assigning
codes. The same opening must still own the keyboard when the promise resolves.
The coordinator reports dismissal on the context root, and the owner hides its
own surface. Every registered popover with actions is session-bound, as is the
conversation switcher, which receives the session its key starts and the session
in which a Hint chooses one of its openers. Every other dialog does not, so the
user presses `F` again inside one or inside a popover opened by pointer, and
such a session leaves that surface open. An action that stays in its context
ends the session unless its target declares `continuesSession`, whether or not
that context is session-bound. The switcher's tabs declare it, so choosing one
by Hint puts codes on the new tab's rows.

Provider collection is hierarchical: each layout merges its own actions with
only its active direct child scopes through `action-hint-scope.ts`. Ancestors
do not enumerate or reach through descendant DOM. A retained pane with no
layout box is omitted before merge, so its hidden mutation and scroll
dependencies cannot invalidate the visible pane's session.

The fourteen registered Task Workspace product dialogs follow the same
owner-first contract: Codex restart, Codex update, Claude restart,
archived-task deletion, conversation switcher, image preview, Conversation fork,
Task fork, command output, tool call details, code-block Markdown preview,
code-block Mermaid preview, Current Plan document, and GitHub Task Start. Every currently
visible and enabled button has
an owner declaration, without semantic deduplication, and controls owned by a
direct child compose through the same public scope interface. Fork additionally
declares its Thread-ID textbox, while the Task Start issue child declares its
native Base branch select. Textbox activation only focuses the retained input.
The general select activation contract applies to that Base branch control;
native options and change handling remain with the browser and product state
owners. These registrations do not create a generic dialog registry or DOM
discovery path. The App Shell update dialog is outside this Task Workspace
context set and publishes its own exact modal context. Keyboard shortcut help,
also owned by the App Shell,
publishes its own modal context the same way, with its Close button as its
Action Hint target and its shortcut list as its one Scroll surface.

The controller validates every action and control kind against a closed central
policy. Task selection in the navigator retains generated `T*` codes and New
Task, Model, and Prompt retain `N`, `M`, and `P`. Showing the floating
conversation (its round button) and folding it (its card header) retain `C`,
but only while one of them is shown, and the two never are together: the
button sits at the bottom inline end, after every other target in visual order,
and a long file list would otherwise give it a long code that changes with
the list. A conversation switcher row is its
own action in the automatic pool: apart from its Close button and its other tab,
every target that surface offers is that one action, so a prefix would cost a
keystroke on every jump only to set the rows apart from two buttons. Task suffixes and
actions in the automatic pool receive compact, balanced prefix-free codes in
`ASDFGHJKLQWERTYUIOPZXCVBNM` order after visual sorting. Targets on the same
row start on the right when the document direction is RTL. The allocator
minimizes the longest code first and total code length second, assigns shorter
codes to earlier targets, and expands the lowest-priority tail branches first,
so code lengths within each generated allocation pool differ by at most one.
Automatic first characters reserve the `N`, `M`, `P`, and `T` namespaces, and
`C` only in a capture that holds showing or folding the conversation. The
full result must be unique and prefix-free. Initial capture freezes each
visible, actionable target's identity, exact native binding, code, activation
closure, and exact retained `invalidationOwner`. It intersects anchors directly
with the visual viewport and every owning scrollport. A container may add
explicit `occlusionRoots` through the shared scope composer: any positive
intersection with the clipped anchor excludes that target, even when its
center remains uncovered. Edge contact and empty hidden roots do not exclude
targets. Task Workspace supplies its navigation host only to its content mode
scope; the navigation's own actions remain available. Bot detail likewise
supplies what its floating conversation shows, the open card or the folded
button, only to the Board's scope. The controller renders
the remaining targets in one viewport-sized native modal dialog. The target set
is monotonic for that session: later descriptors never receive codes, and a
retired or initially offscreen target can participate only after a fresh `F`.

Resize (including declared occlusion roots) and declared owner-scroll
observations request one coalesced scope revalidation at once. Mutation
observations request one in the next frame instead: a declared scope reads only
what its owner last drew, and Lit draws what a mutation set off owner by owner
in the microtasks after it. Scroll selection and active Scroll revalidate on
the same schedule. The observed roots are signals, not evidence from which the
controller infers ownership. A declared scope
watches the owners its declarations name: the component, or a narrower element
a declaration names as its owner, and the shadow root an owner renders into.
If a frozen target disappears, becomes
non-actionable or invisible, changes owner, or changes any native binding, the
controller retires every frozen target with that same frozen owner. Exact
survivors retain their original code, order, control, and activation closure;
only their current accessible label and visible geometry are patched onto the
retained badge. No allocator runs during this reconciliation. Conversation can
therefore use retained entry and child components as fine-grained owners,
while providers whose render boundary is still broader use their current
component instance as a coarse owner without changing the central algorithm.

Route or keyboard-context replacement, dialog binding changes, competing or
ambiguous modal/popover ownership, malformed scope data, and real window or
visual-viewport movement remain whole-session invalidations. A partial prefix
keeps Action Hint or Scroll selection open while at least one frozen code still
matches. If owner retirement leaves no target or no target matching the
current prefix, the mode closes and restores its invoking focus. A printable
character that leaves no match is likewise consumed and closes the selection
mode.

Each registered popover retains a small shared presentation host containing its
own Action Hint dialog, Scroll selector, and Scroll HUD. Model and Permission
rendering keeps the popover root, its presentation host, and each option
button, keyed by what the option chooses, so a refreshed list patches a renamed
option's label onto its retained badge. The selected Model and Permission
options carry native `autofocus`, so the popover's initial focus is settled
before any keyboard session is captured. Permission options and the Model
menu's providers ask for `center-end`, so each badge sits at the middle of
its row's end, clear of the label; on the selected Permission option it covers
the check. The Model menu's model, reasoning-level, and speed options draw
their check in a leading column and ask for `center-start`, so each badge covers
that check, directly before the name the option chooses. A long model list
scrolls by itself under its heading while the reasoning level and speed stay in
view, so the list declares its own Scroll surface and clips its options'
badges. If a frozen option control is replaced,
its option owner group retires even when the semantic value is unchanged. A
popover context containing no surviving target consequently closes; a later
`F` collects fresh bindings and options. Product owners continue to own native
open, light dismiss, deactivation, and focus-return lifecycle, while the
coordinator only cleans its current keyboard session.

Each registered product dialog likewise retains one shared presentation host
as a direct child of its exact native `<dialog>`. The host owns only that
context's Action Hint dialog, Scroll selector, and Scroll HUD; it neither
discovers product controls nor owns product open, close, return-value,
submission, mutation, or external focus-return behavior. Product content
patches preserve the dialog, presentation, and declared control or scrollport
identities unless a real topology change requires a fresh session.

`normal` and `editing` are derived from current focus and composition; `hint`,
`scroll-selecting`, and `scroll-active` are the stored keyboard-navigation
nodes. The complete node edges are
`normal -> normal | editing | hint | scroll-selecting | scroll-active`,
`editing -> editing | normal | hint`, `hint -> hint | normal`,
`scroll-selecting -> scroll-selecting | scroll-active | normal`, and
`scroll-active -> scroll-active | normal`. One transition table gates session
creation, input, cancel, selection, commands, and activation close. Closing a
stored mode releases its scoped listeners and observers before an existing
route, model popover, document dialog, or prompt-focus owner takes control.
Composition and unregistered modal or popover owners keep their own key and
Escape ownership.

Task Workspace gives a Task or Settings editable the detail pane as its Editing
escape destination and any other editable, a Bot's Composer included, the
workspace surface. A field in an open floating conversation leaves editing for
the card's header instead, and a terminal's input has no destination: `Escape`
there belongs to the program in the terminal. Tasks answers whether an element
is that input through Detail and the terminal screen rather than by inspecting
their DOM.

An editable inside a registered modal may publish one exact same-modal Editing
escape destination. A non-composing `Escape` received by the coordinator ends
Editing by focusing that retained element without changing the input value or
closing the product dialog; a following `Escape` is left to the native dialog
close path. An open browser-native picker may consume its own `Escape` before
the document receives it. A form dialog is the destination of its own fields.
Missing, stale, hidden, disabled, outside-root, composing, or unregistered
destinations do not cause the coordinator to infer a fallback or consume
the key.

Outside Editing, the coordinator also hears `Escape` last, as it bubbles to the
document. One no owner prevented, with no popover or modal dialog open, blurs
the focused control. A surface that uses `Escape` therefore calls
`preventDefault()`. An element outside the Tab order, such as an Editing escape
destination, keeps its focus.

Scroll mode enters from a non-editing `S` key and uses only surfaces
explicitly published through `scroll-scope.ts`; it does not discover generic
scrollable DOM. Each owner declares a closed list of `vertical` and
`horizontal` axes for its exact retained scrollport. An omitted declaration
keeps the migration default of `vertical`, while empty, duplicate, or unknown
axes fail context normalization. The central capture intersects those declared
axes with the element's current measured overflow. Owners therefore validate
identity, lifecycle, and layout without duplicating overflow policy or
manufacturing CSS overflow for short content.

Settings publishes its navigator plus the exact active page surface. Tasks
publishes its navigator plus the visible New, Recovery, Task-store recovery,
Codex-readiness, Section, or Task Detail child. Detail delegates to the active
Conversation, Browser view, Integrated Review, Git, or GitHub domain.
Integrated Review, Git Compare and Commit, and GitHub Pull Files merge the
tree and viewer leaves their split view says the person can reach: both side
by side, the tree alone while its drawer covers the file, and otherwise
whichever pane is shown. File
tree, source, diff, Markdown preview, image stage, PDF, Word, PowerPoint, Excel,
and Hangul previews, and scrollable notice owners publish their retained scroll
leaves. File tree, source, diff, Markdown preview hosts, GitHub Issue Markdown
hosts, image stages, the PDF, Word, PowerPoint, and Hangul previews, whose
pages Zoom can draw wider than the viewer, and the Excel sheet declare both
axes; one element that overflows in both directions remains one surface with
one selection code. The Excel sheet tabs, shown when a workbook has more than
one visible sheet, declare their horizontal axis.

Git Log, GitHub Issue and Pull lists, GitHub Issue Markdown or raw body, and
Pull Request detail publish their exact vertical scrollports. Markdown owners
retain final-mount registries for native code blocks and table wrappers, so Task
Markdown, the shared Markdown Preview, and GitHub Markdown's Shadow DOM publish
their exact horizontal children without coordinator inspection. Pull detail
merges each direct description, comment, and review Markdown child through that
same public scope. Conversation merges its vertical transcript with direct
retained Assistant Message, User Message,
Thinking, expanded Work Details, tool-output, and approval
command scopes, and expanded Work Details merges those of the agent messages and
prompts it folds. Collapsed disclosures publish no inner surface.

Seven registered product dialogs publish their exact parent surface:
Conversation fork body, command-output body, tool-call-details body, code-block
Markdown preview, code-block Mermaid diagram, Current Plan Markdown preview,
and Task Start body. Command Output additionally merges the scope of the Code
Block it shows, or publishes the `pre` of the note that stands where there is no
output. Tool Call Details merges the scope of each box it shows, under the names
its input and result pieces go by, and each box merges its own Code Block's or
publishes the `pre` of its note; the code-block
and Current Plan Markdown previews delegate the shared preview's code and table
scopes; the Mermaid diagram adds the source it shows when Mermaid cannot draw
it; and Pull Task Start merges its base/head relationship `dl`. A modal may
therefore select among parent and nested surfaces. Each
registered popover continues to publish only its own root as an optional
surface. Composer textareas, control strips, native editable internals,
document/window scrolling, and other undeclared overflow remain with their
native owner.

Containers merge only active direct-child scopes. Workspace, an open
registered modal, and an open registered popover are exclusive interaction
contexts, so overlay scrolling never shares a selection set with background
workspace surfaces.

Eligibility directly checks the bound element, current declared-axis overflow,
layout box, visual viewport, and clip roots. One eligible
surface enters active mode directly. Multiple workspace or modal surfaces
receive temporary same-width `ASDFGHJKLQWERTYUIOPZXCVBNM` codes in visual
order and appear in their context-local native modal selector; a popover with
multiple eligible surfaces rejects entry. Parent and nested badges use
deterministic non-overlapping placements within the visual viewport. The
selector session freezes the context, surface IDs, element bindings, declared
and available axes, geometry, and codes. Ancestor scrolling, viewport, zoom,
geometry, visibility, axis availability, topology, route, or context changes
close that session instead of reallocating or retargeting it.

Active Scroll mode sends `J/K` by 10 percent and `D/U` by 50 percent of the
selected scrollport height. `H/L` moves left or right by 10 percent of its
width. Every delta is at least one CSS pixel and clamps immediately to the exact
axis boundary. Supported commands are consumed even at a boundary and accept
key repeat without chaining into a parent or the window. The context-local HUD
shows the active surface label and a `?` shortcut-help affordance at the
outlined surface's top-right corner. If the surface is too short to contain
the label, the HUD uses available space below or above it in the same context.
`Escape` closes only Scroll mode. A non-repeated,
non-composing `F` without Ctrl, Alt, or Meta first closes active Scroll mode
and releases its scoped observers, then captures a fresh Action Hint snapshot
in the current context. A context with no eligible action leaves no stored
keyboard mode. Under the same key guards, `S` revalidates the active binding
and gathers the currently eligible surfaces in that context. If another
surface is available, it closes the active session and starts a fresh Scroll
selection, including the current surface and any newly visible nested
surfaces. A context with only the current surface retains its active session.
Canceling reselection returns to Normal without restoring the previous Scroll
session. Scroll selection continues to treat `F` and `S` as possible surface
codes rather than switching modes.

Action Hint and multi-surface Scroll selection show only their target badges
and outlines. Their title, instructions, and typed-code status remain available
to assistive technology without occupying product UI. The App Shell owns one
global native shortcut-help dialog rather than duplicating it in every
context-local presentation. Outside editing fields, a `?` keydown without
Ctrl, Alt, or Meta that is neither repeated nor composing opens it from Normal,
Action Hint, Scroll selection, or active Scroll state, and closes it again from
any of them. Entering help first closes any active mode and its frozen
snapshot.

The help is an ordinary modal context rather than a stored mode, so `F` and `S`
work inside it and `T` waits until it closes. It covers any dialog that was
already open: that dialog stays open, but context resolution passes over it
until the help closes, while a dialog that opens over the help competes with it
as usual. `Escape` in a mode started inside the help closes only that mode.
Closing the help with `?`, `Escape`, or its Close button, or a close the browser
makes on its own, such as after a back gesture, ends any mode started inside it,
returns to Normal, and restores the original focus target. It never recreates a
previous overlay session.

Active revalidation preserves the exact context, surface ID, element binding,
and axes. Scrolling the selected element itself keeps the session active;
ancestor, sibling, viewport, or ownership movement revalidates it. A label or
layout change on the same binding patches or repositions its HUD, while loss of
visibility, overflow, axis availability, or ownership closes the mode. The
reusable non-interactive HUD and outline are mounted by the active context
itself: the workspace owns one for Task list or Conversation, while each
registered product dialog or popover owns one inside its retained root. Native
scroll events, focus, Conversation anchoring, popover light dismiss, and
product-dialog refresh/close lifecycle remain owned by those components.

The workspace also owns the browser lifecycle for Task-store readiness. It
reads `GET /api/task-store/status`, which the backend answers while it prepares
the store at startup and answers `ready` once Tasks run, and forwards a snapshot
of that answer to Tasks. Task-store readiness gates every Task operation —
every agent shares the store — and alone presents the takeover recovery surface
while it blocks; an answer not yet loaded blocks nothing. Its control graph
separates attachment and suspension, a check in flight, a migrating store
rechecked on a timer, a failed store waiting for **Retry Task setup**, and that
retry in flight. A check that cannot reach the store, or gets no answer within
thirty seconds, keeps the last answer and stops rechecking until another check
is requested, such as by foreground recovery.

A separate workspace lifecycle owns backend-owned Codex readiness requests and
forwards a request snapshot to Settings. Codex Settings requests reads through
its [page refresh lifecycle](#settings), and confirmed runtime actions request
their own completion read. Connecting the workspace or recovering another
surface asks Codex nothing. A runtime completion read waits for any in-flight
status request, then reads the changed runtime. That
snapshot keeps frontend request phase (`checking`, `loaded`, or
`failed`) separate from the canonical backend status payload. A refresh may
retain the previous status while the request is checking. Retained readiness
does not enable restart or update controls until a status read succeeds.

Codex readiness gates only Codex surfaces and is consumed as derived
presentation rather than routing state: Codex Settings presents it, and routes
always open — a Task's conversation stays readable from the store while its
agent is unready. Section New's common fork chooser does not consult Codex readiness. The chosen
provider answers the explicit preview request, and its failure stays local to
that source selection.
No surface pre-guesses an operation's fate from the snapshot: a Codex-run
operation tried while Codex is unready is refused by the server, and the
refusal is the answer shown. Claude and Grok surfaces never consult Codex
readiness. Refresh in Codex Settings rechecks the canonical diagnosis; frontend
code does not compare versions or classify stderr.

One workspace-scoped Codex status lifecycle owns that request, the confirmed
runtime-restart and update mutations, their request generations, and the status
refresh after each. Restarting and updating both replace the shared runtime, so
the lifecycle admits one at a time through a single runtime-action graph:
`idle` to `restarting` or `updating`, and back to `idle` when that action
settles or the lifecycle disconnects. A completion from before a disconnect
changes nothing. Codex Settings emits both the restart and the update intent.
The workspace mounts one long-lived native confirmation dialog for each action.
A successful restart or update response does not release the Codex surfaces it
holds; only the refreshed backend readiness snapshot can do that.

The adjacent workspace-scoped live-update owner keeps one physical EventSource
while the document is visible and injects logical Task List, Task Detail, and
Watch capabilities into their existing domain owners. Moving among Tasks,
Notes, and Settings does not replace that connection. Task changes replace only
the Task Detail generation, and independently active filesystem scopes remain
separate logical Watch subscriptions. See [Live Updates](live-updates.md) for
the wire, ordering, and recovery contract.

This request ownership is scoped to the mounted browser component tree. It is
not exclusive ownership of Codex settings or actions across Caffold clients.
The macOS wrapper may consume the same backend status and capability APIs for a
native compact surface. The backend remains the shared owner of meaning and
mutation semantics; neither client recreates those rules locally.

## Tasks Layout and Detail Layout

`caffold-tasks-page` owns the home, Global New, Task Detail, and Section Detail
choice and connects the Task navigator. Task routes use their path schema. A
Section route is a root query route whose Managed Section ID is resolved from
the navigator projection; a missing Section replaces the destination with Tasks
home.

Tasks binds the New Task and Detail hosts' `hidden` from its selected view and
Task-store takeover. Detail binds its Task and Section hosts from the subject
and presented surface. Their children prepare and deactivate their work without
changing those parent-owned display choices.

`caffold-detail-layout` owns:

- the active Task or Section subject identity;
- the terminal toggle and the surface each subject returns to;
- shared Integrated Review, Git, GitHub, and terminal child activation;
- where the Task's conversation shows, as the Conversation screen or floating
  over a file screen or Browser view, and the room it takes there;
- translation between shared child intents and Task or Section routes;
- a bounded Integrated Review cache keyed by subject identity.

Detail passes the current subject, presented surface, and available tools to
`caffold-detail-header`. The header places the Task or Section summary, selects
the view switch's choices, and presents the repository menu and terminal
button. On a phone it takes two rows, the title alone and then the view switch
at the start with the repository menu, terminal button, and Task details at
the end; CSS grid placement moves them, not the DOM. It combines their
keyboard actions. The header keeps its own compositing layer, so the layers of
the screen under it change without redrawing it. Detail handles the controls'
intents against the active subject and its saved Review or terminal route.
Detail marks an open Integrated Review or Git file with `data-file-open`; at
560px and narrower its CSS hides the header so the file's heading leads the
screen, and Tasks reports the mark to the workspace.
Detail's private `layout/routes.ts` converts Review, Git, and GitHub selections
to the subject's address. When that address opens again, it restores the child
route and resolves Git and GitHub file paths against the selected repository.

For a selected Task, the Tasks page also passes the matching local
Active-list row to this layout, with whether the Section listing it is a Git
repository. Canonical Detail remains preferred. When it is unavailable, the
local row keeps only the common Task header identity and Archive action
present; provider status is marked unavailable, provider cwd is omitted, and
the view switch plus repository children remain canonical-Detail gated. The
shared Git and GitHub menu appears when the listed Section is a repository.
Its button stays disabled until canonical Detail names the Task's checkout,
which can be a linked worktree apart from the Section's repository root.
Outside a Git repository the header hides the button. On a phone, a Task header keeps
the view switch's row while it waits. A Task switch, deactivation, successful
Archive, or an archived or missing Task clears that fallback identity.

`caffold-task-detail` applies the selected Task's canonical snapshots and live
events, handles Task mutations, and mounts the conversation pane. It publishes
a subject snapshot upward and marks its Task seen (`PUT /api/tasks/{id}/seen`)
only while the window is visible and the conversation shows, on the
Conversation screen or in the open floating card. While the card is folded or
the terminal is open, an unseen Task stays unseen until the conversation shows.

Tasks hands Detail the presentation of each route. Browser view and the
file screens (Working Tree, Branch, a Git commit, Git Compare and GitHub
Pull Files) have the `code` presentation and host the Task's
[floating conversation](#floating-conversation). Task Detail is the
one element in that component's slot on every screen, so the conversation,
draft, and scroll carry over; only the frame around it changes. While the card
is open Detail tells Task Detail its conversation shows
(`setFloatingConversationShown`), which keeps the conversation, Current Plan,
and follow-up Composer active as on the Conversation screen, and it merges the
component's Action Hints and, while the card is open, Task Detail's Action
Hints, keyboard contexts, and scroll surfaces with the underlying screen's.
A field in the open card leaves editing for the card's header, and Tasks
asks Detail for that destination.

Task Detail uses the same work check for the Archive action and its request.
A running turn blocks archive. The server sets `backgroundBlocksArchive` when
background work also prevents archive. Any `backgroundWork` blocks forking a
Task and handing off its managed worktree. The external conversation dialog
uses the preview's `canFork` result.

Task Detail's private `layout/archive.ts` moves between `idle`, `archiving`,
and `forceOffered`. An archive refusal that names both `forceArchive` and a
worktree ID makes that target available in the Task details popover. Task Info
opens its native `force-archive-dialog` with the offered Task and worktree IDs.
Cancel and Escape keep the offer available. On
confirmation the archive owner checks both IDs against the current offer before
Task Detail sends the forced request. An ordinary retry clears the offer.
Leaving the Task releases the old focus target, closes the confirmation, and
retires the request. A late response cannot change the reopened Task.

During either request, Task Detail holds pin, prompt, and settled-prompts
actions. It draws the reason above the follow-up Composer unless a workspace
notice already stands there. The Composer uses the same reason for Send and its
locked turn options. Task actions hold their language-server requests on the
same archive snapshot.

Bot and Task Info use `caffold-preview-dialog` next to their popovers.
Each popover takes `previewCount` from the conversation detail when it opens.
The preview row appears only for a positive count. Its visibility and count
stay fixed until the popover closes. Opening Info sends no preview request.
On a direct visit to a Bot's Board or Files, the count first arrives when
[the conversation opens](live-updates.md#bot-list).

The dialog reads `GET /api/bots/{id}/previews` or `GET /api/tasks/{id}/previews`
when it opens and whenever the count changes while it is open. The result
includes current links and omits local file paths. An empty list stays open.
A failed read shows an error. The shared content dialog owns focus return.
The narrow dialog fits its content. The minimum height applies
inside the scrollable list so the list can shrink on short screens.
The dialog and Settings share `caffold-preview-list`, which owns each row,
the deletion confirmation and their keyboard actions. The title link and
the adjacent `caffold-copy-value` icon use the same URL.
The copy button owns its feedback and Action Hint. Confirmation sends DELETE
to the list path followed by `/{previewId}`. Its response settles the
confirmation and reports any cleanup error. The detail count drives the
list refresh even if it arrives before the DELETE response.

Task Info mounts both archive confirmation and `task-fork-dialog` beside its
popover. The same header opens them from Conversation or Review and restores
focus to the Task details button after cancellation. The Fork task row opens
the dialog in the folder New Task would start in and tells it whether the
source uses its own linked worktree. The dialog owns folder selection and the
fork request. Dismissal waits while the request runs. Leaving the Task closes
the dialog and drops a later completion. The dialog hands the created child
to the existing `caffold:task-created` owner and keeps a child it could not
open, so the next press opens that child. An ordinary failure stays in the
dialog. If the server reports that the source Task is gone, Task Info passes
the source ID and failure through the summary to the Task session.

For keyboard navigation, each of these layout owners merges only the public
scope of the child it currently presents. `caffold-tasks-page` composes Task
Navigator with the visible New, Recovery, Task-store recovery, or Detail owner.
The common Detail layout uses the same body selection for Action Hints,
keyboard navigation contexts, and Scroll. Each mode combines the scopes it
needs from the header, the presented body, and the floating conversation.

One pending prompt per Task belongs to Detail, whether it originated in the
Task Composer or was transferred from a New Task or GitHub creation surface.
For Global and Section New, Task Create gives the persistent Tasks page an
exact submission snapshot before that page starts creation. The page owns the
creation request and snapshot across Task and Section route changes. The source
Composer retains only its local in-flight state for pending presentation and
definitive-rejection rollback; it cannot issue a second request. The empty Task
answer carries the Task's Detail response, its Active list row, and that row's
placement. When it arrives, the page hands the Detail response and the
submission snapshot to Detail, and the row and placement to the navigator.
Detail passes the snapshot to the same submission owner as its follow-up
Composer. Creation and prompt submission are separate HTTP requests, while this
in-page handoff preserves the one-action experience and prevents a duplicate
request between them.

Task Detail delegates each submission to `layout/prompt-submission.ts`. The
module owns the pending request for each Task and applies its transition table
to submit, stop, upload completion, the prompt response, and confirmation by
the agent's history. A prompt with attachments enters uploading. Its private
`prompt-submission/upload.ts` prepares the paths, uploads the files in order,
and reports progress for each file and for the whole message. The last file
moves the request to sending. A prompt without attachments starts in sending.
Acceptance waits for the exact canonical item, and another submission can
replace that accepted request. Each completion applies only to its own request.
Detail passes progress to Conversation, and the User Message updates its
header and file-list bars in place.

Stopping an upload returns the prompt and its files to its Composer. A stop
during a running turn also asks Detail to interrupt that turn. A stopped
upload, failed upload, or definitively rejected prompt queues its folder for
removal. When delivery is uncertain, the files stay available to the agent.
The submission module's discard queue retries unreachable folders when
Caffold next answers a request and raises `caffold:origin-reachable`. Each
folder has at most one discard in flight. Any server answer settles it.

Detail's private `layout/turn-interrupt.ts` tracks Stop requests for the open
Task. The Composer holds Stop until the request answers or the Task reports
that the work ended. A Task working without a turn ID stays stoppable and a
repeat of that observation keeps its request pending. When a named turn gives
way to another, the new turn can be stopped. Once a newer Stop starts, the
earlier request can only return its cancelled messages to the Composer.
Only the request for the current work can show an inline error.
Leaving the Task retires its outstanding requests, including on a later visit
to the same Task.

Detail shows a prompt as soon as the browser sends it. While the POST is
in flight, the sending view keeps its local row and continues to show answers
and work updates. It retains new provider-identified user items in the Task's
projection and displays them when the response identifies the local send.
This also delays a concurrent user's new row in the sending view.

The response supplies the accepted turn and user-item IDs. The first matching
canonical record, from a stream or a Detail page, supplies the message and its
position while keeping the local DOM row. This also applies when the record
arrives before the response or the user has already sent another prompt.

If transport fails before a prompt response supplies its identity, a later
equal provider-projected message does not erase that outcome-unknown
submission: there is no evidence they are one event, so both remain visible. A
definitive rejection restores the owning Composer; no first-turn-specific
failure event or content-based recovery path exists.

Detail receives the backend's already-reconciled conversation projection. The
provider evidence, history/live authority, exact-identity requirement, and
publication contract are owned by
[Agent Runtimes](agent-runtimes.md#conversation-and-event-ownership). The
browser does not compare provider payloads, message text, timestamps, or
arrival order to reconstruct those decisions.

The backend publishes that projection through a Task-scoped `eventRevision`.
Each Task-event delta carries the revision captured when it entered the
projection, while each Detail snapshot carries the watermark covering its
events. For conversation events, Detail applies snapshots at the current or a
newer watermark and applies only strictly newer deltas. Deltas buffered before
a readable bootstrap pass through the same check, so a snapshot cannot be
followed by a stale intermediate render. A new stream bootstrap resets this
process-local baseline for its connection generation.

The conversation pane's `conversation-pane/task-metadata.ts` holds the current
detail and the last accepted session `revision` for each Task. Full reads and streamed
`task-state` updates use that revision to update the Task record, workspace
access, preview count, Composer settings, context usage, and the agent's
commands. A read with the same or a newer revision can replace the detail.
An unversioned update keeps the last session revision. Older reads and
history pages may fill an empty detail and leave the revision in place.
A partial update needs a detail for the same Task and keeps its workspace
access when the update omits it. A valid
loading bootstrap on reconnect retains the readable detail while its session
revision starts again. The session buffers the newest `task-state` until the
readable sync.

When the exact message confirms a prompt that started a turn, the submission
owner finishes the request and gives Detail the settings revision from the
prompt response. Detail's private `layout/held-turn-choices.ts` tracks the
minimum session revision for each Task awaiting settings. The Composer keeps
its one-turn choices visible and locked until Detail gives it settings at or
after the revision named by the prompt response, then releases those choices.
If those settings arrived first, Detail delivers them and releases the choices
as soon as the message is confirmed. A response without a revision releases
the choices on the next settings delivery. A new stream bootstrap also
satisfies an existing hold because session revisions start again with the
server. Steering a running turn preserves its choices.

Detail replaces history inside the snapshot's `eventsRange` and preserves
rows outside it, including any prompts repeated for context.
A snapshot without a range updates only the identities it contains.
The pane uses the server's event `scope` for both snapshots and live updates.
An event with `identity` scope keeps its displayed position across page
replacements and updates by identity and revision. Optimistic submissions
remain a local overlay.
See [Projection publication](agent-runtimes.md#projection-publication).

For canonical Task events, `position.anchorMs` places an event group in the
projected timeline, and `position.index` orders events sharing that anchor.
Both are backend-owned position rather than display time. A browser-created
optimistic entry carries only provisional request-state position until exact
identity handoff and Detail reconciliation replace it with canonical position.
If a malformed event has no readable position, the browser preserves the
projection order it received instead of manufacturing an anchor or update time.
`observedMs` is the direct per-event time shown by Conversation and Work
details, including a provider-history item time when one exists; `null`
suppresses a timestamp when history supplied order but no individual time.
Conversation keys entries by exact identity, not projection revision or
position. A canonical reorder therefore moves an existing entry instead of
replacing its DOM and state.

The Task Detail session acquires snapshots. Detail selects the Task to show.
The conversation pane's `conversation-pane/conversation.ts` retains one event list
per Task. The Conversation view reads the selected Task's list, and a prompt
response updates the list of the Task that sent it, even after a switch.
Equivalent records keep the same list on a repeated sync. Snapshots and
stream events enter that list with their resolved file links.

Within that owner, `conversation-pane/conversation/projection.ts` tracks publication
revisions for each event identity and membership extent, including deletions.
An older delta can still update an identity outside a newer page's extent.
After the submission owner reconciles any confirmed message,
`conversation-pane/history.ts` uses the retained history positions to track
pages and their cursors.

The session phases are inactive, waiting for bootstrap, waiting for readable
sync, streaming, REST fallback, unavailable, and absent. It alone transitions
the active attempt, while its Task stream owns logical subscription generations,
reconciliation, and transport presentation. The session gives an opened channel
eight seconds to deliver its first bootstrap, which the server keeps small; a
loading bootstrap ends that wait too, and the stream is ready while the session
waits for the readable sync with no limit of its own. The server ends that wait
with the readable sync or an error, and the live connection judges the link.
Absent holds why the Task is gone, archived or not found, and is entered only
from its Task stream's gone report; Detail's REST requests about the Task
report such an answer to the stream. Hiding and foreground recovery leave absent alone, and
only opening a Task again leaves it. The
workspace live-update owner separately owns the physical EventSource. Cursor
pagination stays outside the session, and a Task switch replaces the attempt
before a late response can update Detail. Provider transport and history
acquisition remain in their native architecture.

While the session is absent, Detail replaces whichever Task surface was in
front with the shared `caffold-task-absence` notice and closes the Composer,
dialogs, and current-plan strip. The notice is laid out like the Task Recovery
page, under its own header carrying the Task title Detail last knew, or
**Unavailable Task** when it knew none; the Task header above Detail stays
hidden meanwhile. An archived Task's notice offers Restore,
whose request Detail sends: success opens the Task again, a Task restored
elsewhere meanwhile opens as well, one deleted meanwhile turns the notice to
not found, and any other refusal is shown in the notice. The Task Recovery page
shows the same notice when its requests find the Task archived or missing.

`caffold-section-detail` owns fixed-context Task creation and
existing-conversation shortcuts for one Section. Switching Section context
replaces its Task Create instance and closes any read-only source preview. The
shared Task Create and cwd contracts are defined in
[New Task and directories](#new-task-and-directories).

Section binds Task Create's `hidden` from folder availability. It activates or
deactivates its two shortcut components through their public methods; each
shortcut owns its own `hidden`, derived from its active state and data.
A GitHub answer for the same repository may fill an inactive shortcut's cache,
but cannot show it. Reactivation uses that answer; a context change invalidates
it through the shortcut's existing request identity.

`caffold-section-conversation-shortcuts` owns its Codex readiness request and
derives capability presentation from that answer. It hides while inactive,
while installation is unknown, or when Codex is missing. An installed but
blocked row shows the backend diagnostic. Its private native
dialog owns Thread-ID input, cancellable preview generations, read-only preview
DOM, fork request state, focus restoration, and the synchronous created-Task
handoff. Input changes invalidate the preview. Preview loading may be cancelled;
once the provider mutation begins, Cancel and native dismissal stay locked
until the request settles.

An external preview whose provider status is `notLoaded` displays **Live status
unavailable** without inferring idle state, but it may still invoke Codex's
native stored-history fork. Idle previews are also forkable. Active,
system-error, and unrecognized statuses keep the action disabled.

The dialog sends the selected Managed Section ID rather than a cwd. The backend
resolves the current Section project root and returns the child placement. The
browser accepts only a distinct child ID placed in that Section, then hands the
created-Task answer to the existing `caffold:task-created` owner. It does not
infer source ownership, status, cwd, or conversation lineage.

Common Detail's private `layout/subject.ts` owns the selection. It distinguishes
no selection, a pending Task, a Task with canonical detail, an absent Task,
and a Section. Every Task snapshot carries the selected Task ID, including
an empty or absent snapshot. A matching list entry can supply a pending
Task's header. Only its own session can supply detail or confirm absence.
Creation binds the new ID before handing its detail and first prompt to the
Task screen, so opening its URL keeps the same selection.

A Task deep route is prepared before canonical Task loading. Shared repository
surfaces and the terminal are active only while the canonical Task snapshot is
available; until then, and while the Task is archived or missing, the
conversation slot is the surface on screen and they hold no active lifetime. Section repository
capability comes from the local Section projection and needs no backend Section
detail endpoint. The selected Section follows projection changes to its logical
path and repository capability. Same-subject surface switches retain safe local
DOM state; subject or repository-context changes hard-rebind external context.
If a Section loses repository capability, an active Git or GitHub surface
returns to its fixed-context New Task route, and an active Review stays on the
folder's files. Outside Git, Detail offers a Section's Review while its folder
is there, as the terminal is.

The browser reads only `readiness.state`, `blocksTaskOperations`, and
diagnostic facts supplied by the backend. The compact workspace Settings action
reflects that state and enters Codex Settings directly while setup is required.

Same-Task switches do not interrupt or recreate the Task stream. A Task switch
invalidates Task generations before the new Task can render. Task and Section
Summary components send intents upward and do not own repository requests.

## Detail children

### Conversation

The conversation pane (`caffold-conversation-pane`) mounts Conversation
above the follow-up Composer dock. It supplies
the Current Plan strip to the dock, appends a suggested prompt to the active
input, and asks the transcript to reconcile its scroll when the input grows.
The pane combines its children's keyboard actions and directs each prompt
result back to the input that submitted it. Task Detail owns the prompt request.
When the active follow-up Composer requests another agent, the pane opens its
Handoff dialog for that Task. The dialog hands the created Task and its
preparation prompt to the Tasks page only while the source is still visible.

Task and Bot conversations use the same projection and transcript. The
projection indexes event identities in the current ordered array. A patch
can replace one record or append to the end. An earlier insertion or a local
prompt confirmation goes through the ordering rules. Snapshots keep equal
records by reference while advancing the applicable revision. Loading,
replacing and deleting history remain decisions of the projection and
history owners.

Conversation passes the ordered events to `ConversationTimeline` in
`conversation/timeline.ts`. It reads the Task's active turn and the pending
approvals in those events to decide which rows to show. It reuses a turn's
rows while its events, active state, pending approvals, file root, language
and time zone agree. It places those rows in event order so an answer can
appear after a different turn's prompt.

Inside the timeline, `turn-rows.ts` decides which parts of one turn to fold
into Work Details or an acknowledgment. Both standalone events and events
within a turn use `event-rows.ts`. The timeline and the components that draw
its rows share the row types in `conversation/entries.ts`. Work Details
uses the same user message presentation as the transcript.

Conversation remembers each Task's Thinking disclosure choices by entry.
Its private `conversation/reading-position.ts` module remembers each Task's
visible event and its offset, or follows the bottom. While Markdown renders,
it can hold that event through successive changes in height. Scrolling to
another message replaces that anchor. When the row disappears, an enclosing
run, Work Details or acknowledgment takes its place. For a deletion the
next surviving row takes priority over the previous one. Only the visible
transcript observes its scrollport, column and rows or holds a disclosure
summary in place. Leaving it releases those observers and scheduled frames,
including when another Task reuses the same scroll element.

The dock mounts the selected Task's own Composer, places the workspace or
archiving notice above the input, and keeps the same input and attachments
when the person returns to that Task. An inactive Composer is retained while
it has a draft, attachment, or error to restore, or its Task has a pending
prompt request or a message with an unknown delivery outcome. The dock
also keeps the six most recently used clean inactive Composers. Moving
from Tasks to Settings ends editing and transport work with the mounted
Composer and its draft in place.

The dock hands a follow-up Composer the commands its Task's agent lists (see
[Agent Runtimes](agent-runtimes.md#runtime-comparison)); New Task has none. The
Composer passes them, with its prompt and whether the prompt has focus, to two
children. `caffold-command-menu` is a manual popover the Composer places
with an anchor on its panel, since a popover in the menu's own root could not
reach that anchor. It stands above the panel at its width and opens itself
while the prompt is `/` and the start of a name it matches. It owns the
highlight and Escape's closing, which lasts until the prompt changes, and the
Composer hands it the prompt's keys first: Arrow keys move the highlight, and
Enter and Tab choose, which the Composer answers by writing `/name ` into the
prompt without sending. The prompt keeps focus, and it cannot name an option in
the menu's root with `aria-activedescendant`, so the menu reports what is
highlighted, with its place among the matches, for the Composer's status line to
announce. The name column is a grid column shared through subgrid with a hidden
row of every name, so it fits the longest name the agent lists whatever is
matched, up to 40% of the menu, and a longer name wraps.
`caffold-command-hint` is a line of its own right above the panel that
shows a command's argument hint once the prompt names it in full followed by a
space, starting at the prompt's text in the prompt's own typeface and size. The
line is part of the Composer's height, so the Current Plan strip stands above
it as it does above a taller prompt. A prompt that starts with `/` uses the
code typeface while the agent lists commands.

New Task and follow-up Composers each own a `composer/voice-input.ts` instance.
It manages one recording from the microphone request through transcription and
releases it on cancellation or disconnection. The recorder owns the microphone
tracks and Web Audio resources. The Composer captures the draft selection,
inserts the transcript there, and submits through its form if Send was chosen.

The Composer and Task dialogs use `caffold-turn-options` to fetch the model
and approval-mode lists, resolve the choices for a turn, and decide when
they can submit. It asks each agent for its models in a separate request to
`/api/agent/models`, so an agent that is slow to answer holds back only
its own list. A change of Task or its active model invalidates the previous
lists and outstanding requests. The picker uses the remembered model when
it matches a single option. When an existing conversation's saved model
is unavailable, the picker waits for a new selection before allowing Send.
Drafts and conversations without a saved model take the first default in Codex,
Claude, Grok, Antigravity, GitHub Copilot, Muse Code, and Goose order once
each eligible agent before it has answered or failed. If none offers a
default, it takes the first model offered in that order. Once a model is
shown, later replies to the initial requests leave it in place. The picker
owns agent browsing, model settings, and the handoff button. It shows a
loading note while an agent is answering. It omits agents that offered no
models and, unless the agent owns the Task, agents the server reports as
uninstalled. A listed agent that could not be asked is in
red with the reason and a button that dispatches
`caffold:open-settings` for that agent's page. The update Task and language
server install dialogs, which stay over a route change, close on that event. Its
permission picker owns the approval-mode menu and returns focus to the option
when a person cancels full access. Each picker declares its own keyboard
targets and applies shared button, option, and popover styles from
`turn-options/component-styles/`.

For a [deferred model](agent-runtimes.md#a-task-belongs-to-one-agent),
`caffold-turn-options` requests reasoning levels only for the selection,
including an automatic or remembered choice. It checks permissions
independently. Changing the Task or model or disconnecting the control
retires the request. Only its current response can update the selected
entry. A failed request stays unresolved until a retry, a new selection
or a confirmed catalog answer. Submission requires both the model's
reasoning information and an allowed permission mode.

In an existing Task or Bot, `caffold:turn-options-setting` carries one explicit
choice through the Composer and Conversation Pane to the active detail owner.
List refreshes still emit display updates only. The owner holds submission
until the request settles and uses the session revision to reconcile a
response with live updates. A new prompt captures the displayed settings before
uploading files, so another window's change cannot silently be overwritten.

What gets narrow reads the room it has, not the window, so the Conversation
screen beside the Task list and the floating card read the same rules. The
pane sets the shared edge for the transcript, Current Plan strip, and follow-up
Composer from the width of its `task-conversation-pane` container.
`--task-detail-column-inset` and the follow-up Composer's gutter are
0.875rem. At 860px and narrower the column inset is 0.625rem, and the gutter is
the [workspace tabs' inset](#task-workspace), which touch screens use at every
width. On a phone in portrait the pane places the follow-up Composer
edge to edge along the bottom and sets the shared edge to the workspace's
edge line. The model and approval-mode menus use the
viewport for placement. Conversation pads its scroller from those values and is
the `task-conversation` container its rows read inside that padding: a user
message takes up to 92% of its row at 840px and narrower, and at 600px command
and tool-call summaries leave out their metadata and the working row takes two
lines. An acknowledged turn's row, the Work Details summary, View output, View
details, and a prompt header's button that opens Agent Message keep their text
where it sits and reach `--interface-space-3` past it on both sides, so a press
and its highlight cover the space beside the text. The scroller's padding, a
row's own padding, and the space before a header's Copy hold that reach. The
Composer's form is the `task-composer` container for its tools row,
and the turn options measure the room their owner gives them, the
`turn-options` container, to show only the approval-mode shield where the row
has 20rem or less, in a Composer and in the dialogs that offer them alike.

Conversation's native scrollport has its origin at the bottom. Its single
content column keeps mounted entries in chronological order and starts at
the top when the conversation is short. Up to 32 rows stay mounted together.
For longer lists, `ConversationWindow` in `conversation/window.ts` uses
cumulative heights and binary search to find about four screens of rows.
The window advances by one screen at a time from the bottom origin.
Conversation draws the rows and reserves space for the ones it skips.
Estimates give way to measured heights, including the reduced gap between
folded acknowledgments.
Pending approvals, focused controls, selected content and dialog openers can
keep rows and their immediate neighbors mounted outside this window.
The history controls and working row remain outside the window.

Scrolling through loaded history reuses the retained data. The cursor still
governs requests for earlier pages. Browser search, selection and assistive
technology can only traverse mounted content. Closed Work Details and run
groups first draw their bodies when opened and retain them while the row
stays mounted.

At the end the browser follows live entries, Markdown, and images as they
change height. An update to an earlier answer leaves the latest visible
text in place. New rows appended to the visible end appear over 180 ms when
the reader allows motion. Streaming Markdown fades only the text it adds.

The working row reserves its one or two lines at the end, including while
idle or reconnecting. Its text and clock are active only while the Task shows
the current turn. Scrolling up carries the row out of view with the transcript.
Conversation remembers the visible event and its offset when the reader looks
back, loads older history, opens a disclosure, or returns to a Task. Native
scroll anchoring is enabled while reading back. A Task opened for the first
time goes to the end of its first page of history.

While a Task's details or its first page of history are still being read,
Task Detail shows one retained loading phrase centered over the Task area. A
conversation already on screen while its page is read goes without it.
The same element stays through both waits, so it neither restarts nor moves
when the Composer appears; Conversation draws no loading notice of its own.

Once drawn, the conversation pane stays mounted while another Task opens.
`caffold-task-detail-notice` draws the selection prompt, Git and GitHub
loading panels, and errors that cover the pane. It owns the recovery buttons
and their Action Hints. When a broken worktree can be deleted, the notice
opens its own confirmation dialog from the recovery button. The dialog
checks the current diagnosis again after a failed deletion. Task Detail
receives the resulting diagnosis for the selected Task and handles archive,
Section folder recovery, and retry requests from the notice.

Conversation owns the inline retry for a refresh failure while the selected
Task is still readable. Each Thinking row owns its native summary, its Hint,
and the Markdown beneath it. It reports the summary's position so the transcript
can keep it in place when toggled. Approval owns its offered decisions, Command owns
its View output, Tool Call owns its View details,
Run Group owns its
disclosure, Work Details owns its root
disclosure, Message Attachments owns each picture's preview, and Code Block
owns Format JSON, Wrap, Copy, and Preview. Markdown and the Command Output,
Tool Call Details, and Agent Message dialogs share Conversation's Code Block.
Markdown supplies each fence's code and language. The dialogs supply command
output, tool input, each text or JSON result, and the block an agent's message
opened with, labeled Plain text or JSON. Tool Call Details draws its input and
each piece of its result through its private `caffold-tool-call-piece`, which
draws a Code Block or, for content that is not shown or not there, a note; the
dialog decides which sections there are and what each holds. Each owner also says
whether the text is complete: Markdown's fence still open, and a command or
call still in progress, are not. A complete text is checked with the browser's
JSON parser, which only decides whether it is JSON; Code Block's private
`code-block/formatted-json.ts` then rewrites only the whitespace outside
strings. Code Block draws that text while Format JSON is on, its default, and
Copy takes what it draws.

Conversation mounts Command Output, Tool Call Details, Agent Message, Markdown
preview, and Mermaid preview beside its transcript scroller. Each opens as a
native modal over the whole app, including from the floating conversation.
Conversation opens the selected command or tool call from its current events.
An open Command Output or Tool Call Details follows the same command or call as it
reports more, drawing into the blocks already open so the reader keeps their
place; each opening starts at the top. For a `markdown`, `md`, or
`mermaid` fence, the code block supplies its source and the Preview button to
return focus to. The Markdown dialog uses the shared Markdown Preview to render
that source. The dialogs stay mounted across updates to the same Task and
close when the Task changes or its conversation is deactivated.

Command Output, Tool Call Details, Agent Message, the Markdown and Mermaid
previews, the Current Plan document, and the image preview show their content
inside the shared `caffold-content-dialog`, which owns the frame. The
owner gives it a title, an optional line under the title such as a status, a
file name, or a path, and the close button's label, and puts what it shows in
its slot. On a wide screen it is a window in the middle, 56rem wide, 72rem for
the image preview, and as tall as the screen allows. At 620px and narrower it
is a sheet along the bottom edge whose top edge alone is drawn and rounded; it has no
handle and does not follow a swipe. Agent Message sets `fit-content`: its window
and sheet are as tall as what it shows, up to those heights, past which what it
shows scrolls. The list of a calendar day and the voice call detail set
`short`. Their windows are up to 32rem tall and their sheets occupy 80% of
the dynamic viewport height, however much they show. The title and its
line each stay on one line and end in an ellipsis, so the header has one height
for a title alone and one for a title with its line. The close button is the
shared compact icon button, and what it draws, its square or on a phone its icon
alone, stands as far from the end as the title from the start. The window grows and fades in as it opens,
and the sheet rises from below. Every close, by the close button, `Escape`, a
press outside through `closedby="any"`, or the owner, plays the leaving motion
before the native dialog closes; reduced motion skips both motions. The focus
then goes back to what opened the dialog, unless the owner closed it, as it does
when the Task changes. The frame publishes the dialog's modal keyboard context
with the close button's Action Hint and merges the owner's Action Hints and
scroll surfaces into it.

When an issue or schedule replaces its content in place, the frame animates
the body out, lets the owner draw the new content, and resets the body's
scroll position and focus before the entry motion. A newer request or
closing the dialog cancels the transition. The original opener stays the same.

The conversation switcher keeps its own native dialog and borrows that frame's
look: the same window and header, a sheet along the bottom edge at 620px and
narrower, and the shared compact close button. It is at least half its tallest
on a wide screen and at least half the screen tall as a sheet. Both tabs' lists
are laid out in one grid cell with only the shown one visible, so the longer one
sets the height and changing tabs moves nothing. Its close button stands by
the X itself rather than the square around it, as far from the end as the title
from the start, and its rows end there too. It opens and closes without the
frame's motion, so the Action Hints `T` raises land on rows already in place.

The Mermaid preview dialog shows its own diagram component, which draws the
source in the browser with the official Mermaid library, a pinned release
imported from jsDelivr at first use, at Mermaid's default strict security
level. Mermaid keeps one page-wide configuration, so the
component applies the resolved theme, the UI typeface, and the Conversation text
size right before each render and runs renders one at a time. It waits for that
typeface to load first, since Mermaid sizes each label by drawing it. The
component sizes the SVG to its viewBox, so the diagram shows at its natural size
and scrolls inside the dialog. Like Markdown Preview's
`--markdown-preview-scroll-end-clearance`, its optional
`--mermaid-diagram-scroll-end-clearance` token, which defaults to zero, adds
room after the diagram's end; the dialog sets it where it opens as a phone
sheet, as the Markdown preview and current-plan dialogs set Markdown Preview's.
It keeps one current SVG: a closed dialog keeps
the result for the same source and appearance, and a changed theme or setting
draws again while the dialog is open. Mermaid cannot stop a render, so one that
finishes after its source, appearance, or dialog changed is dropped. When
Mermaid cannot read the source or the library cannot be fetched, the dialog
shows the reason, the source, and Retry. The browser keeps a failed module
address failed for the page, so Retry asks for the library under a new address.
Diagram links keep their native behavior and publish Action Hints.

Assistant Message mounts the shared `caffold-copy-value` as its Copy and hands
it only the text to place on the clipboard and the name "message". That
component owns the button, the outcome it shows on its icon alone, and the
timer that clears it. It copies the message snapshot's text rather than the
rendered Markdown, and text arriving for a different message retires a copy
still in flight. A message without text, as one holding only suggested requests
is, hides Copy. Assistant Message
also mounts Suggested Prompts below its body with the message's suggested
requests and Conversation's controls-disabled state. That component owns one
button per request and never writes to the Composer: choosing a request emits
an intent that Conversation accepts only from a message it shows, for the
current Task, while the Task can be reached, and forwards to Task Detail, which
hands the request to its follow-up Composer. The Composer owns the draft and
appends the request after it only while its prompt field takes text, so voice
input filling the field is never overwritten. Thinking Markdown
intentionally remains outside code-block controls.
User Message draws a prompt from a snapshot of its text, pictures, delivery
state, time, uploading file lines, `sentByAgent`, Task ID, and file links, and
mounts Message Attachments for the pictures; a generated picture's entry mounts
the same list directly, and `caffold-tool-call-piece` mounts it for the image a
call looked at, drawn anew at each opening so the picture is the file as it is
then. A person's prompt shows the characters typed into the
Composer. A prompt with `sentByAgent` is outlined. For a `task-turn-event`,
User Message shows a localized outcome and links the title to the source Task.
Its Caffold header button opens the original event. A `schedule-prompt` shows
the saved name. Its button opens the scheduled and attempted times, time zone
and original prompt from the message itself. For a direct agent prompt,
Markdown draws the text with code-block controls, the Task ID, and the event's
file links, as it draws a final answer. The server resolves file links only in
agent messages and reasoning, so a local file link in such a prompt shows only
its text. User Message merges that Markdown's Action Hints and scroll surfaces.
Before the time, the prompt's header puts a Sent by an agent button for a
direct prompt, as tall as a control without making the line taller,
and then the shared Copy with the prompt's text and the name "message". A
prompt without text hides Copy, and User Message merges Copy's Action Hints.
Copy stands as far from the item before it as its hit box reaches past its
icon, so the box never covers that button. Sent by an agent emits an intent
Conversation accepts only from a message it shows, inline or in Work Details,
and Conversation opens
Agent Message with the block's keys and the message's time. Agent Message asks
`GET /api/tasks/{id}/reference` for the sending Task at each opening and keeps
only the answer for its latest opening; until that answer arrives, or if none
does, the Task ID stands in for the Task.
Conversation retains a prompt's entry by identity, so a delivery change or an
upload's progress patches the message already on screen.
Assistant Message, User Message, Thinking, Markdown, Run Group, and Work Details
merge only the direct retained children they mount. A stream patch can
therefore retire only the replaced
entry, approval card, or child owner while unaffected sibling, App Shell, and
Composer codes remain frozen, without introducing a descendant-DOM scan.

A finished turn becomes one acknowledged-turn entry when its only prompt
carries a `task-prompt`, a `schedule-prompt`, a `voice-call`, or a completed `task-turn-event`
`sentByAgent`, it completed, its final answer is exactly `[ACK]` once trimmed
and is not a progress message, and it holds no pending approval, generated
picture, or failure. Live events and reloaded history carry each of these, so
both fold the same turns. The entry keeps the entries the turn would otherwise
show. Conversation draws it as one row, a toggle holding a chevron, a title cut
short to fit, and the prompt's time. The title names the call event for a
voice input and uses the message header label for other prompts. Opening the
turn shows the sender and message. The toggle's name reads that title and the
time, and its Hint label carries the title. A row that follows another such
row drops the entry gap, so folded rows stack by their own height. Opening the
row draws the turn's entries after it as siblings, and Conversation remembers
the opened rows by entry identity and holds the toggle in place as it opens or
closes. A reading anchor on one of those entries falls on the row once the turn
folds.

Markdown draws an agent message, a reasoning summary, or a prompt an agent sent
from its text with Words, the `@pierre/words` Markdown renderer, a pinned
release imported from jsDelivr at first use. It shows its loading phrase until
Words first arrives and the text as written when Words cannot be fetched. Each
Markdown element keeps one Words session and hands it the whole text at every
change. The
session answers with the top-level blocks finished since its last answer and
the end that can still change. Markdown compares each block of the previous end
with its next version. A block whose next version only grew keeps its nodes
and takes what it added: text after its last text, inline elements, items, or
rows after its last, or one table cell filling while the cells after it stay
the same. Any other changed block is drawn anew in its place. A stream patch so
leaves the nodes, links, selections, and code blocks of finished and growing
blocks where they are. The code block of a fence still being written takes the
fence's further code and stays the same element once the fence closes, so its
Wrap and scroll survive. While a stream continues, added text arrives in a span
of its own and fades in over 180 ms, and so does a block that begins, unless
the reader asks for reduced motion. Code shows at once, and Markdown drawn
whole does not fade. The mark of a fade comes off when it ends, so moving or
showing the Markdown again does not fade it twice. A text that does not
continue the one drawn, a link reference or footnote definition, and a change
of Task, Task root, file links, or code-block controls draw every block again
without fading. Emphasis, code, and links still open at the end of the
text draw as if closed, and stay so if the text ends before they close.
Emphasis also opens and closes next to Chinese, Japanese, and Korean text. Raw
HTML reaches Markdown's sanitizer only as the elements it keeps or unwraps,
with the attributes it keeps; Words drops other raw HTML elements, and the
text of an HTML block made of them goes with them.

Task and Bot conversations use the same Markdown renderer. Like the server,
it excludes Caffold paths such as `/tasks`, `/bots`, `/workspaces` and
`/notes` from file resolution. It leaves native links without `target` when
`parseLinkRoute` recognizes a root-relative path, including links to other
conversations, Review, [Browser view](#browser-view), Notes, and Settings.
The App Shell handles a click or Action Hint in the current document under
the [History policy](navigation.md#history-policy). External web links and
paths such as `/api/health` open in a new tab.

For `/previews/<id>/…` links, the renderer reads the
[web preview catalog](security-and-approvals.md#static-previews) while
drawing the message. Messages drawn together share the request. A forwarded
link can belong to another conversation.
Only a matching entry with an address becomes a link. The renderer keeps
the page, query and fragment and uses the same click handler as the preview
list. A missing entry, unavailable address or failed read leaves the reason
next to the label.

For each snapshot and live event, `TaskConversations` asks the detail page
for a destination for each local file the server resolved. Task detail
links to Review at the source line when supplied. For a Bot, the server
requires an absolute path or local file URI under the current workspace's
`files/`. Bot detail opens Files with the path relative to that folder.
Markdown matches the original link target to the supplied URL.
A local file without a destination keeps only its label.

Conversation Markdown keeps each block in a template until it has replaced the
original image elements. This keeps the browser from fetching their addresses
while the block is being sanitized. Task detail passes the worktree root
or working directory as the base for relative images through `/api/image`.
Bot detail passes a null base. A relative link or image cannot identify
which workspace owned it when the Bot wrote the message. Absolute paths
use `/api/task-image` and must stay inside the server's workspace root.
An image inside a link keeps the link's action. A standalone picture opens
the conversation's image preview once the image has loaded.

`markdown-images.ts` handles local pictures for conversations and Markdown
Preview. Each body observes its own pictures, reads nearby files in chunks
and draws them from object URLs. It keeps a growing block's unchanged
pictures, aborts reads and revokes object URLs for removed pictures, and
releases them all when the body disconnects. A hidden conversation keeps its
drawn pictures and cancels pending reads until it is shown again.
External addresses and files that fail to load or decode show a localized
description.

Conversation mounts `conversation/components/approval.ts` for each pending
normalized approval. Approval owns its card DOM, request-error presentation,
styles, decision intents, Action Hint scope, and command/argument scroll
surfaces. Conversation keeps each card by approval identity within its entry of
pending approvals, controls pending membership and placement, and composes
their public scopes. A card that moves to another entry, as when a finished
turn gathers its pending approvals into one, is a new card. Task Detail
owns the approval API call and tracks the latest request for each approval ID
while that Task is open. It applies current replies through canonical detail
reconciliation, reports a missing or archived Task through its session, and
sends other failures to the corresponding card through Conversation. Leaving
the Task or finding it absent invalidates its outstanding replies. Equivalent
detail refreshes, request errors, and transport disabling preserve the card's
native focus, selection, and detail scroll. A different Task or approval
identity clears local errors.

Conversation mounts `conversation/components/older-history.ts` as a retained
child outside the timeline list. Older History owns its load button, loading
status, error and retry presentation, styles, and Action Hint scope. It receives
Task identity and request presentation from Conversation and emits load or
retry intent upward. Equivalent snapshots retain its button or loading phrase DOM.
Conversation composes that child's scope, forwards its intent, and owns scroll
triggering and anchoring. The pane's `conversation-pane/history.ts` owns
pagination and automatic gap recovery through one request controller.
It joins received history spans and responses to their continuations.
Only confirmed history positions count toward a span. An open extent does
not prove that the browser has loaded the whole interval. A first response
without a range can contribute a single history position as a connection
anchor without claiming an interval or triggering traversal.
An unscoped cursor remains a manual paging hint. When no authoritative page
continuation exists, that hint connects its response to the first position in
the entry that supplied it, even when their positions do not overlap. The hint
retains that source position so a later hint cannot bridge an earlier gap that
was never read. Cursor selection, request ownership, and response joining use
the same continuation. It automatically fills only holes between retained pages,
stops once they join, and preserves the oldest page's continuation for manual
scrolling. Loading shares one request; invalid/repeated cursors, failures, and
lack of progress block automatic traversal until explicit retry. Task changes,
background suspension, deactivation, and a new stream bootstrap cancel the
obsolete HTTP consumer and invalidate its completions. On idle Task entry,
the resumed canonical snapshot may satisfy the first history request before
its HTTP answer arrives; that snapshot immediately clears loading and retires
the unnecessary consumer. Its later response cannot affect another request.
An unresolved gap remains visible even without a continuation cursor; retry
is offered only when a cursor is available.
The controller has inactive, ready, loading, and blocked states; transport and
provider subscription state remain with their existing owners.

### Current plan

`caffold-current-plan` is mounted by the conversation pane in the dock's
Current Plan slot. The Composer and any notice above it determine the dock's
height. The plan sits above both and can appear or disappear with the input
still in place. Conversation keeps a projection-independent bottom
scroll allowance large enough for the compact floating control. The parent
supplies the selected Task identity, that Task's canonical `cwdPath`, the Task
project root used only for file-path presentation, and the workspace live
updates capability. A missing or unresolved Task cwd deactivates the feature;
the browser does not substitute the project root or initial workspace path for
the filesystem query.

The component reads `GET /api/current-plan?path=...` and owns the resulting
`absent`, `ready`, or `problem` domain projection. Its control graph has only
`inactive`, `reading`, and `settled` nodes. The latest read failure and the
Watch interruption stay orthogonal to that graph and to each other, alongside
request and context generations, the Watch subscription, and cleanup.
Task/cwd replacement rejects stale completions. Watch events and transport
recovery trigger a fresh REST read instead of changing plan state directly;
[Live Updates](live-updates.md#filesystem-watch) defines when they reread and
when an interruption clears. An equivalent projection leaves the DOM alone, and
without a `ready` or `problem` projection the strip has zero layout height, even
while a read or its Watch is failing.

The Plan and Checklist actions share the feature-private
`caffold-current-plan-document-dialog`. It reads current bytes through the
ordinary Files API whenever a document opens, aborts stale loads, refreshes an
open document on invalidation while preserving scroll when possible, and
restores focus on close. The dialog keeps the Files path as request identity and
uses the shared Task file-path presentation rule to show a project-root-relative
label only when that path is contained by the root. In the ready summary, the
Plan title and checklist progress are the two padded action segments; the
visible `Current plan` label and duplicate document buttons do not form a
second control row. Status stays on that row. A `problem` projection replaces
both segments with one status segment, while a Watch interruption or failed
reread keeps the `ready` segments and adds an icon-only status segment. Either
segment opens the component's native `popover="auto"` status panel, which lists
each issue with its original error and offers Refresh for a Watch interruption
or failed read. Refresh rereads the projection and never clears a Watch
interruption. The panel publishes its own popover keyboard context, which is
session-bound only while Refresh is available. Rendering delegates to the
reusable `caffold-markdown-preview`, whose task-list controls are disabled; the
dialog names the plan's folder and the Task root for its images, as
[Integrated Review](#integrated-review) describes. Neither component writes
plan files. The product-level file convention belongs
to [Product Workflows](../product/workflows.md#current-plan-documents).

### Floating conversation

`caffold-floating-conversation` frames Task Detail in Detail's
subject slot. As the Conversation screen it steps aside and Task Detail fills
the body. In Browser view and on file screens, the slot becomes a layer over the
Detail body that takes the pointer only on the component's button, card, and
resize handle. A round button at the body's bottom inline end opens the card
and has a translucent fill that shows the content beneath it. The card's header
folds it. The button and the card keep 0.75rem from the body's edges, or
1.25rem on iOS, where the page can reach the screen's rounded corners. The
layouts that set the inset tell iOS by
`@supports (-webkit-touch-callout: none)`, which only iOS's WebKit supports.
Each slot of the screen under it isolates its own stacking, so what that screen
raises, such as the pane resizer and a foldable's list drawer and its shade,
stays under the button and the card. The
header carries the conversation's icon, takes the focus when the card opens, and
shows that focus with its hover fill, which the card's rounded corners clip; its
Action Hint badge sits at its end (`center-end`). The button and the header
both take `C`. The person can keep the card open while reading a file or
watching the browser. At the phone width where
Review shows its list and file in turn, the card opens as a sheet over the whole
screen: a manual popover in the top layer, above the Detail header and the
workspace's corner controls. A popover's own backdrop lets taps through to what
is under it, so a second manual popover shown just before the sheet dims the
screen and folds the sheet when the sliver above it is tapped. The sheet has no
grip and no resize handle, and with the focus on its header the keyboard stays
down until the person taps the Composer.

Outside the phone width its top inline-start corner resizes the card. It opens at
a third of the body's width and two thirds of its height, never smaller than
Detail's `25rem` by `32.5rem`, and always within the body's insets. A frame of
the card's size over it, outside the card's clipped corners, carries the handle:
a `<button>` whose 5px mark runs along the middle of the 1px border, round the
corner curve and 3px into each side, in the pane resizer's `--border-strong`.
Under the pointer, in focus, or while dragged, the mark and a 3px line along the
top and inline-start sides, stopping where the far corners begin to curve, take
the pane resizer's `--resizer-hover-bg`. Dragging changes the width and height together,
from `20rem` up to the body less its insets; the arrow keys change them by 24px,
or 72px with Shift, as the pane resizer's do, and its Action Hint is a
separator's, which focuses it.

The component owns whether the card is open and the size the person gave it. It
reports each change of the first with `caffold:floating-conversation-change`: a
fold at once, while the conversation still shows where it was, and an opening
only once the card shows, so Task Detail places the conversation in a laid-out
scrollport. WebKit drops the position of a scrollport that was hidden and
reports the drop as a scroll when it shows again; told before the card showed,
the conversation would keep that drop as the reader's place and open at its top.
When returning to the full Conversation screen, the card applies its docked
layout before Task Detail measures the reading position.
Detail folds the card when the subject changes or the destination has no
floating conversation. On a phone, following a file or password link from
the sheet also folds it as the route changes. The card otherwise stays as it
was across eligible screens. A reload starts folded. The device keeps the
size in `localStorage`
(`caffold:floating-conversation-size`). `Escape` from the card's header or any
other control in it folds the card and returns focus to the button, as does the
header; a menu or dialog open in the card takes its own `Escape` first, and on
the resize handle `Escape` returns focus to the header, so the next one folds
the card.

Detail's snapshot also says whether Task Detail's record of the Task is unseen.
While it is, the folded button carries the Task list's green dot, its size
without its blink, ringed in the surface color. The dot is placed from the
button's center, out at 45° to a pixel inside the middle of the border line, so
it rests on the circle's top right edge at any Interface size, and the button's
name, title, and Action Hint read `Show the conversation — completed, not
viewed`.

Detail's body publishes `--task-detail-floating-clearance`, a registered
length covering the button and its insets. Browser view uses it on either
side of notices along the bottom of the stream. Opening, folding or resizing
the card leaves that space unchanged.
Review, the Git commit and Compare pages, GitHub Pull Files and Bot Files pass
it to the file viewer as `--file-viewer-scroll-end-clearance`, and at the phone
width to their file trees as `--file-tree-scroll-end-clearance`; Review also
keeps its find results above it there.

### Integrated Review

`caffold-task-review` is the sole owner of Working Tree and current Task Branch
review. It owns:

- scope, navigator, viewer, base ref, and selected path;
- one root watch while active, whose changes and recovery it hands to its
  children;
- Changes/Files, Diff, and file-capability-aware Source/Preview reconciliation;
- the error notice, each navigator's scroll, and what its split view shows on
  the folded drawer's strip.

Three Review components below it own one part each, and each wraps a component
that only draws:

- `caffold-review-working-tree-changes` reads Git status and lists the
  uncommitted changes in `caffold-git-diff-changes-tree`, grouped by how they
  are staged, with the Review branch changes action when there are none;
- `caffold-review-branch-changes` reads the branch refs, checks the chosen
  base, and lists what the working tree changes since it left that base,
  untracked files included, in the shared `caffold-git-compare-tree`;
- `caffold-review-selected-file` decides what `caffold-review-file-viewer`
  shows for the selected file and representation, loads it, and keeps where
  each view was last read. It hands the viewer the representations Review
  offers with `setChangeChoices()`, which the viewer's header draws even before
  a file is chosen, as Commit and Compare offer Diff and Visual. A choice there,
  `caffold:file-viewer-change-intent`, and a notice's action, such as View
  source, `caffold:file-viewer-notice-action`, both come back from the viewer
  as a representation intent.

Both changes components answer the selected file's change, its diff, and the
versions its diff compares for the viewer, and raise intents for the route
changes they ask for.

Changes and Files end each list's heading. The drawing components leave a
`header-end` slot at their heading's end, which the changes components and
`caffold-file-navigator` pass on, and Review puts a choice in each list's. The
heading's grid gives its text what the choice leaves. A choice pressed from the
keyboard hides with its list, so once the route shows the other list, Review
focuses the same choice in that list's heading.

Detail captures the visible navigator's position before leaving Review. The
shared File Tree restores it in the frame where the list first has a size,
before that frame is drawn. For a file opened by a link, Files waits for the
directory reads that put the linked row in its tree. After restoration, File
Tree scrolls only as far as needed to show the row, including when a person
opens the folded drawer. Changing the selected file discards a pending
reveal.

A view's place is kept in the terms of the leaf that drew it: for source or a
diff, whose wrapped rows change height with the viewer's width, the row at the
top and how far into it, with the sideways scroll; the scroll of Markdown; for
a PDF, Word document, PowerPoint deck, Hangul document, or Visual, whose pages
and pictures follow the viewer's width and zoom, the page at the top and how
far into it; and for a workbook, its last sheet and where each sheet was
scrolled. A viewer taken off the page reads 0, so each leaf records its place
as it is scrolled while it is drawn. Source and a diff also hold a place they
are handed off the page until they are shown again, and return to their row
whenever their width or wrapping changes. The selected file takes the
place from the viewer when another view follows and right before it reads the
shown view again, as it does when Review comes back on screen, and hands it
back when it shows that view; the file viewer gives it only to a leaf of the
kind that recorded it. The places live with the cached Review, so a reload
starts every file at its top. Git and GitHub hand no place back.

Both scopes compare the working tree with a commit, their base: Working Tree
with HEAD, or the empty tree before the first commit, and Branch with the merge
base of the chosen base and HEAD. A file's diff holds its staged and unstaged
changes together, and in Branch its committed ones too. Each scope names its
base to the Git routes, `HEAD` or the base ref, and the server resolves it,
decides whether git tracks the file, and compares an untracked file with
nothing. A file's status letter is its change from the base; how a Working Tree
file is staged shows only in its group. A closed folder, here and in the Git and
GitHub trees, shows one letter for the files under it: `U` when one of them is
unmerged, else the letter they share, or `M` when they differ. An open folder
leaves the letters to its rows. Files marks its rows the same way from the
shown scope's changes, which Review hands to `caffold-file-navigator`; a
deleted file has no row there and counts only toward its folder's letter.
Inside a repository Files keeps the status column while nothing has changed,
so names stay put as changes come and go; outside one it has none. The viewer
names a diff's base after its status, as `vs HEAD` or `vs <base>`, with the
base written as the Branch list writes it. Git Compare alone compares two refs.

Source reads the file against the same base, and `caffold-code-viewer`
colors the number of each line added since it and draws a red rule across the
number column where lines were removed; a Markdown preview reads the file
alone. `/api/file` marks every line of an untracked file as added, and answers
a tracked file's `lineChanges` only when the file git compared has the git id
of the bytes it read; a file that changed between the two reads comes without
them until the watch reads it again. Since the base is a commit,
a moved ref reloads the shown file in either scope, as a change to the file
does; staging changes only the Working Tree groups.

The Integrated Review owner resolves file-open intents to a path and supported
representation together. A change is shown as Diff, its text, or as Visual,
the pictures on each side; a file is shown as Source, its text, or as Preview.
Text files support Source, Markdown adds Preview,
raster images use Preview, PDFs, Word documents (`.docx`), PowerPoint
decks (`.pptx`), Excel workbooks (`.xlsx`, `.xlsm`), Hangul documents
(`.hwp`, `.hwpx`), audio files (`.wav`, `.m4a`, `.mp3`, `.aac`, `.flac`), and
videos (`.mp4`, `.m4v`, `.mov`, `.webm`) use Preview alone, and SVG supports
both its source text and
image Preview. Every image the viewer can preview has Visual, and only raster
images lack Diff. A representation the file lacks gives way to the other one
of its pair, so opening a PNG from Diff shows Visual and opening code from
Visual shows Diff. The file viewer owns representation chrome and image
rendering, and delegates Markdown rendering, sanitization, fallback, and local
scroll to the shared `caffold-markdown-preview` component also used by the
current-plan dialog. It draws a whole document with Task Markdown's pinned
Words release, leaving unfinished syntax as written and a leading YAML
frontmatter block out. Raw HTML reaches its sanitizer as it reaches Task
Markdown's, with what drawing or describing an image reads.
Both name the Markdown file's folder and the Task root, so the preview draws
an image whose address names a file under the workspace root, read from that
folder, or from the Task root when the address starts with `/`, without its
query or fragment. It fetches each such image from `/api/image` whenever it
draws the Markdown, so a changed image appears once the file is shown again.
The page remembers the natural size of the 500 images it drew most recently,
and a preview drawing one of them again holds its place at that size until the
file arrives, so a restored reading position stays where it was.
An address with a scheme or a host, a path above the workspace root, an image
the preview cannot fetch or draw, and every image of an owner that names no
folder, such as a Note or a code block's Markdown preview, read as the image's
description.

The shared Markdown preview keeps root-relative links recognized by
`parseLinkRoute`, including links to Tasks, Bots and Notes. Other relative
links appear as text. Web and email links open separately. Following an
internal link in the current tab dismisses the enclosing schedule, run
history, Current Plan or code-block dialog, even when the destination is
another screen of the same Task or Bot. The App Shell handles navigation.

`file-viewer/components/details.ts` defines `caffold-file-details`, the file
viewer's Info button and File details, laid out as Task details is: the file's
name with its format or change status at the line's end, the folder that
unfolds the full paths (Path, and Repository first for a change), each with
the shared `caffold-copy-value`, the file's facts with their names in one
column, and Download as an action row. The viewer's owner builds what it
shows with `file-viewer-presentation.ts` from a `FilePlace` that Detail makes
and hands to Review, Git, and GitHub with their other context: the root the
folder is read from (the repository, or the Task folder outside Git), the name
that root goes by, as Task details names where the Task works, and how a path
reads on the server, through `directoryPathDisplay`. A file directly in the root
names the root. Every new viewer state closes the popover, which folds its
paths and cancels any pending request for file facts.

In Review, `selected-file.ts` names the current file for a Working Tree or
Branch change. Its status heads File details and its Format, Size, Modified
and Diff appear in that order in every available view. In Visual, the
working tree side identifies the current file. Deletions, commits, Compare
and pull requests show the change alone, without a disk lookup or Download.

File details takes Size and Modified from the text file response. When the
read lacks those facts, opening the popover asks HEAD of its Download link,
`/api/download`, which answers the file's Content-Length and Last-Modified.
Until then Size shows the fetched preview Blob's size, or the size a video's
first byte named, when there is one.
Modified reads "Unknown" only when the server does not say. `/api/download`
streams the file's bytes as an attachment without the viewers' size limits or
text checks, so a file no viewer can show can still be saved.

`/api/file` answers a file it does not show as text with `binary_file`,
`invalid_utf8`, or, for text over 1 MiB, `file_too_large`. Of a file over that
size it reads only the first 8 KiB, to tell a binary file from text. Review and
Bot Files hand a failed text read to the file viewer's `setReadFailure`, which
chooses by that code: these three show a notice with File details and
Download, and any other failure shows an error.

Visual reads the two sides of the change from `/api/git/diff-versions`,
`/api/git/commit-diff-versions`, or `/api/git/compare-diff-versions`, which run
the same git diff as Diff with `--raw` and name each side by its blob id, by
the working tree file, or as absent. The file viewer fetches each side as it
fetches a preview, a blob from `/api/git/blob` and the working tree file from
`/api/image`, and hands both to `caffold-visual-diff`. Side by side draws them
at one scale; Difference compares them pixel by pixel in a canvas and paints
the pixels that changed. A side the viewer cannot fetch or draw reads as
missing beside the other. A place handed with a change is returned to once its
pictures are drawn. The file viewer keeps which way Visual compares while
files change. Commit and Compare have no representation axis of their
own: they open each file in Diff or Visual by the same pairs and, for SVG,
offer both in the viewer's header.

The routes that read a file for a viewer, `/api/file`, `/api/image`,
`/api/document`, and the conversation's `/api/task-image`, send
`Cache-Control: no-cache` with an `ETag` made from the file's size and
modification time, and answer a browser that already holds that version with
304 without reading the file. A file without a modification time is sent with
`no-store`. A file read against a base adds the base commit and whether git
tracks the file to its `ETag`, so a commit that leaves the file as it was
still answers with the file's new line changes.
The file viewer draws the selected image or document from the copy read by
its private `file-viewer/preview-files.ts` module, and plays a video from the
address that module names. The module holds one slot
for a single preview or one for each side of an image comparison. Releasing a
slot cancels its outstanding read and revokes any Blob URL it created.
Review rechecks a preview when its watch reports a change to the file or
recovers, or when Review reads the scope's Git data again while showing the
preview. A successful read with the same `ETag` keeps the drawn copy. A
changed or absent `ETag` replaces it. Visual rechecks its working tree side.
A side read from git keeps the copy identified by its blob ID.

Images, documents, and videos also answer one `Range: bytes=` range with 206
and `Content-Range`, reading only that part of the file, and a range that
starts past the end with 416. `/api/git/blob` answers the same way; git cannot
start a blob in the middle, so it streams past the bytes before the range and
keeps only the range. `If-None-Match` is answered before the range, and an
`If-Range` that does not name the current version gets the whole file. A
video, whole or in part, is sent from disk as it is read, never held in
memory. Image and document viewers fetch their files through
`fetchInChunks` (`frontend/chunked-fetch.ts`) in 64 KB cells cut at the same
places every time, so the bytes of a large file
wait in line on the shared connection ahead of the page's other requests, the
live updates included, by no more than the cells in flight. The first cell
comes from the address the viewer names. Every later cell comes from that
address with `version` set to the first cell's `ETag` and `cell` set to its
number. The authenticated response uses `Cache-Control: no-store`. A version
mismatch returns 412, so the fetch starts again instead of joining two
versions. Each cell has an address of its own because
over HTTP/2 Chrome keeps only one of several requests for one address that are
in flight together. One count of cells in flight is shared by
every file being fetched, the most recently requested file first. It starts at
one and changes once a round trip by how long a cell waited for its first byte:
it grows while cells wait no longer than the usual round trip and a quarter of a
second, and shrinks otherwise. Thumbnails and local images in conversations
and Markdown Preview start fetching when they come within
2500px of view. An attachment the message itself carries as a `data:`
address is drawn directly. When a picture
to be sent is more than 216px on its short side, three device pixels for each
of its 72px thumbnail, the Composer's attachment strip draws it from a copy
reduced to that size; the image preview and the send keep the original. Until
a fetched picture is drawn, its place in Review, the conversation, a Markdown
preview, and the image preview shows "Loading image...", as a document viewer
does for its document.

PDFs, Word documents, PowerPoint decks, Excel workbooks, Hangul documents,
audio files, and videos share one document state in the file viewer, which
mounts the viewer for the document's kind and hands it the file fetched from
`/api/document`, or, for a video, the address it plays from. That route
answers each kind with its own content type, a video at any size and any
other file up to 100 MiB, and refuses any other extension. The viewer owns
rendering, document lifetime, and local scroll. It keeps the open document
until it is handed another file or a newer copy of this one, or leaves the
page, and opens a file at the place its owner hands with it and a newer copy
where the one before it was read. It returns to that place once the pages
have their sizes. PDF, PowerPoint, and Hangul reserve page or slide space
before drawing, and Word pages have their sizes once fitted to the width.

`caffold-pdf-viewer` imports its pinned pdf.js release at first use, hands it
the fetched bytes rather than the address, and draws a page as it approaches
the viewport. A page's own size is the size it prints at: its points, 72 to
the inch, at 96 CSS pixels to the inch.
The DOCX document component imports its pinned docx-preview release at first
use and draws the whole document inside a shadow root of its own, so the
document's styles and the app's stylesheet do not reach each other; embedded
fonts are not loaded. Before the document is attached, embedded HTML (`altChunk`), which the
library would run in an iframe of the app's origin, becomes a notice, and links
keep only their text. Pages split at the document's own page breaks and changes
of page size and where Word last broke a page when it saved the document, but
not inside a table, so a table that ran across pages stays on one longer page.
Word also marks the first line of a page that the document's own page break
already started, which leaves an empty page between the two; a page after the
first whose body is empty is therefore not shown. A Word page is laid out at
the size its document declares, which CSS cannot scale, so the document
component measures each page once when the document is mounted and sets its
CSS `zoom` from JavaScript to the scale Zoom gives it, then again whenever the
zoom or the room the viewer hands it changes.

The PPTX document component imports its pinned pptx-renderer release at first
use, parses the deck, and then draws its slides inside a shadow root of its own,
only those near the viewport. The renderer scales a slide to its container and
refits it when the container's width changes, so the container's width is the
slides' zoom: a fit leaves the container no wider than the slide, Fit page also
no wider than the room's height allows, and a percent sets that share of the
slide's width. The document component's CSS owns page
spacing and frames; as the renderer adds list items, the component removes
their inline bottom margin and frame shadow without changing slide contents
or dimensions.
Only http, https, and mailto links become
links out of the deck, opening in a new tab, and a link to another slide
scrolls the viewer to it, whether the link is on text or on a whole shape or
picture. Video and audio never play: as the renderer adds a video it becomes
its poster, an audio clip leaves only the picture the deck gives it, and media
without a picture becomes a notice. The renderer registers embedded fonts under
names of its own, so they cannot replace the app's fonts. Its PDF fallback for
SmartArt and EMF pictures is off.

`caffold-hwp-viewer` imports the pinned RHWP browser module at first
use. Its WASM is loaded from beside the module and initialized once for the
app session. The viewer passes the fetched bytes to RHWP and reserves page
space from the document's page geometry. It renders nearby pages with Canvas2D
and releases their canvases when they leave that range. It preserves the
page-relative reading position when the width or zoom changes or a newer copy
replaces the document, and frees the RHWP document when it is replaced or
the viewer is detached.

`caffold-xlsx-viewer` imports its pinned SheetJS release at first use and
turns the workbook into a drawing model (`xlsx-viewer/workbook.ts`): each
sheet's track sizes, hidden rows and columns, merges, frozen panes, cell text
as Excel displays it, links, and the CSS declarations of every cell style.
SheetJS reads values, sizes, merges, fills, fonts, and alignment; which style
each cell uses, the borders, and the frozen panes come from the workbook's own
XML, which SheetJS hands over unread. The viewer draws the sheet itself, in
its shadow root with CSS grid. Column letters, row numbers, and frozen rows and
columns stay in place with `position: sticky`, and only the rows and columns
near the viewport are drawn. Track sizes come from the workbook, and a sheet
can have 1,048,576 rows, more than WebKit lays out in one grid, so JavaScript
computes the visible range and sizes the tracks of each drawn block; CSS cannot
do either. Cell text is inserted as text and clipped at its cell's edge, and
only http, https, and mailto cell links become links. A sheet is paper in every
theme while its headers and the sheet tabs below it are Interface. Hidden
sheets have no tab. The viewer keeps where each sheet was scrolled, so a sheet
chosen again opens there, and a newer copy of the same file keeps the sheet
being read and those places.

`caffold-audio-viewer` plays the fetched file in the browser's own `<audio>`
controls, which preload only the file's metadata and never start by
themselves, from a Blob URL it holds only while it is on the page. Its
timeline stays left to right in a right-to-left language, as media timelines
do. Another file, a newer copy, no file, and leaving the page pause what plays
and revoke the URL, and a newer copy opens paused where the one before it had
played to; the file viewer's wait for the next file pauses it as it takes away
its input. The media element's `error` shows that the browser cannot play the
file, and a failed read that it could not be loaded. The player has no reading
place and no scroll surface. An Action Hint focuses it, and the keys it then
answers are the browser's.

`caffold-video-viewer` plays a video in the browser's own `<video>` controls,
which preload only its metadata, never start by themselves, offer full screen,
and play in place on an iPhone. The video is not fetched for it: the preview
asks `/api/document` for the file's first byte, which names its size and
version, and hands the viewer that address with `version` added. The player
streams the video from there, and as the server refuses that address once the
file changes, it never plays parts of two versions. The player fills the room
there is at the video's own proportions, so a small video is drawn larger, and
its timeline stays left to right in a right-to-left language.
Another file, a newer copy, no file, and leaving the page pause what plays and
take the address away, which ends its fetching, and a newer copy opens paused
where the one before it had played to; the file viewer's wait for the next
file pauses it as it takes away its input. A failed request for the address,
or a player that cannot fetch the video, shows that it could not be loaded,
and any other `error` of the media element that the browser cannot play it.
The player has no reading place and no scroll surface. An Action Hint focuses
it, and the keys it then answers are the browser's.

A load request leaves the file viewer's shown content, header included, in
place until the next state arrives. Once the wait passes 180 ms over file
content (source, a diff, a preview, an image, a document, or Visual), the
header takes the requested file's name, subtitle and File details, closing
the previous popover and dropping the line counts. The content takes no input
and fades over 800 ms, slowly at first, until it barely shows. As the fade ends, "Loading
file..." appears over it where the loading state shows it; with reduced motion
the content takes its faded look at that moment, without moving. Over a notice
or an error the wait turns into the loading state instead, and a viewer with
nothing shown enters the loading state at once. Deactivation by its owner and
disconnection end the wait; the four screens that host the viewer keep choosing
which response it accepts.

The shared file stack owns keyboard surfaces at the same boundaries. File List
merges its Refresh button with the public file-tree selection and directory
disclosure scope, File Navigator forwards caller semantics, and File Viewer
publishes its current source, diff, Markdown, image, PDF, Word, PowerPoint,
Excel, Hangul, audio, video, or notice leaf plus its existing Back and
Source/Preview actions, and merges File details' button, popover context,
folder line, Copy, and conditional Download.
Integrated Review chooses the current navigator and viewer roles and merges
those public scopes; it never queries a child's `.file-tree-scroll`,
`.code-lines`, `.diff-lines`, or directory buttons.

Integrated Review uses a bounded cache keyed by explicit Task or Section
identity. Disconnecting an inactive entry invalidates its requests and releases
its root watch. Selected path and current-branch root watch remain unique to
that cached review instance. Detail hands the active entry its context again
with every subject snapshot. Review fits the route it is handed to the bound
Task and the selected file, such as a representation the file lacks giving way
to its pair, and applies, records, and compares only the fitted route. A
subject refresh with the same identity, roots, and fitted route keeps the
newer Task fields, such as branch and HEAD, for later requests. Whenever the
handed route differs from the fitted one, Review asks for the fitted route's
address.

Each changes component tracks how far its read has come in one explicit graph
(`changes-reading.ts`): no data, a first read, a failed first read, data read
since Review last came back, data from before that, a reread of it, or a
failed reread. When the root watch recovers or a cached entry connects again,
both components mark their data as from before the return and drop answers to
requests sent before it. Review reads the scope on screen again at once, and
the other scope when it is chosen. While data from before the return is read
again, an empty list and the viewer's "No changes in this scope." show
loading, and the read's error if it fails; a list with files and an open diff
stay as they are until the answer arrives. Loading or an error replaces a list
only when that choice changes, so one reread following another keeps its
loading text. After reading Git data again, the viewer reloads a diff, source,
or preview already on screen without the loading state and keeps its reading
position.

#### Names in code

When its repository has [language servers](language-servers.md) on, Review
lets the names in Source and on the new side of Diff be pressed.

- Review reads the Task root's repository status when it activates, when its
  context changes, and on `caffold:language-servers-changed`, and again every
  second while a server is starting or asleep. The read as it activates or
  its context changes looks again for failed servers first, so one installed
  meanwhile starts. From the status and the
  extensions each server reads, `layout/code-names.ts` gives the selected file
  ready, getting ready with the server's progress, or nothing; Review hands it
  down to the code and diff viewers. A file outside the repository, such as a
  definition from a toolchain, has none.
- `syntaxLine` marks each identifier outside comments, keywords, and strings,
  constants included and a number's tail such as the `u32` of `10u32` left
  out, as a `.code-name` with its UTF-16 offset in the line. The
  `CodeNames` controller each viewer holds turns a press that moved no more
  than four pixels into the `caffold-code-name-menu` popover at the name, Go
  to definition and Find references, held off while the server gets ready,
  and keeps the name underlined while the menu is open, since a touch leaves
  no hover; Cmd or Ctrl goes straight to the definition. It raises
  `caffold:code-name-intent` with the line and offset.
- Review asks the server. One definition opens in Source at its line; a
  definition outside the Task root opens by a Review path that starts with `/`,
  from Caffold's root. None, a failure, or one outside the browsing root
  comes back to the viewer as a message in the same popover.
- Several definitions and any references open `caffold-review-places` in the
  navigator's place. The route keeps it as `find=references|definitions` and
  the name's place as `at=<file>:<line>:<column>`, so the list reloads by
  asking again, and its × button removes only those. On a phone the list takes the
  file's place; in the drawer widths it opens the drawer. Choosing a place
  opens it in Source at its line.
- `G` starts an Action Hint session over the names in view: each viewer's
  Action Hint scope includes them under `code.name.open`, which the keyboard
  coordinator keeps for `G` and leaves out for `F`. The dialog's names look
  dims the code around them and draws each badge small and translucent, and
  each name's target asks for `center-start`, so its badge sits over the start
  of the name on the name's own line. Choosing one
  opens the menu with Go to definition focused, so Enter goes; the menu does
  not carry the session on.

### Git

`caffold-task-git-layout` is a direct shared Detail child under the pathless
`tasks/(detail)/(git)` directory. It owns arbitrary Compare and bounded Log modes,
repository ref status, canonical reconciliation, domain-local routes, request
generations, and a refs-only watch while active. Log owns an explicit Fetch
request that updates the selected remote-tracking default branch and publishes
its relationship to the current checkout; activation and watch invalidation do
not start that request, and Fetch does not alter the active watch lifetime.

It does not own Working Tree status, current Task Branch comparison, or a Diff
mode. Compare and Log leaves retain their own list, commit, file, diff, and
source state, and each list draws its own heading in the shape of Integrated
Review's: Compare's names the range with its Base and Head selects, a commit's
carries the commit's hash and subject, after Back to log at 900px and wider
where no workspace Back stands above it, and Log's carries the branch, its
commit count, the Fetch relationship, and Fetch. A moved ref
rereads the open mode, so neither Compare nor a commit offers a Refresh.
Detail gives Integrated Review's, Git's, and GitHub's slots one heading
height, `--review-header-height`, a compact touch target with room above and
below it only where a pointer aims. Git's file viewers draw the compact chrome
Integrated Review's does, and every list and file heading ends its last
control at the workspace's edge inset, as the Detail header does. On a phone,
where compact buttons draw no square, the workspace publishes
`--task-workspace-edge-line`, the line a compact button at the edge draws its
icon on. Headings, list rows, the conversation's shared edge, Section and New
Task boxes, and the terminal's key row and button column start and end there;
the terminal's text keeps its own inset. The compact chrome takes two rows
there: Back and the path, then the owner's choice of representation at the
second row's start and the file's buttons at its end; Visual's comparison
choice starts under the choice.

### GitHub

`caffold-task-github-layout` is a direct shared Detail child under
`tasks/(detail)/(github)`. It owns GitHub availability, Issues/Pulls mode, route-local
list/detail/files selection, canonical reconciliation, nested request
generations, domain-local Back intents, and the shared GitHub Task Start dialog.
Issue and Pull Request detail emit the same source-neutral intent with canonical
payloads; the GitHub root owns dialog reset/deactivation, and the dialog owns
Task creation and its pending/error/focus lifecycle. Dialog-local GitHub Issue
and Pull Request source children own their respective ref preparation, prompt
construction, request invalidation, DOM, and CSS.

GitHub performs no polling and creates no filesystem watcher. Activation,
meaningful re-entry, Retry, and explicit actions request current canonical
state. Hidden DOM may remain visible when reactivated, but it is never treated
as proof that remote data is current.

### Browser view

Task detail snapshots and state updates carry `browserPrepared` from the
Task's Playwright CLI configuration file. The first setup publishes the
change to viewers of the Task. The popover takes this value when it opens so
the link and its Action Hint have a stable place for that opening.

`/tasks/{taskId}/browser` opens the viewer inside Task Detail. The viewer
replaces the shared header and has no side pane. The workspace keeps the
person's saved navigator width and collapse choice. The viewer shows the
current frame's origin as selectable text. Only the Copy button in the
address bar has an Action Hint. It copies that origin. Scroll mode moves
the text horizontally when the origin overflows.
Frames from the same site preserve the selection and scroll position.

The stream shows what the Task's CLI session has selected, and stays open
until the viewer closes. Each look at the browser sends one of three messages:

- `frame` carries the selected tab's image and origin.
- `waiting` carries the message of a native dialog, such as `confirm()`. Chrome
  captures no image until the dialog closes, so the viewer keeps the last frame
  and shows the message over its lower edge. A password form closes, and its
  request stays pending.
- `empty` means the Task has no session or no tab, or has selected an
  `about:blank` tab.

A look that gets no answer sends nothing, and the viewer keeps what it shows.
Chrome does not announce a dialog to a stream that opens after it, so that
stream stays connecting until the dialog closes.

A link with `?request={id}` pins the stream to the original tab and document
for that input. Only a pinned stream ends by itself, with `ended`, when it
cannot read them. Closing the viewer leaves the browser running.

Opening or folding the [conversation](#floating-conversation) leaves the
stream connected. An incoming request adds a password button in the header
and leaves focus where it is. Only a link whose `request` matches the pending
request opens the form automatically. The button opens the same
`caffold-browser-password-dialog`, which uses the shared form dialog and
owns the field, masking, validation and keyboard controls. **Later** clears
the password and keeps the form closed across stream reconnections.

On submission the page reads the value once from the dialog, which clears
the field. The event carries no password. The page sends a same-origin POST
to the host and reconciles its response with stream updates in either order.
For the same request, a known outcome can gain a delivery receipt but cannot
return to pending.

When a request opened in this viewer is applied and the agent accepts the
result, the page asks the shell to replace the request link with the same
Task's browser route. The ordinary stream follows the agent through sign-in
and Back skips the completed form. A failed or unconfirmed delivery stays
visible. Reopening a completed link shows its result.

### Terminal

`caffold-terminal-page` is a direct shared Detail child under
`tasks/(detail)/terminal`, mounted once in its slot and shown for the Task or
Section the Detail layout activates it for. It owns the terminal screen's
control model and WebSocket (private `page/model.ts`, `page/connection.ts`, and
`page/keys.ts`), the empty and "open on another screen" states, the bar with
the special-key toggle, Kill terminal, and the header toggle, the special key
row (`components/special-keys.ts`), the clipboard reads and writes behind the
row's Copy and Paste, whose outcome it hands back to the row to show, and the
choice to give the Detail header's height to the terminal, which each browser
keeps in `localStorage`.
[Terminals](terminal.md#browser) owns the control model and the backend
contract. The bar is as tall as the review file viewer's header, or one of its
two rows on a phone. Detail passes
the terminal page its header's end padding and control gap, so the bar ends
where the header does and, on a Task, its last two buttons stand under the
terminal and Task details buttons.

Without the header the bar stands as a column on the terminal's right, down to
the special key row, and adds Leave terminal, which asks Detail to leave as an
ended terminal does. The terminal page announces a changed choice with a
bubbling `caffold:terminal-page-header`. Detail applies that choice only while
the terminal is the presented surface, announces each change with
`caffold:detail-header-change`, and Tasks publishes it in its presentation
snapshot for Task Workspace.

`caffold-terminal-view` in `frontend/components/terminal-view.ts` is the
reusable leaf that loads xterm.js, adopts xterm.js's stylesheet into its own
shadow root, opens and closes its terminal, sizes it to
its box, applies the Code typeface, Code size, and theme colors, scrolls the
history under a dragged finger and selects text under a held one as
[Terminals](terminal.md#browser) describes (private `terminal-view/touch-gesture.ts`
and `terminal-view/word-range.ts`), and reports typed input, size changes, and
whether text is selected. It pastes text and gives or clears its selection on
request. It owns no connection or terminal state.

An on-screen keyboard is the one layout value the terminal screen sets from
JavaScript. Browsers keep the page laid out at full height when a phone's or
tablet's keyboard opens and shrink only the visual viewport, so CSS cannot see
how much the keyboard covers. While active, the screen measures that height
from `window.visualViewport` (`terminal/page/keyboard-inset.ts`) and leaves it
as bottom padding, which puts the prompt and the special key row above the
keyboard. The measurement counts nothing while the page is pinch-zoomed. Other
screens keep the browser's default of panning to the focused input.

The header's `caffold-task-detail-terminal` button emits
`caffold:task-detail-terminal-intent`. Detail's private
`layout/terminal-navigation.ts` remembers each subject's return route and
decides whether the next activation takes or resumes its shell. On a Task the
button becomes available when the canonical Task supplies a writable working
directory.

The terminal declares no Scroll surface; its history scrolls inside xterm.js
with Shift+PageUp and Shift+PageDown. Its Action Hint scope offers the
terminal's input as a focus-only target anchored to the terminal, and the bar
and state buttons as buttons.

### Activation contract

Connection and activation are separate concepts for shared Detail domain children.

- `prepareRoute(route)` selects DOM and chrome without APIs.
- `activate(route, snapshot)` binds canonical Task or Section repository context and
  performs a fresh reconciliation.
- `deactivate()` invalidates requests and releases watches/timers while keeping
  safe DOM-local state.
- disconnection/destroy performs deactivation plus instance cleanup.

Detail's private `layout/repository-surfaces.ts` mounts Git and GitHub in
separate slots on first use. A screen can reuse its read while it stays active
at the same address. Leaving the screen keeps its DOM until Detail disconnects,
and returning starts a fresh read. Changing the subject, repository directory,
or repository availability resets both mounted screens.

Every async writer checks an owner generation, route identity, context identity,
or nested request token. A late response cannot reactivate an inactive child,
write into a new Task, or restore a stale route.

## Data flow

Parent-to-child data crosses as snapshots or public methods. Child actions
cross upward as intents.

```text
Task snapshot or local Section projection
                  |
                  v
          Detail Layout --context snapshot--> active child
                  ^                              |
                  `-------- route intent --------'
```

No global store coordinates this hierarchy. Canonical Task, Git, GitHub, and
filesystem projections remain independent because their external sources and
revision lifetimes are independent.

## Route ownership

`frontend/navigation-routes.ts` defines each route's workspace and its place
in the route hierarchy. The App Shell forwards the route and selected tab to
Task Workspace. Tasks selects its subject, the common Detail layout selects
the subject or shared child, and Git and GitHub select their domain-local
modes and leaves. Each screen requests a route and leaves the history
decision to the App Shell's navigation owner.

Task-scoped Git/GitHub routes always carry `taskId` and never route `cwd`.
Section routes carry a Managed Section ID in the root query and resolve
repository context from the navigator projection. See
[Navigation Routing](navigation.md) for exact route and Back contracts.

## New Task and directories

Global New owns its editable cwd, and Section New owns a fixed cwd. Both mount
the same Tasks-owned Task Create behavior, which draws the directory above the
Composer and owns the Composer and its creation-rejection presentation. On
submit, Task Create passes an exact submission snapshot to the persistent Tasks
page without removing the Composer's local in-flight state. Until creation
answers, that Composer draws the held submission in its locked prompt field and
attachment strip while its draft stays empty, and it does not read the locked
field back into the draft. The page owns the
creation request across Task and Section route changes, so replacing a Section
Task Create cannot abandon the first prompt. When the empty Task answer arrives,
the page gives its snapshot to Detail before navigation; Detail then sends it
through the ordinary prompt API. A definitive creation rejection resolves the
source Composer's existing submission and restores its draft when that surface
is still present. Only Global New represents its selected directory in
`/tasks/new?cwd=...`.

Where the surface lets the cwd change, Task Create mounts the directory field;
otherwise it draws the fixed path in the same place with the same insets. The
field owns its folder list, typed path, and the listing requests behind them.
One transition function in
`frontend/pages/(task-workspace)/tasks/components/directory-field/control.ts`
decides its closed, browsing, and editing states, so a listing answer counts
only for the request in flight. A chosen folder leaves the field as a
`choose-cwd` Task Create intent, and Global New updates its cwd and route. The
field reads paths through the server's `root` and `homePath` from health, which
the app shell hands down the Tasks surfaces. It publishes its toggle, edit
button, and folder rows as Action Hints and its list as a scroll surface
through Task Create's scopes. Escape in its path input belongs to the field:
neither the workspace nor the Task fork dialog gives that input an editing
escape target, and the field steps back to its list. An owner whose surface
exists to choose the directory, such as the Task fork dialog, keeps the list
open: the field then browses as soon as it has a context, draws no disclosure,
keeps its list at a fixed height from before its first folders arrive, and
closes only when deactivated or locked. Leaving it
or Escape while typing ends only the typing, and Escape while browsing is left
to the surrounding dialog.

The directory field and path helpers live at the common Tasks component
boundary. Section folder recovery reuses that field in the existing Section
content column when the backend confirms a missing directory. Its inline
browser stays open when focus leaves, preventing a pointer press on the
Reconnect action from moving the action before click; Global New retains its
ordinary dismiss-on-leave behavior. Escape and the disclosure still close the
list. Recovery's own control model accepts checks and explicit mutations by
request generation, rejecting old completions after a context change.
An active Section owns the read-only location check while its directory is
available. The recovery component is activated only while its form is shown;
it owns that form's checks and explicit reconnection request. Section changes,
deactivation, and disconnection invalidate the parent's pending observation,
so a hidden recovery component has no active request lifetime.
An unavailable inspection offers recheck without claiming a missing folder.
After reconnection, the Tasks list supplies the canonical Section metadata;
neither a selected candidate nor a local success hint becomes a durable path.
Archived repair failures have no Section presentation or browser state. Restore
reports failure at its own action boundary when the user requests it.

The Section-owned Existing conversations card is adjacent to, but independent
of, Task Create. Its external conversation preview and native fork requests do not
reuse the Composer submission lifecycle. A fork creates an already inherited
zero-prompt child, so the handoff carries no pending submission. Its closed,
editing, previewing, ready and forking nodes have one transition authority;
provider state and request generations are separate. Provider or ID edits
invalidate preview completions, and deactivation invalidates both request
owners. A known child is retained across handoff failure instead of creating
another one on retry.

Reusable RootedFs capabilities remain shared:

- `caffold-file-navigator` and the `caffold-file-list` it shares with Bot Files;
- `caffold-review-file-viewer`;
- source, text, diff, supported image, PDF, Word, PowerPoint, Excel, Hangul,
  audio, and video presentation;
- shared watch subscription primitives;
- the New Task directory field;
- Integrated Review Files navigation;
- Git Compare/Log and GitHub PR Files leaves.

With a tree root and a directory reader, `caffold-file-list` reads children
as folders open and caches each listing. Without them, a folder requests
navigation. The navigator supplies a tree for a Git repository. Bot Files
always supplies one rooted at the workspace's `files/`, with an empty relative
path and a reader that returns entries in the same relative space.
`caffold-file-tree` owns which rows are expanded. Following a file link
reveals its ancestors in the tree.

`caffold-review-file-viewer` hosts the reusable source, diff, text, image,
PDF, Word, PowerPoint, Excel, Hangul, audio, and video leaves used by review
surfaces.
Navigation, presentation, and filesystem-watch primitives stay shared while
each active surface owns its selection and request lifetime.

A diff, source, a Visual comparison, and a notice that names its file end with
the files its owner hands over with `setAdjacentFiles`: a Previous and a Next
card, each naming the file and its folder, whose line stays empty for a file at
the repository root so every card stands the same height. Code, diff, and
Visual leaves place them in their `end` slot, outside the scroll area, so lines
scrolling sideways and a touch screen's bounce leave them still. Visual puts
them under the pictures. A code or diff leaf lays them over its bottom and takes
a hidden, inert copy of them in its `end-room` slot, the last row of its scroll
content, which holds their room after the last line and drives a view timeline;
the cards rise with that room into view through a scroll-driven animation, so
they end a short file at the viewer's bottom and a long one right after its last
line. Without
scroll-driven animations the leaf drops the copy and puts the cards in a row
under the code. The cards keep 0.75rem of space below them, or 1.25rem on a
phone held upright, which clears the screen's rounded corners. An owner that
floats controls over the viewer's bottom gives their height as
`--file-viewer-scroll-end-clearance`. The cards' band keeps that room under the
cards, in the copy as well, so the cards rise above those controls and the band
reaches the viewer's bottom beneath them. Where no cards end the file, the leaf
holds the room with its slots' fallback content: a code or diff leaf after the
last line, through which the column behind the line numbers runs to the
viewer's bottom, or in the row under the code without scroll-driven animations,
and Visual under the pictures. Image at a percent, PDF, Word, PowerPoint, and
Hangul leave that room after what they scroll without changing the size a page
or picture fits, Markdown Preview takes it as its scroll-end clearance,
Excel leaves it at the end of its sheet tabs, and the audio and video players
sit in the middle of the room above it. Choosing
one sends `caffold:file-viewer-open-adjacent` with its path. Integrated Review
hands over the changed files around one opened from Changes, in the order the
list shows them, a file in both Working Tree groups counted where it first
shows, and opens the chosen file as a choice in the list. Git Compare, Git Log
commits, and GitHub Pull Files do the same with their trees and send the open
event their tree sends. Each list answers its order with
`changedPathsInOrder()`, which `caffold-file-tree` gives as
`filePathsInOrder()`: its rows' order with every directory open.

Source and a diff offer Wrap in the file viewer's header. The file viewer owns
the choice and hands it to `caffold-code-viewer` and `caffold-diff-viewer` as
`wrap`; wrapped, their lines fit the viewer's width and go on from the start of
the code column, with each line's numbers beside its first row. The header
places Wrap or Zoom after any choice of representation and ends with File
details when available. Each browser keeps the Wrap choice in
`localStorage` as `caffold:file-viewer-wrap`. A file viewer reads it whenever
it connects; the one whose Wrap is pressed stores the new choice and sends
`caffold:file-viewer-wrap-change` on `window`, and every connected file viewer
follows it, those Git and GitHub keep hidden included.

Source offers Minimap after Wrap. Its choice is kept and followed the same way,
as `caffold:file-viewer-minimap` and `caffold:file-viewer-minimap-change`, and
reaches `caffold-code-viewer` as `minimap`. The code viewer lays
`caffold-code-minimap` over its scroll area and hands it the rows as the browser
laid them out, with the places lines were removed between them, again whenever
wrapping, the width, or the font changes the rows' height. From the same
measurement it sends `caffold:code-fit`, and the file viewer disables Minimap
while every row is in view. A diff has no minimap. Where Source is a choice
beside it, its header keeps the button, disabled, so the choices stay in place.

The previews of a picture, a PDF, a Word document, a PowerPoint deck, and a
Hangul document offer Zoom in the same place in the header; a workbook, an
audio file, and a video have none. The file viewer owns the choice as a
`ViewerZoom` from `components/viewer-zoom.ts`: a fit, `width` or `page`,
which follows the room the viewer has and never enlarges a page past its own
size, or a percent, one scale for every page. A picture or document shown
after another file, or after another view of it such as Visual, starts again
fitted to the width; reading the same file again keeps the choice. Zoom opens
`caffold-zoom-control` as a session-bound keyboard popover, as the file's
details are, and the control sends `caffold:zoom-control-intent` with the
choice and whether its slider is held. The control steps − and +, and a change
of its slider while nothing holds it, which is a notch from the keyboard or a
screen reader, through the percents from 10 to 400; a held slider sets any
percent, its middle 100%. Until a new percent is reported, a second step moves
from the one just chosen.

The file viewer hands the choice to the document viewers as `zoom`, and the
slider's hold as `zoomDragging`. Each viewer sizes its pages and says the
percent the page at its top is drawn at with `caffold:viewer-zoom-shown`;
the file viewer measures a picture itself. A fit is reckoned for each page by
its own size, so a document whose pages differ in size fits each of them; a
percent gives every page the same share of its own size. The picture's stage
and the PDF and Hangul viewers are size containers, so CSS fits a picture or a
page box within the room they give it; a percent arrives as a scale to
multiply the page's own size by. The PDF and Hangul viewers draw a page at its
box's size when a zoom settles, not while the slider is held, when the
picture already drawn stretches to the box; a canvas is kept within
16,777,216 pixels, more than which Safari on an iPhone does not draw, by
drawing a page zoomed far in at fewer device pixels. A page or picture
narrower than its viewer sits in the middle, and a wider one starts at the
left edge. A change of zoom keeps the place read: the page at the top and how
far into it, with the middle of what shows across, or for a picture the middle
of what shows both ways.

A code or diff leaf whose scroll area is 520px wide or less, by a container
query on that area, lets its line numbers and the column drawn behind them
scroll with the code: they are `position: relative` there instead of sticky.
The diff leaf then draws one number column, as wide as the wider of its old and
new number columns, and hides, by row kind, the new number of a removed row and
the old number of every other row. The code leaf's numbers carry its change
marks, so each marked row there also draws an `::after` strip in the number
column, sticky at the left edge and stacked under the number, which covers it
until both have scrolled past the edge: a 3px bar for an added line, and a 2px
rule across a boundary where lines were removed. Relative positioning keeps the
number the anchor of the removal rule it draws itself.

Source and diff text arrive colored. `/api/file` and the Git diff routes color
it on the server with syntect and bat's syntax set (two-face), choosing a
syntax by file name and then by first line, and send `syntaxSpans`: for each
line, `[start, length, color]` spans in UTF-16 units, the color one of six
(comment, keyword, literal, string, title, type). A diff's spans come from the
same diff made with both files whole as its context, so a removed line is
colored within the old file and an added or context line within the new one.
Text stays uncolored when no syntax matches, when a line is longer than 5,000
characters, when that whole-file diff exceeds 1 MiB, and in GitHub Pull Request
diffs. `/api/file` and the working tree's `/api/git/diff` name the syntax in
`language`, "Plain Text" when no syntax matches the text. File details uses
the image type for pictures, including SVG, and the language for text. Where
neither is available it uses the file extension if known. The file viewer's
`syntax-spans.ts` turns a line and its spans into markup for both viewers, and
each viewer's stylesheet gives the six classes their `--syntax-*` colors.

## Notes

Notes lives inside Task Workspace. `notes/layout.ts` defines
`caffold-notes-workspace`, the owner of the primary and optional secondary
route ids, independent document reads, and one retained navigator. Each
folder level and each document has its own generation and abort controller;
a superseded answer cannot replace another pane. A failed refresh retains its
last document or listing, while a missing Note clears only that document. A
level with nothing to show stays pending until its read has lasted 180 ms and
only then becomes a loading row.
Leaving Notes or disconnecting cancels all reads and deactivates both Info
popovers. Reentry and foreground recovery reread the top, previously read
levels, and both committed documents.

`notes/layout/selection.ts` owns the private transient selection graph: single,
choose companion, paired, replace primary, and replace secondary. It accepts
committed route changes, permits companion selection only from a readable
primary, and cancels to the previous committed presentation. The route schema
owns reloadable ids as described in [Notes routes](navigation.md#notes-routes).

`notes/components/document.ts` defines `caffold-note-document`. Each retained
instance owns its header, Markdown Preview, Info, focus, and public keyboard,
Action Hint, and Scroll providers. It places the line naming the directories
that hold the Note inside its Markdown Preview, which draws what its owner
places there above the Markdown in the Markdown's column, so the line scrolls
with the Note under the header. The primary instance moves between its
ordinary detail location and the slot above the workspace tabs. The navigator
moves into the companion pane for selection. Both moves cross
owners: the primary leaves the Notes workspace's shadow root for the slot Task
Workspace draws, and the navigator Task Workspace draws enters that shadow
root, whose stylesheet sizes it there. `notes/move-into-pane.ts` inserts either
view in its new pane and returns its scroll position once its scroller is
shown, since the pane may still be hidden as the view arrives. Replacing a
document resets only its preview; refreshing the same document preserves its
reading position.

`notes/components/navigator.ts` defines `caffold-notes-navigator`. It renders
a header titled Notes, or the selection's title while a Note is being chosen,
and the shared File Tree from workspace snapshots. Directory disclosure and
tree scroll remain with that instance.
It emits open-Note, load-directory, Retry, cancel, and close intents. The
other pane's committed Note is disabled in a selector. `notes/tree.ts` maps
independently read folder levels to directories-first File Tree nodes. The
navigator opens the selected Note's containing directories once their rows
exist. On a link open, it also brings the Note's row into the visible part of
the list once its rows and layout are ready, leaving space for the floating
navigation controls at the bottom.

The workspace publishes semantic `data-notes-view` and `data-notes-picker`
state. CSS uses available workspace width: at least 641px gives each document
320px plus the divider; below that it shows the primary and retains the route
and selector state for widening. This Notes-specific container breakpoint
leaves ordinary workspace layouts unchanged. The pair hides the shared
resizer and collapse toggle without writing their saved preferences. The
workspace tabs occur once, and each visible document or selector publishes its
own clipped input and scroll scope. Hidden panes supply no active targets.

`notes/components/info.ts` defines `caffold-notes-info`, the Info button at the
end of the Note header. Its popover, laid out as Task details is, names the
Note and the directories that hold it, lists when the open Note changed and was
created and the Tasks that wrote it with their names in one column, and below a
divider offers Copy path, Copy Markdown, and Download. The button provides its
own Action Hint, and the popover is a session-bound keyboard context that Task
Workspace includes while Notes is shown, so opening it through Action Hints
continues them over the popover's Task links and actions. The popover closes
when another Note takes the header, when no Note is shown, or when Notes is
left, and stays open while the same Note is read again.

The three actions are separate components in
`notes/components/info/components/`, and the popover hands each the Note it
shows. Each draws an action row as Task details draws its actions, its icon,
its label, and under the label what it does, redraws when the icons arrive, and
provides its own Action Hint.
`copy-path.ts` defines `caffold-notes-info-copy-path`, which copies the names
in the Note's `location` and the Note's own name, joined by ` / `, followed by
`(note id: <id>)` with the id the Notes tools read the Note by.
`copy-markdown.ts` defines `caffold-notes-info-copy-markdown`, which copies the
Note's Markdown content and is disabled for an empty Note. Each copy action
writes to the clipboard, reports Copied or a failure for a moment with a Check
or TriangleAlert icon in place of Copy, and drops a copy still in flight when
what it copies changes. `download.ts` defines `caffold-notes-info-download`, a
link to `/api/notes/<id>/download` that carries `download` without a file
name. That route reads the Note from the store and answers its Markdown as a
`text/markdown` attachment named after the Note with each `/` replaced by `_`
and `.md` added, so the server alone names the file. For an empty Note the
link has no address and is marked as a disabled link.

A link to a Note opens in place in a [conversation](#conversation) or
the shared Markdown preview. Following a Note link in either pane of a
pair opens the linked Note alone.

## Settings

Agent Tools groups Approval Model and Browser Use. Browser Use reads the host
report on entry and checks an installed, unchecked browser. Refresh reruns
the launch check. The page retains unsaved rules while reading profiles and
waits for an outstanding save or deletion before applying its next read.
If that read fails, the page shows the error and keeps the last change
acknowledged by the host.

Settings lives inside Task Workspace. Appearance owns theme and Interface,
Conversation, and Code scales. Keyboard owns the persisted Keyboard navigation
On/Off control; Off closes any active keyboard-navigation mode and leaves its
keys unhandled. Settings Codex renders the shared status, runtime-restart, and
update request snapshots, repair guidance, diagnostics, and intents for
Refresh, restart, or update. The workspace Codex status lifecycle remains
active across Tasks, Bots, Notes, and Settings route changes and owns the generations
of those requests. The Codex page itself reads the update report, only while it
is shown: on entry or foreground return, on Refresh, and after a restart or
update finishes. Its request generation rejects reports invalidated by hiding
or a newer read.

Claude, Codex, Grok, and About request a read on entry, re-entry, and foreground
return. They do not poll while left open. Language Servers reads its languages
on entry and the running servers again every three seconds while it is shown,
each in one explicit graph in `settings/language-servers/lifecycle.ts`. Manual Refresh and runtime-action
completion keep their existing reads. Failure uses the existing error
presentation; another entry, foreground return, or manual Refresh can retry.

Task Workspace deactivates Settings when leaving for Tasks or Notes and
forwards foreground suspension and recovery. Settings activates only the
selected visible page and deactivates the rest. Deactivation invalidates
page-owned responses. Repeated activation has no effect. Rendering preserves
the retained page and its rows, focus, selection, and scroll.

Claude and Grok use their existing diagnostic requests. Codex emits its status
refresh intent to the workspace owner, whose shared request merges concurrent
reads. About emits a read intent to the App Shell for health and ordinary
update status, joining existing requests when present. These reads preserve
the server release cache and the separate PWA update lifecycle; they never
force a release check or reload the window.

Each Settings page explicitly provides its current visible native buttons and
exact page scrollport. The Settings workspace merges responsive Back with only
the presented page, and the Task Workspace merges that result with the visible
Settings navigator. Desktop may therefore expose independent navigator and page
Scroll surfaces, while foldable and phone layouts contribute only the pane with
a layout box. Appearance registers non-current Theme choices and its three
ranges; Fonts registers both font choices, the Reset of a changed one, each
preset's Download, Cancel, or Delete, Upload fonts, and each uploaded font's
Add file and Delete; Files registers the non-current order and direction
choices and composes the preview tree's actions and scroll surface;
Voice Input registers its Keywords field and Save keywords, and Approval Model
its Extra rules field and Save extra rules; both, and Voice Chat, compose the
provider list's choices and buttons, and the keyboard contexts of its open menu
and key dialogs;
Name & Icon registers its enabled Name field and Save and its non-current
icons; Language Servers registers its language switches, its running servers'
path fields, and Turn off buttons; Claude registers its enabled Config directory field, Save, and Use
default; Web Previews registers its Custom HTTPS port field, Save, and Delete
and composes its lists' actions; and
Keyboard registers its switch only while keyboard navigation is enabled.
These controls keep their native editing, choice, and persistence behavior
after the Action Hint coordinator hands off focus or click ownership.

`caffold-settings-detail-list` renders the label and value rows that Codex,
Claude, Grok, and About report. It owns row identity, the
placeholder or loading phrase a row shows before its value is known, a linked
value and its Action Hint, and the width at which a label and its value stack.
Each page publishes a row snapshot and owns its wording.

`caffold-settings-action-card` renders a heading and description beside the one
action they explain, above such a list when it is given rows: Updates on About,
Codex, and Claude, and Runtime on every agent page that can restart its runtime.
It owns the box, where the action stands, and the width at which the action
moves under the description. Web Previews has a form instead of that action and
puts it under the description. The page or component that uses the card writes
the description, publishes the rows, and keeps the button or form with its
state, Action Hints, and request.

Every text action on a Settings page is the shared filled button with an icon
before its label, and every icon-only one the shared icon button; a page places
its actions and never redraws them. A provider's button, below, drops its label
where its row is narrow. Settings text is 0.8125rem, a step above the
12px Interface text, and follows the Interface size; the buttons keep the shared
button's text size.

`caffold-settings-provider-list` renders the providers that Voice Input, Voice
Chat, and Approval Model offer, one row each: the radio that chooses it, where
there is a choice, its name over its model and status, and one button. It draws
every row because radios group only inside one shadow root. A list 34rem wide or
less keeps each button's icon alone, with its name and tooltip.

For a provider with an API key the list owns what a row says about the key, the
menu of a saved one, and which of its two private dialogs is open: one asks for
a key, the other whether to remove it. It draws a dialog only while that is
open, so a typed key goes when it closes or the page is left. Any other button,
such as Whisper's, is the page's to answer.

Each page owns its settings and requests. It publishes the rows and the chosen
provider, with what to say about a key before one is typed or removed, and sends
what the save and remove events ask for. The save event carries no key; the page
takes it from the list's `typedKey`. It then closes the key dialog, or publishes
the reason for the dialog to show.

`caffold-settings-refresh-button` renders the **Refresh** action that Codex,
Claude, and Grok place beside their page description. It owns the action's icon
and its Action Hint. Each page tells it
when that page's report is being read, during which it is disabled and its icon
turns, and decides what a Refresh request does.

`caffold-settings-alert` renders why a Settings read, change, or request such
as a runtime restart, an update, a download, or an upload failed. It owns the
alert's look and its alert role. Each page writes the message as its content,
places it, and hides it while there is nothing to say; where a request reports
its result, a success shows in the same place as plain text. A section's own
reason why a value is missing, such as a sign-in an agent reports, stays a line
of text under that value.

`caffold-settings-note` renders a notice that explains a state without
reporting a failure, such as a font this host lacks or Remote Access being
read-only from another device. It owns the notice's look and its note role; the
page writes its content, lays out anything beside the text, places it, and hides
it.

Settings Goose owns refresh and visibility requests and supplies the confirmed
inventory to its model tree. The tree owns the search, disclosure state and
the shared segmented control for **All** and **Shown**. It combines the
control's Action Hints with its search field, group buttons and editable
model rows. Filtering leaves the full tree's disclosure state intact.

Settings Claude owns a route-scoped diagnostic request for the installed
binary, account, usage windows, and runner. Each block can fail independently
without turning the report into a readiness gate, and a **Refresh** action
re-reads the report. Its confirmed Restart intent is forwarded to the
workspace's single Claude restart dialog; that mutation ends every runner-held
session, starts a replacement runner, and refreshes the diagnostic report. Its
confirmed Update is the page's own request: Settings stays mounted while other
screens show, so the page keeps the update's progress and outcome and then
reads both reports again. The server, not the page, refuses a restart or update
asked for while either runs. The page does not read credentials or call
provider APIs itself.

Its **Config directory** field has a route-scoped request lifecycle of its own
over the server's saved directory and Claude's default. Server responses are
the only writers of those values. The field keeps what was typed until the
server saves it; Save is offered only for text other than the saved directory,
and empty is a request for the default. **Use default** is shown only while a
directory is saved and makes the same request, letting go of anything typed.
Save and Use default stay together and move below the field as one group where
the field would be narrower than 16rem. Checking the sign-in can take seconds,
so the field and its buttons lock until the server answers and only one save is
in flight at a time. A server rejection keeps the saved directory and shows its
message. Any other failure leaves whether the directory was saved unknown, so
the field stays locked and Retry reads it again. A saved directory changes the
account the diagnostic report describes, so the page reads that report again.
The lifecycle has the nodes and edges of Name & Icon's below; `loading` owns
one settings GET and `saving` owns one PATCH.

Settings Grok owns a route-scoped diagnostic request for the installed
executable, the leader on Caffold's socket, Caffold's connection, the
account as the leader confirms it, and plan usage as that leader reports it.
Each block can fail independently without turning the report into a readiness
gate, a **Refresh** action re-reads the report, and a report that lands
after the page was left is discarded. The page has no restart control: the
leader is Grok's process. The page does not read credentials or call provider
APIs itself.

Settings → Web Previews reads `GET /api/previews` on entry and foreground
return. The response pairs the local listener and observed Tailscale mapping
with the registered previews. The same observation supplies the item links.
The page reads the saved `previewProxyPort` from `GET /api/server/settings`
alongside and shows both once they arrive. The port card owns the typed value,
its confirmation and the `PATCH` that saves it, where `null` clears the port.
A saved change reads both again, since it can change the item links.
A missing listener leaves the list manageable. Groups use the public Bot or
Task ID and display name, ordered by newest registration. The page totals
their items. On `DELETE /api/previews/{previewId}` the server resolves the
owner from the registration and uses the same removal and detail publication
as conversation details. The page drops the confirmed item and any emptied
group, even if file cleanup leaves a warning. Leaving discards the snapshot
and pending results.

Remote Access owns a route-scoped Tailscale request lifecycle. Server responses
are the only writers of canonical status, `canManage`, diagnostics, and the
Tailnet URL. The page shows a failure's detail as the server wrote it. The
browser retains the last canonical status while tracking its request phase,
retry intent, and transport error separately. During a Serve mutation it starts the constrained PUT and polls
status concurrently so only a server-published configuring or disabling state
appears as domain progress. The optional `preview` status describes the separate
preview mapping. The list uses the URL returned by the server, including its
selected HTTPS port. A missing mapping leaves the main URL and QR code
usable. A remaining mapping after a partial disable keeps Disable available.

The lifecycle nodes and complete allowed edges are:

- `inactive -> refreshing`;
- `idle -> refreshing | mutating | inactive`;
- `refreshing -> idle | polling | inactive`;
- `mutating -> idle | polling | inactive`; and
- `polling -> refreshing | inactive`.

`refreshing` owns one status GET, `mutating` owns one Serve PUT plus periodic
status polling, and `polling` owns the timer for canonical reconciliation.
Entering `inactive` invalidates the request generation and clears its timer.
Transport failure preserves the last canonical status and publishes a separate
retryable request error instead of inventing a Tailscale state or management
capability. That retained snapshot remains visible but cannot authorize a Serve
control until a later server response makes it current again. The page retains
one DOM and renders the ready URL into text and link actions. Its QR image uses
the same canonical URL as input to the server's constrained SVG resource; the
browser owns when and where that derived image is presented.

Settings Voice Input owns a route-scoped request lifecycle over the server's
voice settings: the selected provider, the model each provider uses, whether
each API key is configured, the keyword list, and the Whisper model's download
state. Server responses are the only writers of those settings, and the page
never receives a saved key. The provider radios show only the server's
selection: a change locks the controls while its request is in flight, and the
new choice appears once the server accepts it. The key dialog closes only after
the server accepts the change. The Keywords field sends its lines as typed
and then shows the list the server kept; while a person is typing in it, a
later settings response does not overwrite the draft. A server rejection keeps
the settings current and shows its message. The lifecycle publishes a refused
keyword list's message for the Keywords part, a failed key change's for the key
dialog, and every other message for the page. A transport or server failure
keeps the last settings visible but locks the controls until a later read
succeeds, except that an open key dialog can send its change again.

The lifecycle nodes and complete allowed edges are:

- `inactive -> loading`;
- `loading -> idle | polling | inactive`;
- `idle -> loading | mutating | inactive`;
- `mutating -> idle | polling | inactive`; and
- `polling -> mutating | idle | inactive`.

`loading` owns one settings GET and `mutating` owns one change request.
`polling` follows a server-reported Whisper download with one settings GET per
second; the download itself runs on the server and continues after the page is
left. Entering `inactive` invalidates the request generation and clears the
timer. Task Composers stay mounted while Settings is shown, so the page
dispatches `caffold:voice-settings-changed` when the selected provider, the
installed model, or a configured key changes. Each Composer that supports voice
input and is not capturing or transcribing a recording then reads voice status
again.

Settings Fonts owns a route-scoped request lifecycle over the host's fonts:
each preset's download state and every uploaded font. Its nodes and edges are
Voice Input's, listed above, and `polling` follows a preset download the same
way. Uploading sends the chosen or dropped files one after another inside one
`mutating` change; a file the server refuses is listed with the server's reason
and the rest still go, while a transport failure stops the rest. Which font this
browser draws with is the browser's own setting, not part of this lifecycle.

Settings Name & Icon owns a route-scoped request lifecycle over the server's
name and icon and the icons it offers. Server responses are the only writers
of those values, and each response is applied to the document's head, even
one that lands after the page was left. The icon radios show only the server's
choice: picking one saves it, the controls lock until the server answers, and
only one change is in flight at a time, so two never reach the server out of
order. The name field keeps what was typed until the server saves it; Save is
offered only for a name that is neither empty nor the saved one. A server
rejection keeps the settings current and shows its message. Any other failure
leaves whether the change was saved unknown, so the controls stay locked and
Retry reads the settings again.

The lifecycle nodes and complete allowed edges are:

- `inactive -> loading`;
- `loading -> ready | unavailable | inactive`;
- `ready -> saving | inactive`;
- `saving -> ready | unavailable | inactive`; and
- `unavailable -> loading | inactive`.

`loading` owns one settings GET and `saving` owns one PATCH carrying only the
changed field. Entering `inactive` invalidates the request generation.

## Physical hierarchy

Relevant source ownership follows the routed hierarchy:

```text
frontend/
|-- action-hint-scope.ts
|-- action-hints.ts
|-- action-hints/
|   |-- control.ts
|   |-- declarations.ts
|   |-- model.ts
|   `-- components/dialog.ts
|-- element-declarations.ts
|-- scroll-scope.ts
|-- keyboard-navigation.ts
|-- keyboard-navigation/
|   |-- context.ts
|   |-- control.ts
|   |-- model.ts
|   |-- shortcuts.ts
|   `-- components/
|       |-- presentation.ts
|       |-- hud.ts
|       |-- selector.ts
|       |-- shortcut-dialog.ts
|       `-- shortcut-list.ts
|-- markdown-images.ts
|-- navigation-routes.ts
|-- pages/
|   |-- layout.ts
|   |-- components/
|   |   |-- build-mismatch-alert.ts
|   |   `-- update-dialog.ts
|   |-- foreground-recovery.ts
|   |-- foreground-recovery/...
|   |-- pwa-update-feedback.ts
|   |-- pwa-update-lifecycle.ts
|   |-- pwa-update-lifecycle/...
|   `-- (task-workspace)/
|       |-- layout.ts
|       |-- live-updates.ts
|       |-- live-updates/lifecycle.ts
|       |-- codex-status.ts
|       |-- codex-status/...
|       |-- task-store-status.ts
|       |-- task-store-status/...
|       |-- conversation-session.ts
|       |-- components/(conversation)/
|       |   |-- turn-options.ts
|       |   |-- turn-options/components/model-picker.ts
|       |   |-- turn-options/components/permission-picker.ts
|       |   |-- composer.ts
|       |   |-- composer/voice-input.ts
|       |   |-- composer/voice-recorder.ts
|       |   |-- composer/components/attachments.ts
|       |   |-- composer/components/context-usage.ts
|       |   |-- content-dialog.ts
|       |   |-- preview-dialog.ts
|       |   |-- conversation-pane.ts
|       |   |-- conversation-pane/task-metadata.ts
|       |   |-- conversation-pane/conversation.ts
|       |   |-- conversation-pane/conversation/projection.ts
|       |   |-- conversation-pane/history.ts
|       |   `-- conversation-pane/components/
|       |       |-- conversation.ts
|       |       |-- conversation/entries.ts
|       |       |-- conversation/timeline.ts
|       |       |-- conversation/timeline/turn-rows.ts
|       |       |-- conversation/timeline/event-rows.ts
|       |       |-- conversation/window.ts
|       |       |-- conversation/reading-position.ts
|       |       |-- conversation/components/
|       |       |   |-- thinking.ts
|       |       |   |-- markdown.ts
|       |       |   |-- command-dialog.ts
|       |       |   |-- tool-call-dialog.ts
|       |       |   |-- tool-call-dialog/components/tool-call-piece.ts
|       |       |   |-- agent-message-dialog.ts
|       |       |   |-- markdown-preview-dialog.ts
|       |       |   |-- mermaid-preview-dialog.ts
|       |       |   `-- code-block.ts
|       |       |-- follow-up-composer-dock.ts
|       |       |-- current-plan.ts
|       |       `-- current-plan/
|       |           |-- model.ts
|       |           `-- components/document-dialog.ts
|       |-- notes/
|       |   |-- layout.ts
|       |   |-- layout/selection.ts
|       |   |-- tree.ts
|       |   |-- components/document.ts
|       |   `-- components/navigator.ts
|       |-- settings/
|       |   |-- keyboard/page.ts
|       |   `-- ...
|       `-- tasks/
|           |-- layout.ts
|           |-- stream.ts
|           |-- stream/machine.ts
|           |-- new/page.ts
|           |-- recovery/page.ts
|           |-- components/
|           |   |-- navigator.ts
|           |   |-- active-task-list.ts
|           |   |-- active-task-list/
|           |   |   |-- list-read.ts
|           |   |   |-- reorder.ts
|           |   |   `-- components/
|           |   |       |-- section.ts
|           |   |       `-- section/components/row.ts
|           |   |-- task-create.ts
|           |   `-- directory-field.ts
|           `-- (detail)/
|               |-- layout.ts
|               |-- components/
|               |   |-- header.ts
|               |   |-- git-menu.ts
|               |   `-- terminal-button.ts
|               |-- terminal/
|               |   |-- page.ts
|               |   |-- page/...
|               |   `-- components/special-keys.ts
|               |-- (task)/
|               |   |-- layout.ts
|               |   |-- layout/turn-interrupt.ts
|               |   `-- components/
|               |       |-- summary.ts
|               |       |-- summary/components/info/components/task-fork-dialog.ts
|               |       |-- summary/components/info/components/force-archive-dialog.ts
|               |       |-- handoff-dialog.ts
|               |       |-- task-detail-notice.ts
|               |       `-- task-detail-notice/components/broken-delete-dialog.ts
|               |-- (section)/
|               |   |-- layout.ts
|               |   `-- components/
|               |       |-- conversation-shortcuts.ts
|               |       |-- conversation-shortcuts/components/fork-dialog.ts
|               |       |-- github-shortcuts.ts
|               |       `-- summary.ts
|               |-- (review)/
|               |   |-- layout.ts
|               |   |-- changes-reading.ts
|               |   `-- components/
|               |       |-- working-tree-changes.ts
|               |       |-- branch-changes.ts
|               |       `-- selected-file.ts
|               |-- (git)/
|               |   |-- layout.ts
|               |   |-- compare/page.ts
|               |   `-- (log)/...
|               `-- (github)/
|                   |-- layout.ts
|                   |-- components/task-start-dialog.ts
|                   |-- (issues)/...
|                   `-- (pulls)/...
`-- components/
    |-- file-tree.ts
    |-- file-list.ts
    |-- file-navigator.ts
    |-- file-viewer.ts
    |-- file-viewer/preview-files.ts
    |-- git-compare-browser.ts
    |-- git-compare-tree.ts
    |-- markdown-preview.ts
    |-- pagination.ts
    |-- pagination/components/button.ts
    |-- hwp-viewer.ts
    |-- pdf-viewer.ts
    |-- docx-viewer.ts
    |-- docx-viewer/components/document.ts
    |-- pptx-viewer.ts
    |-- pptx-viewer/components/document.ts
    |-- xlsx-viewer.ts
    |-- xlsx-viewer/workbook.ts
    |-- xlsx-viewer/window.ts
    |-- xlsx-viewer/components/sheet-tabs.ts
    |-- pane-resizer.ts
    |-- segmented-control.ts
    |-- split-view.ts
    |-- terminal-view.ts
    |-- terminal-view/touch-gesture.ts
    `-- terminal-view/word-range.ts
```

Parenthesized directories are pathless ownership nodes. A directory with its
own `page.ts`, such as Global New or Git Compare, remains a leaf surface.
Routed `page.ts` and `layout.ts` files register the page or layout owner they
represent; child Web Components use the nearest `components/` namespace. Names
describe the current owner and role. Tasks and Bots share Conversation and
Command under `components/(conversation)`. Shared review and repository
domains are siblings below `(detail)`. Reusable leaves stay outside `pages`.

Within the Task navigator, `caffold-task-navigator` owns the header's Task list
actions menu, which opens New Task or selects the exclusive Task or Section
reorder mode; while a mode is on, the menu's button finishes it.
`caffold-active-task-list` owns the active list. Its private
`active-task-list/reorder.ts` supplies Task and Section moves to
`list-reorder.ts`. The Bot navigator's `navigator/reorder.ts` supplies Bot
and workspace moves. Both lists preserve the first visible group's position
on mode changes and use the same edge scrolling while dragging. Each list
saves one move at a time. While the save is pending, the list reapplies
the move to incoming lists.
After the save answers, the list accepts the server's order and waits for a
fresh read to settle before accepting another move. A refused save first
restores the original order of the items still present.
The server decides which Sections are listed. When the last row of a Section
goes, the list keeps the header until a read leaves the Section out, because it
cannot tell whether archived Tasks remain there.
When the list holds neither a Task nor a Section, it draws a guide to New Task
in their place and raises the request to the navigator, which opens
New Task the way the menu does, finishing a reorder first. Its private read
graph (`active-task-list/list-read.ts`) is idle, reading, or superseded: a list
change that arrives while a read is in flight supersedes that read, whose
answer is dropped for another read
([Task channels](live-updates.md#task-channels)). Each
`caffold-active-task-section` owns its Section header and Task list; the pinned
Tasks and the Tasks awaiting recovery each form one more group that it draws
under a label. The section also owns whether its rows are folded: its header
button folds and unfolds them, and each browser keeps the folded group ids
(Section ids, and `pinned`) in `localStorage` as
`caffold:task-list-folded-groups`, which a section reads when its group first
arrives and rewrites from a fresh read on each change; an id whose group has
left the list stays, so the group returns as it was. When the selected Task
comes into a folded group, through a new selection, the first list read, or a
move, the section unfolds it; folding the selected Task's group keeps it
folded. A folded header draws the state of its hidden rows in the columns rows
keep for their marks: beside the header's New Task button, or at the end in
the Pinned header, which has none. New Task raises the Section selection and
carries `aria-current="page"` for the open Section, drawn pressed; reordering
takes the marks and New Task away, as it takes a row's marks. A section that
shows only its header, folded or with no rows of its own, sets
`data-header-only` on its host, and the list sets the next group close to it. Rows and folded headers in the Task and Bot navigators share the workspace's
`unseen-complete.ts` and `component-styles/unseen-complete.css`. Each private
`caffold-active-task-row` owns one Task row's selection and reorder
interaction. Section and row components raise semantic intents to their parent
instead of acquiring list API or persistence ownership.
Normal Action Hint scope exposes Task navigation, each foldable header as a
disclosure, and Section navigation through New Task; a folded group adds no
row targets. Active Task reorder scope replaces the navigation targets with
visible row handles and keeps the headers' disclosures; active Section reorder
scope uses visible Section handles. The navigator also exposes
its exact Finish button. Handle activation focuses the retained button. The
row or Section sends arrow-key moves to the active list, which disables the
handles while a move is pending. When the move finishes in the same mode,
the list returns focus through the Section and announces a successful move.
Reorder blocks Scroll scope,
and moving or finishing never starts another Hint session automatically.

## Styling and assets

Every component extends `CaffoldElement` (`frontend/caffold-element.ts`) and
renders into an open shadow root. Its stylesheet styles the host as `:host` and
the rest by local class, and reaches the component as a module: beside each
stylesheet the server build writes `name.css.js`, whose default export is the
stylesheet as a `CSSStyleSheet`, the shape a CSS module script has, which Safari
does not load. The component lists that sheet in its `static styles`, and Lit
adopts it into every instance's shadow root. The document's stylesheet does not
reach inside those roots, and their sheets do not reach out. A parent names a
child it draws only to place, size, or hide its host. A container that the
components inside a root query is named on an element in that root rather than
on `:host`: WebKit hides a host's container name from the shadow roots of the
components drawn inside it.

DOCX and PPTX viewers each mount a document component from their own
`components/document.js`, paired with `components/document.css.js`. The outer
viewer owns its accessible region and scroll surface. The document component
owns the file's rendering request, loading and error display, rendered DOM,
observers, and cleanup. It publishes its render state to the outer viewer;
the PPTX viewer passes its scroll container and delegates Action Hints to the
document's public scope.

The outer viewer and document component each render into their own shadow
root. The document component uses `CaffoldElement` for root registration and
connection lifecycle, and finalizes only its own stylesheet through Lit so
app control and box-sizing resets do not alter Office document layout.
Document notice colors use the theme-independent `--document-notice-*` tokens
in `styles.css`.

An event heard outside the root it starts in is `composed`, such as
`caffold:change-page`, the Scroll selector's choice, and the File Viewer's
close and refresh. A listener outside the root sees the host as the event's
target. An event that shared code sends to an element inside a root, such as the
dismissal of a session-bound keyboard context, does not leave that root, so its
owner listens on that element. Code that needs the whole page goes through
`frontend/shadow-roots.ts`: `CaffoldElement` adds its shadow root to a list
there when it connects and removes it when it disconnects, so the keyboard mode
can run its document queries, observers, and capturing listeners on every
listed root as well, and resolve the focused element inside the roots that hold
it. An owner asks whether an element sits inside it across those roots, as Task
Workspace does to find which surface holds a field being edited, and finds its
nearest matching ancestor across them, as the turn options do to find the pane
their menu stays inside. Both follow the slot an element is drawn in, so what a
component shows through a `<slot>`, as the content dialog does, sits inside that
component and its modal keyboard context. While a Scroll session runs, the
keyboard mode watches the owner of each surface together with the roots of the
components inside it, as they come and go, so a Task row removed inside a
Section's root still tells it that the Task list may have stopped scrolling. A
popover in a shadow root takes `returnPopoverFocus` from
`frontend/popover-focus.ts` as its `beforetoggle` listener: closing with focus
inside, it hands focus back to what had it as it opened, as the browser does for
a popover in the document.

A modal dialog that closes when the person presses outside it declares
`closedby="any"` and leaves that press to the browser. Safari has no
`closedby` yet, so there a press outside does nothing; every such dialog keeps
a visible control that closes it, such as Close, Cancel, or OK, and Caffold
adds no script to stand in for the browser. Component stylesheets that set
`user-select` also set `-webkit-user-select`, which Safari still reads.

A dialog that asks the person to decide, a confirmation or a few fields before
something starts, is drawn by `caffold-form-dialog`
(`frontend/components/form-dialog.ts`), which owns its frame: a window 30rem
wide, 34rem with fields, and on a phone the screen's width less 1rem; a title
that wraps rather than losing the end of its question; one inset on every
edge, 1.25rem and on a phone 1rem; and the buttons at its foot, at the end and
wrapping when narrow. Its owner fills three slots: `description` with what to
read first, such as the name of what the dialog acts on and what will happen,
which the dialog's `aria-describedby` names; the default slot with what to
fill in or choose; and `actions` with its shared buttons, Cancel first. A
button there with a `value` closes the dialog with it, as a dialog form's
submit button does, and the owner reads `returnValue` when `close` arrives; a
button that starts work leaves closing to its owner. A dialog of fields is
`divided`: lines part its header, as tall as the content dialog's, and its
buttons from a body that scrolls between them. With or without fields, a press
outside leaves the dialog open. `Escape` sends a cancelable `cancel` event
that a busy owner can refuse. `danger` draws the frame red for a dialog that
deletes or discards, and `busy` marks its owner at work. The frame publishes
the dialog's modal keyboard context with the owner's Action Hints and scroll
surfaces; what the body holds is clipped to it, and the body itself, named by
the title, is a Scroll surface when it overflows.

Focus starts on the dialog itself, which draws no focus ring, so a press that
opens it highlights no button, `Enter` and `Space` choose nothing, and `Tab`
enters the controls. A field the person types in right away, such as the
workspace name, carries `autofocus`, and the frame focuses it instead. The
frame sets this focus itself because Chromium would start on the first control
and WebKit does not look through slots.

The document's own stylesheet, `styles.css`, holds the theme tokens, the fonts,
and the rules for the page itself; it imports no component's stylesheet.

Workspace layers part by color and shadow, each lighter than what it lies on in
both themes: the body, its header, the navigation pane, then what floats. A
menu or dialog is lightest of all. Controls are translucent tints, so they suit
any layer. The lines between layers, `--layer-line` and `--raised-border`, stay
in the layout unpainted; forced colors and `prefers-contrast: more` show them.
Inputs, selectable cards, and the minimaps of the board and Source, which cards
and code pass under, keep a visible border. The follow-up Composer, the current
plan, the workspace tabs, and the floating conversation's card have 14px
corners; board cards, the minimaps, menus, and dialogs have 10px ones. The tabs
are the exception where they have fully rounded ends: along the bottom of an
iPhone or iPad, and in an iPhone Duo's strip.

Up to 640px every screen's header has the navigation pane's color, and the
status bar continues it. `index.html` declares `theme-color` for that width and
for wider ones, and `theme.ts` keeps both on the current theme. An iOS
home-screen app ignores `theme-color`: its status bar keeps the color at the
page's edge when the page loaded, which is the startup screen's, so the startup
screen has the same color there. A theme change while the app is open reaches
that status bar the next time the app opens.

`caffold-element/base.css` holds the shared component defaults: box
sizing, form control and code fonts, `.surface-message`, and
`.sr-only`. `styles.css` imports it, and the default `CaffoldElement` style
finalizer puts it before the component's `static styles`, so a component lists
only its own. The box sizing and font rules sit in its `base` layer, beneath the shared styles'
`component-styles` layer, so a shared style sets the font of a control it
draws. Theme tokens and inherited text properties reach a shadow root from the
document.

Display and hidden placement stay with their local stylesheet owners. Where
author display overrides the browser's hidden default, the owner declares the
hidden state with the same local selector and `[hidden]`, or `:host([hidden])`
for its host. An existing parent-owned hidden placement rule can cover a child
host. Browser-default display needs no extra declaration. Stateful children
stay mounted while hidden; the existing owner controls their lifetime.

A shared style is a stylesheet directly under a `component-styles/` directory
at the nearest common owner of the components that use it.
`frontend/component-styles/` holds `compact-icon-button.css`, `button.css`,
the filled button, whose label stays on one line, which turns gray while
disabled and takes the primary action's colors under `data-emphasis="primary"`
and the danger colors under `data-emphasis="danger"`,
`action-icon.css`, the icon in an action, drawn above the action's surface,
`switch.css`, a switch drawn on its own checkbox, `details-popover.css`, the
panel Task, File, and Note details open below their buttons, and
`markdown-image-reserved.css`, the space held for a loading picture.
`pages/component-styles/` holds `busy-spin.css`.
`pages/(task-workspace)/component-styles/` holds `unseen-complete.css` for
the mark on a Task or Bot row and on a folded group, and `clipped-name.css` for
a Bot, Task or workspace name on one line. A shared style's rules start at
`:scope`, name no consumer, and may define their own keyframes; its head
comment says what it draws. `frontend/scoped-style.ts` applies any of them and
names none. A component imports the stylesheet's module and puts
`scopedStyle(style, target)` in its `static styles`, `target` being the class
path to its element in its root; every instance shares the one sheet for that
target, and no component requests the stylesheet itself. Shared defaults use
the `component-styles` layer; unlayered owner rules retain local overrides.

`button.css` draws every filled text action, each with an icon before its
label: Settings, the Task screen's notices, lists, and recovery screens, the
buttons at the foot of every dialog, and the GitHub and Git Log actions. A
dialog's confirming action is `primary`, and one that deletes or discards is
`danger`. The reconnecting and build-mismatch notices color their own action,
and the conversation's Load older messages stays a quiet text action; each
draws an icon before its label too. `tests/contracts/button-icons.test.mjs`
fails when a button drawn with `button.css` has no icon between its tags.

`compact-icon-button.css` covers Task list/header actions, workspace and
Git/GitHub Back controls, terminal and file viewer controls, pagination, and
Task/Notes Info. At 520px and narrower it draws no square, and an owner's
pressed state keeps only its fill. Local colors, margins, visibility and
native-state appearance remain with each owner. The regular-size Backs of a
Note and a Settings page draw their own squares and drop them at 520px and
narrower too; controls with different surfaces keep their existing styles.

`switch.css` draws the track on a `role="switch"` checkbox and the knob on its
`::before`, and moves the knob once the box is checked. Settings → Keyboard,
Settings → Language Servers, and the Language servers row in Task details use
it; each owner places the box and draws its focus.

`busy-spin.css` turns a busy element in place, one turn every 0.8 s, and stops
it under reduced motion; the element's shape stays with its owner. Rings that
appear only while their owner is busy name their own path: Task status
chips, closed model and permission pickers, and the reconnect notice. Icons
that stay while idle add the busy state class to the path: the Git and
Settings refresh arrows, archived Task restore and delete, and the microphone.
An owner may add its own animation properties; the Task list gives each
running row's ring its own start delay so neighboring rows do not turn in step.

`clipped-name.css` keeps a name on one line and cuts it at its own end. It
goes on the name's `<bdi>`, because a box that follows the interface direction
cuts the beginning of a name that reads the other way. The name still starts
from the interface's side, which `styles.css` sets as
`--interface-start-side`. Bot and Task names in the lists, their headers and
the conversation switcher use it, and so does the workspace name on New Bot.

Busy controls and waiting content use two presentations. A busy control or icon
slot turns its ring or icon in place through `busy-spin.css`. A place where
content is about to appear shows `caffold-loading-text` from
`frontend/components/loading-text.ts`: a short muted phrase crossed by a moving
highlight and announced as a status. It draws the text its owner gives it
through a `<slot>`, and a phrase kept on one line ends in an ellipsis where it
is cut. Only transforms move the highlight, so the browser's compositor carries
it through a long turn without repainting the phrase. The conversation's
working line draws what the turn is doing with it, after the turn's duration,
which changes every second and stays plain text. The phrase stays invisible for
180 ms and then fades in, so a load that finishes sooner never shows it; an
owner may set another wait through `--loading-text-delay`, as the File Viewer
does over a file it keeps. Reduced motion keeps the delay and drops the
highlight and the fade. Its one attribute, `immediate`, removes only the delay
and the fade, for owners whose phrase has to show at once: File Tree loading
rows, which their owners add after 180 ms so a quick load shifts nothing below
them, the File Viewer after it has kept a notice or an error for 180 ms, and
the working line, which appears with the turn. Button labels such as Sending or
Refreshing change their text and use neither presentation.

The component has no appearance options. Its owner decides when to insert and
remove it, its text, and its place: the first row's position in list and tree
panels, the center of other content areas, and the existing slot inside a row
or a value. Its text size follows that Interface container. An owner keeps the
same element while the wait lasts, because a new element starts the delay and
the animation again.

`--font-ui` and `--font-code` are the two typeface roles. `--font-ui` covers
interface chrome and conversation prose, including the Composer textarea;
`--font-code` covers source, diffs, command and tool output, terminals, inline
or fenced code, File Tree rows, and the codes on Action Hint and Scroll
selection badges. A tree's section labels and its empty or error message stay on
`--font-ui`.

A typeface role and a size owner are chosen independently. Conversation prose
takes its face from `--font-ui` and its size from the Conversation range; a
File Tree row takes its face from `--font-code` and its size from the Interface
axis.

`frontend/index.html` fixes the page scale with `maximum-scale=1` and
`user-scalable=no` in its viewport, so a phone or tablet neither pinch-zooms the
page nor zooms into a focused field; sizes change only through the Interface,
Conversation, and Code settings. `touch-action: manipulation` on `html` turns
off double-tap zoom. `text-size-adjust: 100%` on `html`, also declared as
`-webkit-text-size-adjust` for Safari, keeps a mobile browser from enlarging
text on its own, as iOS does in landscape. Desktop browsers do not apply
viewport limits and keep their own page zoom.

The app shell bundles two faces, the defaults: Geist Sans, one variable file
that declares a weight range, which is what lets interface weights between
Regular and Bold render as themselves, and GeistMono Nerd Font, static Regular
and Bold. Its Nerd Fonts build adds the icons and Powerline symbols terminal
prompts draw, each fitted to the face's cell; the terminal's DOM renderer draws
every character from the font as it is, so that fit comes from the build alone.
System and System Mono name the browser's own fonts.

Every other font is one the host serves, a downloaded preset or an uploaded
font, chosen by its id (`frontend/fonts.ts`). For such a choice, `fonts.ts`
reads the font's faces from `GET /api/fonts/<id>/faces`, registers them under
the family `Caffold font <id>` with the `FontFace` API, and waits for them to
load. Only then does it set the role's token to that family followed by the
role's built-in stack, so glyphs the font lacks still come from Geist, and send
`caffold:typeface-change`. Until then the role keeps drawing with its current
font, which means code that measures text, such as the terminal and Mermaid,
never measures a font that is still arriving; the terminal measures its cells
again on that event, and Mermaid reads the applied token. When the host does not
have the font, or this browser cannot read its files, the role draws with its
built-in font and the outcome stays available to Settings → Fonts. Each role
keeps only the latest choice: a load that a newer choice replaced is ignored.
The faces of the chosen fonts are kept in `localStorage` (`caffold:font-faces`)
so the next start can register them before the host answers; the host's answer
still decides whether the font is there. Face files are served under their
SHA-256 and kept by the browser's HTTP cache, outside the app shell.

The Fonts menus list the built-in faces and only the fonts the host has for that
role, with a Nerd Fonts group and an Uploaded group, plus the current choice if
the host lacks it. [Fonts](../../frontend/assets/fonts/README.md) records where
the bundled faces come from and links to the upstream preset catalog.

`caffold-segmented-control` is the shared compact single-choice presentation
owner. It patches value-keyed buttons from a choices snapshot, owns pressed
semantics and visual separators, and emits value intent. Every choice names a
Lucide icon, drawn before its label; a button's accessible name is its label,
and its tooltip is the choice's title or else the label. An owner can put a mark
after a choice's label by placing an element in the slot named by its value; the
mark becomes the button's accessible description. With its labels a bar
is as wide as they are with its own padding; a placement sets neither its width
nor, while the labels show, their padding. Task Detail and Integrated Review
retain route state and choice availability, and the owner of the row it stands
in places it. The
placement also decides when the labels give way: below a container width it
explains in its stylesheet, from the widest labels any display language gives
in the system typeface, it sets `--segmented-control-label-display: none` and
`--segmented-control-icon-size`, so each choice shows its icon alone at least
a compact touch target wide. It picks a container whose width pressing a
choice or opening a file does not change, so a bar keeps one look while it is
used. Task Detail's view switch follows the Task workspace, because Working
Tree, Branch, Git, and GitHub put their own file tree in the Task list's place
and widen the header. The file viewer's choice of representation, Integrated
Review's and Commit's and Compare's, follows the same workspace, because
opening a file folds a narrow navigator into a strip and widens the viewer. The
navigator's choices follow the navigator pane. Visual's comparison choice keeps
its labels. The Excel viewer's sheet
tabs are their own component, `caffold-xlsx-sheet-tabs`, since their buttons
are the workbook's sheet names.

`caffold-select` draws the native select its owner places in it, with a Lucide
chevron over the end in place of the browser's arrow. By default the select is
a bordered form field at the regular control height; with `text` it reads as
its value without a box, after the label in the `label` slot, and its press
area keeps the compact control height. Keyboard focus on a text select shows
its hover fill. The select stays in the owner's root, so its options, value,
`<label for>`, Action Hint, and change handling stay with the owner, and the
owner's rules on it, such as Fonts' Settings text size, override the
component's. GitHub Task Start's Base branch, the conversation fork's Agent, and
the Fonts choices are fields. The Compare Tree draws its refs as text with the
same chevron over transparent selects of its own: Branch's comparison base
over the whole heading, and Git Compare's Base and Head each over its own
column.

`caffold-pane-resizer` is the shared split separator and the only owner of the
start pane width and of the person's choice to collapse the start pane. It
keeps the width last chosen by pointer or keyboard apart from the applied
width: a narrower container clamps the applied width, and a wider one returns
to the chosen width. The container is its parent, or the host when it sits at
the top of a shadow root, as in the split view. With the keyboard, the arrow
keys change the width by 24px, or 72px with Shift, Home and End take it to its
limits, and `Escape` leaves the separator without moving the focus anywhere
else.
Its host sets `start-default`, `start-min`, `start-max-ratio` (the share of
the container the start pane may take, 0.7 unless set), and `end-min` where it
needs them, `end-min="0"` for a start pane that covers the end pane, names a
`storage-key` and a
`collapsed-storage-key`, applies the published width to its own grid variable,
and keeps no copy of either value. The resizer restores both from
`localStorage` whenever it connects, stores the width when a drag or key
adjustment ends, and stores the collapsed choice when its host sets it from the
side pane toggle. A changed limit applies at once, and a separator that comes
into view applies the limits it could not measure while hidden. The host
decides when that choice applies and hides the start pane and separator
itself. Each kind of pane has its own `caffold:pane-width:*` and
`caffold:pane-collapsed:*` keys: `task-workspace`, `bot-files`, `task-review` (shared by
every Task and Section), `git-compare`, `git-log-commit`, and
`github-pull-files`.

`caffold-split-view` lays out the list and the file for Bot Files,
Integrated Review, Git Compare, Git Log commits, and GitHub Pull
Files. The host puts its list in the `list` slot and its file in the `detail`
slot, says whether a file is open, names the list with an optional count
for the strip, and passes the resizer's keys, label and side-by-side limits through
attributes. Its stylesheet chooses the layout by window width, and the same
two boundaries, `SPLIT_VIEW_SINGLE_MAX_WIDTH_PX` (560) and
`SPLIT_VIEW_DRAWER_MAX_WIDTH_PX` (1,060), name the mode it reads for state:

- `single`: the list and the open file take turns, and the file viewer offers
  Back.
- `drawer`: with no file open the list sits beside an empty viewer. An open
  file takes the width, and the list folds into a drawer that rests with only
  its edge in view: a strip as wide as the corner toggle's column, which names
  the list and its count and opens the drawer; its Action Hint badge sits on
  its chevron. The drawer slides out from that edge over the file, which turns
  inert, above a dimmed layer that closes it when pressed; the strip fades as
  the drawer leaves it and returns as the drawer settles back. The file pane
  and the drawer's list keep their own stacking layers inside them, so the
  file's line numbers and header controls stay under the strip's
  shadow, the dim, and the drawer, and the list's header stays under the
  strip. The drawer keeps its own compositing layer folded and open, so the
  layers stay as they are when a slide ends. The
  resizer limits the drawer to 320 px and 70% of the view without changing the
  chosen width. Opening it moves focus into it; closing it returns focus where
  it was, and Escape the keyboard mode left alone closes it. Choosing a file
  closes it through `closeDrawer()`, and leaving the drawer widths, closing
  the file, or disconnecting closes it without a trace. It slides for 150 ms
  unless the person asks for reduced motion.
- `beside`: the list sits beside the file and collapses as the side pane
  toggle chooses while a file is open.

`sidePane()`, `listShown()`, and `detailShown()` answer for the current mode,
and `actionHintScope()` publishes the strip and the resizer.

Every production JavaScript/CSS asset must be registered consistently in:

- module imports;
- the consuming component's `static styles`, which take its stylesheet module
  and the shared styles it applies (`frontend/styles.css` takes only the base
  rules);
- `frontend/service-worker.ts`;
- `caffold/src/static_assets.rs`;
- static asset and CSS ownership tests.

The service-worker cache and Rust static-asset table are exact manifests of the
assets imported by the active application hierarchy. Lit's modules are part
of both even though they come from `frontend/node_modules`, a TypeScript
module is listed at the `.js` path it is served at, and a stylesheet a module
imports is listed at the `.css.js` path of its module, and at its own path too
only when the document also loads it. pdf.js,
docx-preview, pptx-renderer, SheetJS, RHWP, Mermaid, Words, and xterm.js with
its fit addon are the exceptions:
their owners import pinned releases at first use, and the browser suite answers
those URLs from the same versions in `node_modules`. SheetJS comes from its own
CDN, which publishes its current releases there rather than on npm, and the
package is installed from the same release's tarball; the others come from
jsDelivr. docx-preview loads as jsDelivr's `+esm` module, whose jszip import
jsDelivr resolves, so the suite builds that module from the installed
docx-preview and jszip.

### Side strip

Folded and held upright, or opened in landscape, an iPhone Duo keeps a strip at
the right of its screen for the clock and the camera. Opened upright, it keeps
none. A home-screen app's page ends before the strip unless it covers the whole
screen, so a script in `index.html` adds `viewport-fit=cover` on a Duo alone,
which it tells by the short side and the proportions of the screen. It takes the
value away while a folded Duo is on its side, where the strip may be at the left
and the camera at either end of it. There, and on every other device, the system
keeps the page clear of the screen's edges and no strip is reported.

`styles.css` names what the screen reports: `--screen-side-strip`, the strip's
width and 0 where there is none, and `--screen-content-width`, the window's
width beside it. Task Workspace ends where the strip starts, and only the
[workspace tabs](#task-workspace) stand past it, centered under the clock and
the camera. Their place is in CSS pixels from the screen's own edges, so it
follows neither the interface size nor the reading direction. A dialog, sheet,
menu, or notice is placed against the screen rather than the workspace, so its
stylesheet keeps it out of the strip with these two values.

Covering the screen also hands the page the room iOS keeps for the home bar.
Panes, the tabs, and the Composer run to the bottom edge as they do on every
device. A dialog's or sheet's body adds that room to the end of what it scrolls.

## Test ownership

Focused Node unit tests live beside the production module that owns their
behavior, using the same stem and a `.test.js` suffix. Internal tests import
their owning module directly; public feature entry points do not expose private
APIs for tests.

Frontend contracts — policy, complete inventories, and browser-test
infrastructure — live in `frontend/tests/contracts/`. Playwright regression
tests live under `frontend/tests/e2e/`. Contracts on another owner's boundary
belong to that owner, not here.

Colocated tests are source files for Node only. Production JavaScript scans,
the production static import graph, the service-worker asset inventory, and the
Rust static-asset table exclude every `*.test.js` file.

Reusable file/source/diff/image behavior is covered through its active Task
owners. Browser coverage must exercise direct entry/reload, Back and browser
history, child switching, Task switching during pending work, activation
freshness, stale response rejection, watch cleanup, retained DOM-local state,
and desktop/foldable/phone presentation.
