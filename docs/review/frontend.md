# Frontend Review Policy

This policy extends the common [Review Policy](policy.md) for changes
to browser UI, layout, navigation, styling, and frontend component state.

## Localization

Update every supported display language in the PR that changes UI copy. Keep
each complete message in the owning page, layout, or component's adjacent
`*.locale.ts` file. These files hold private messages for the matching owner,
including beside component entry points. Check named substitutions and the
scope of the action in every language. Switch languages with the control open
and check its tooltip and accessible name, including labels supplied by its
parent. Keep icon identifiers and action values stable. Follow the
[product glossary](frontend/glossary.md) for product terms.

Use the document direction for navigation, layout, and directional controls.
Keep pointer and keyboard behavior aligned with the rendered start edge.
Isolate inserted names and technical values where direction can mix. Use
the original value for clipboard, routes, and requests. Give prose its
content direction and code its own left-to-right reading area.

## Frontend Review

The UI is a work tool, not a marketing site. Review frontend changes for
density, stability, and repeated use.

- Prefer component-level scrolling over global page scrolling.
- Preserve inspectability for long paths, file names, diffs, and code lines.
- Keep important context visible without forcing wide panels.
- Avoid hidden layout shifts during normal review navigation.
- Treat mobile and foldable layouts as first-class review surfaces.
- Check that labels, buttons, and headers do not clip text.
- Use visual evidence when layout or scrolling behavior is affected.

Before implementing a UI change, look for examples in Caffold that match
each affected element by role and state, even on a new page.
Inspect feature-specific screens and their DOM, CSS, and interaction logic
alongside shared components, styles, and design tokens.

Follow established visual and interaction patterns even when component
boundaries differ. Decide separately how much code to share. Depending on
ownership, reuse a component, share only CSS, or reproduce the pattern locally.
Visual similarity alone does not require a shared abstraction.

In review, compare the result's appearance and behavior with the specific
examples you used. For any new pattern, new token, or departure from
established practice, briefly record what you examined and which requirement
prompted the choice.

When changing layout, define the visual contract before accepting the
implementation. The contract should describe how the surface uses space, not
only which elements exist.

Examples:

- A control may be content-sized, fill available space, or share space with
  peers; do not leave that behavior implicit.
- Dynamic labels such as paths, branch names, and commit subjects should have
  an explicit growth and clipping rule.
- A desktop or foldable layout may allow wider content than the phone layout.
- A compact panel should not force unrelated controls to stretch just because
  the parent uses grid or flex.
- A loading, refresh, or selection state should not replace stable content
  unless the delay is meaningful.

Before changing layout CSS, state the intended behavior for short content, long
content, constrained width, and extra available width. Review the
implementation against that contract rather than only against the screenshot
that triggered the change.

Controls that represent the same kind of choice should share the same DOM shape
and CSS rules. Do not special-case one peer control unless the visual contract
explicitly requires different behavior.

Prefer browser-native intrinsic layout behavior over hand-computed widths. Use
CSS primitives such as `max-content`, `minmax`, `field-sizing`, and
viewport/container breakpoints before adding JavaScript string-length sizing.
If a hard cap is needed, explain which viewport or neighboring control it
protects.

Do not use JavaScript to decide ordinary layout. Layout sizing, wrapping,
clipping, and space distribution should be expressed in CSS so the browser owns
reflow across content, viewport, font, and platform differences. JavaScript may
set semantic state, user-selected values, or explicit user-controlled
dimensions such as a resizable pane, but it should not measure text, calculate
element widths, or assign layout sizes for normal controls unless CSS cannot
express the behavior. Exceptions should be rare, documented in the change, and
backed by visual checks that cover the affected viewport and content cases.

If a visual fix produces a second related regression, stop incremental
patching. Re-state the layout contract, inspect the DOM and CSS ownership, and
update tests to cover the failing content and viewport cases before making
another fix.

Frontend fixtures should include inconvenient examples, not only normal
labels:

- long file paths and file names
- long branch names, including remote branches
- many changed files or commits
- short content that does not fill the viewer
- narrow foldable and phone widths

## Integrated Review Navigation

Treat review scope, navigator, viewer representation, and selected file as
explicit review state. One intent may update multiple fields when they together
define one semantic result, but must not change otherwise valid state merely to
make a surface non-empty. Keep valid-but-empty combinations explicit and offer
an action when another state is useful.

One integrated review workspace must have one selected-path owner. Reusing
change-tree, file-tree, source, and diff presentation components is preferred.
The active review surface owns their selection, watcher, and request lifetime.

The route owns reloadable semantic review state. Tree disclosure and
navigator/viewer scroll belong to the component instance, while panel width and
the choice to collapse the navigator belong to the shared pane resizer, which
remembers both for each kind of pane.
A cached inactive review may retain those DOM-local values, but it must release
filesystem watches, pending requests, and other active lifecycle work.

Responsive review tests must cover both list and viewer roles. Wide layouts
preserve a usable navigator and viewer side by side unless the person collapses
the navigator while a file is open. Between the phone and wide layouts, an open
file takes the full width and the navigator opens over it as a drawer from a
strip at its edge. Phone layouts show one at a time and expose a semantic
file-to-navigator Back action.
Test deep paths, unchanged and deleted files, clean scopes, long refs, large
change sets, appearance extremes, and browser zoom rather than validating only
the default happy path.

The Tasks Detail layout is the outer activation owner. It binds either a Task
or Section subject and owns the shared Integrated Review, Git, and GitHub
sibling surfaces. Conversation belongs to the Task subject; fixed-context New
Task belongs to the Section subject. Integrated Review alone owns Working
Tree/current-Branch selection and its root watch. Git is limited to arbitrary
Compare and bounded Log, while GitHub owns its remote availability and data.

Review state is cached by explicit subject identity, not by whichever subject
is currently visible. Same-subject surface switches may retain safe DOM-local
state, while an identity change must hard-rebind external data. A hidden child
has no active lifetime: deactivation invalidates requests and releases watchers
or timers, and reactivation reconciles canonical data before treating retained
DOM as current. Keep inactive caches bounded.

## Web Components And CSS

Caffold's internal Web Components render into an open shadow root through
`CaffoldElement`, so the browser keeps each component's styles and DOM inside
its own boundary instead of review keeping one global cascade apart. A
component does not override `createRenderRoot()` to render into Light DOM.

`document` does not reach inside those roots. Code that has to see across them,
such as a document query, an observer, a capturing listener, the focused
element, or whether an element sits inside an owner, goes through
`frontend/shadow-roots.ts`.

### Native disclosure and modal surfaces

Prefer browser-native interaction state when it matches the product contract.
Use the HTML Popover API for lightweight, dismissible metadata or contextual
panels. `popover="auto"` with `popovertarget` is the default when light dismiss
and one-open-auto-popover behavior are appropriate.

Use `<dialog>` for modal work or an explicit confirm/cancel decision, not as a
generic details panel. A custom overlay is justified only when native focus,
dismissal, anchoring, or modality cannot express the required behavior. Review
keyboard access, focus return, Escape/light-dismiss behavior, and compact mobile
placement at the same boundary as the visual change.

### Frontend Module Boundaries

Apply the common [Source Module Ownership](policy.md#source-module-ownership)
rules when deciding whether frontend implementation remains private to its
current owner or moves to a shared boundary.

Frontend modules are TypeScript files, `name.ts`, imported as `name.js`, the
file tsc writes for them; the paths below are those import paths. A type
belongs to the module that owns the contract it describes, and other modules
import it rather than declaring it again.

When one frontend module grows beyond a single file, use an adjacent same-stem
directory: `name.js` and `name/` form one ownership boundary. `name.js` is the
primary public entry point for non-visual behavior. `name/` contains the
module's private implementation. Routed `page.js` and `layout.js` files are
ownership entry points rather than private implementation. The only other
conventionally visible paths below a boundary are Web Component entry points
directly under its `components/` namespace, as defined below, and shared styles
directly under its `component-styles/` directory. `index.js` has no special
role in this convention. A same-stem private implementation directory must not
contain `page.js` or `layout.js`.

Apply import rules at the ownership boundary rather than by counting directory
levels:

- Production modules outside the boundary import only entry points visible at
  that boundary. They consume non-visual behavior through explicit named
  exports from `name.js`. An owner that mounts a component exposed by that
  boundary may instead import its immediate component entry point through
  `name/components/component.js`. Consumers must not traverse any other
  private implementation paths or use `export *` barrels.
- `name.js` may import modules it directly owns under `name/` and entry points
  visible at that boundary. Directly owned modules may import each other and
  visible entry points of nested or separate boundaries. They must not traverse
  a nested boundary's private implementation, and no module under `name/` may
  import its own `name.js` entry point. The static production import graph must
  remain acyclic.
- Apply the same rule recursively when an internal module expands. For example,
  `name/child.js` and `name/child/` form a nested ownership boundary whose
  implementation must not import `name/child.js`.

When expansion makes an implementation module need a declaration currently in
`name.js`, move that declaration to the implementation module that owns it and
have `name.js` import and, when required by outside consumers, re-export it.
Alternatively, pass parent-owned runtime state through a constructor, snapshot,
or method. Do not retain a parent-child import cycle or create a generically
named shared module without a concrete ownership role.

Focused Node unit tests live beside their owning frontend module with the same
stem: `name.js` is tested by `name.test.js`. A test for an internal module
may import that module directly at its owning boundary, but it does not justify
re-exporting the internal API from `name.js`. Colocated `*.test.js` files
must remain outside the production static import graph, JavaScript ownership
scans, Rust static assets, and the service-worker cache. Static-asset
manifests may enumerate production internal paths because they are build
inventories rather than runtime feature consumers.

### Component Ownership And Lifecycles

A routed `page.js` or `layout.js` may define and register exactly the custom
element that represents that page or layout owner. Every other Web Component
entry point belongs directly under the nearest owner's `components/`
directory or one virtual group such as `components/(conversation)/`. Use
a group only for related components shared by sibling pages. It owns no
route, layout, state or entry point. Each component entry point must define
or register a custom element and keeps its same-stem directory private.
Page and layout owners import child component entry points; they must not define
or register those child elements themselves. Production modules in every other
location, including a component's same-stem private directory, must not define
or register custom elements.

A Web Component owns its DOM, focus or interaction state, markup, and any
scoped CSS. Its path makes the registration-bearing module distinguishable at
an import site from the feature's non-visual API and private implementation.
Non-Web-Component leaf UI remains private implementation of its owner. Do not
use `components/` as a general bucket for models, request lifecycles, DOM
helpers, or other non-visual feature implementation.

An outside owner that mounts a Web Component imports
`name/components/component.js` directly so registration and DOM ownership stay
visible. Consumers that only use feature state or emit intent use `name.js`.
This direct component import does not make the rest of `name/` public.

Component visibility is relative to the nearest ownership boundary and follows
the same same-stem rule recursively. For example:

```text
name.js
name/
  components/
    parent.js
    sibling.js
    parent/
      model.js
      components/
        child.js
```

`name/components/parent.js` and `name/components/sibling.js` are component
entry points visible at the `name` ownership boundary.
`name/components/parent/` is the private same-stem implementation of
`parent.js`. Its nested `components/child.js` is therefore visible only within
the `parent.js` and `parent/` ownership boundary. `parent.js` and modules under
`parent/` may import it; `sibling.js` and modules outside the parent boundary
must not. If sibling owners need that child, move it to the nearest common
owner's namespace, such as `name/components/child.js`. An immediate child of a
`components/` directory declares both Web Component kind and visibility at
that level; the directory never makes the whole subtree externally importable.

A component extraction is a state-ownership change, not only a markup move.
Move the component's state, every writer, subscription/timer/watcher cleanup,
DOM, scoped CSS, and regression tests together. The previous container must not
retain a second writer or lifecycle owner after the extraction.

Use snapshots and public methods for parent-to-child data flow. Use intent
events for actions that cross upward, `composed` when a listener outside the
root they start in hears them. UI-local state such as drafts, focus, scroll
anchors, disclosure, picker state, and review selection belongs in the leaf
component that renders and restores it. External mutations and canonical
domain reconciliation remain with the component that owns that API boundary.
A leaf must not reach sideways to mutate sibling state.

Stateful children should be mounted once and shown or hidden. Do not let a
container rerender destroy child DOM and then depend on capture-and-restore
code for drafts, focus, scroll, selection, subscriptions, timers, or watchers.
When a container updates its own root, preserve stateful child elements by
identity and interact with them only through their public component boundary.

### Keyboard Action Ownership

Every control a surface presents must be reachable from the keyboard in each
context it appears in, including dialogs, popovers, rendered content, and the
terminal. A change that adds or moves a control is not complete until the
keyboard reaches it; an unreachable control is a defect to fix, not an
exception to document. Browser-owned behavior such as text selection and page
zoom is outside this requirement.

When a document- or workspace-level keyboard mode exposes actions owned by
multiple components, the component that owns the existing control and
activation path must provide its keyboard action through an explicit public
component contract. That provider supplies the action's stable semantic
identity, accessible meaning, current actionability, and existing click, focus,
or intent path. An ancestor must not infer keyboard actions by scanning generic
interactive DOM, attaching markers outside the owner, or reaching into a
child's shadow root to reconstruct them.

A container may provide actions for controls it owns, select its active direct
child providers, and combine their scopes through the shared composition
contract. It may add only the context and geometry, scroll, topology, or
invalidation dependencies that it owns. It must not enumerate descendant
action kinds or reimplement scope composition field by field.

The central keyboard mode owns supported-action policy, key allocation,
ordering, and conflict validation; component providers do not assign global
keys. A temporary key must not silently invoke a different action from the one
presented when the interaction began. Activation must reuse the existing
component action rather than becoming a second navigation or mutation owner.
If a session can partially revalidate, each action provider must declare the
exact retained owner that forms its minimum invalidation group. Observer roots
may request revalidation, but the central mode must not infer action ownership
from mutated DOM or retarget a surviving key to a new control.

Keyboard input has one interaction owner at a time. The keyboard mode must
define eligible entry, accepted keys, ownership transfer or exit, and cleanup.
Editable controls and active text composition own character input, including
composition-time `Escape`. Competing handlers must not act on the same input or
rely on propagation order to decide ownership.

Review modifier, repeat, key normalization, and non-Latin input-source behavior
at the same boundary; report unperformed real input-source checks as unverified.
Keep provider and native activation tests with the component, scope-composition
tests with the container, central policy tests with the keyboard mode, and the
complete input-to-action handoff in the owning browser spec.

### Coordinated Lifecycle Control

For every lifecycle-owning frontend owner, review initial connection,
activation or context changes, deactivation, owned identity changes, and
disconnection. Every asynchronous response needs a generation, token, or
identity check appropriate to its own request lifetime. Canceling one request
must not accidentally invalidate an unrelated request.

When the common policy requires an explicit control model, normalize raw
external observations into events with meaning inside the owning boundary
before they enter that model. One transition authority owns the control node;
adapters, effects, and presentation code must not assign it directly. Keep
request identities, counters, deadlines, and diagnostic context as control data
unless they independently change which transitions are allowed.

The coordinator's graph contains only the mutually exclusive control phases it
owns. Domain state and state owned by requests, transports, or child owners
remain orthogonal and are consumed through their public contracts. A
coordinator may sequence effects across those owners, but it must not absorb
their state machines or multiply independent state axes into a Cartesian
product.

Presentation is derived unless it independently changes allowed transitions or
effects. Presentation owners render a published snapshot and emit intent; they
do not add display-only nodes or mutate the control graph.

Apply the existing same-stem module boundary when the control model needs
private implementation files; do not split a small model merely to satisfy a
file-name pattern. Present nodes and invariants before the complete transition
table, then the event reduction and supporting details. The public entry point
exports consumer contracts, not private nodes, internal events, edges, or
presentation selectors.

Focused tests must reach every control node and allowed edge. They must also
cover critical rejected transitions, stale completions, and every interruption
or terminal path declared by the graph. Boundary tests remain responsible for
the real adapters and effects; unit coverage of a transition function does not
prove that its external observations or side effects are wired correctly.

### Incremental DOM updates

Components render through Lit's reactive update: the state a component shows
lives in its reactive properties, and Lit renders after the code that changed
them finishes. Work that reads the rendered DOM belongs after that update, not
right after the state change, and a result awaited across an update is still
checked against its request identity. State transitions and their effects stay
with the owner's transition authority; the update lifecycle renders and does
the DOM work that follows, but it does not start transitions of its own. Do not
add a virtual tree or another rendering layer on top. String-built markup is
converted when its path changes; an adjacent improvement does not have to
convert it first.

Equivalent canonical snapshots should be DOM no-ops. Node identity that
carries animation, focus, selection, scroll, disclosure, media, or
custom-element lifecycle continuity must survive state changes and list
reordering. Content another owner manages imperatively stays outside the
template's reach.

Values reach the DOM escaped; raw HTML enters only at places that name its
source.

A meaningful structural transition may still replace a subtree when nothing in
it carries the state above. If a template would have to encode brittle DOM
assumptions, prefer a clearer component ownership boundary.

Do not add a global store merely to coordinate an extraction. Independent API
or revision projections must remain independent unless the external source
provides one shared ordering contract. For example, a task-list revision must
not reject a task-detail snapshot, and a detail revision must not advance the
list baseline.

### Component Styles

A component's stylesheet reaches only its own shadow root, and the document's
stylesheet does not reach inside;
[Styling and assets](../architecture/frontend.md#styling-and-assets) describes
the boundary. Use these rules when reviewing CSS:

- Style the host through `:host`, and the elements in the root by local class
  or element name.
- A parent may style a child component's host to place, size, or hide it; what
  the child draws belongs in the child's stylesheet.
- A container that components drawn inside a root query is named on an
  element in that root, not on `:host`: WebKit hides a host's container name
  from those components' roots.
- A shared style's target hosts no shadow root of its own: WebKit matches no
  `@scope` rule of a shadow root against a shadow host. To apply one to a
  component, wrap the component in a plain element and target that.
- Shared styles live directly under a `component-styles/` directory, and a
  component declares its own use of them. Shared CSS must not name feature
  consumers, and registration must not discover targets by scanning the DOM.
  Preserve component-owned state and local overrides, and verify scoped
  application and isolation in the browser. CSS ownership contracts must also
  cover shared sources.
- Register new JavaScript and CSS assets in module imports, the consuming
  component's `static styles`, the service worker cache, the Rust static asset
  table, and static asset tests in the same change.

### Appearance Ownership

Choose a sizing owner by the meaning of the content, not by the component or
screen where it happens to render:

- Interface owns UI typography, controls, rows, icons, spacing, and touch
  targets.
- Conversation owns readable task and long-form review prose, including the
  Composer textarea.
- Code owns source, diff, command/tool output, and inline or fenced code.

Mixed components must consume more than one axis when their content has more
than one meaning. For example, Composer controls are Interface while its
textarea is Conversation; an approval card combines Conversation prose, Code
command text, and Interface actions. Metadata, status, disclosure labels,
loading/retry actions, and errors stay Interface even when placed inside a
conversation.

Do not add a fixed font, row, or control size that bypasses the existing
appearance axis. Pixel values remain valid for borders, breakpoints, image
dimensions, and deliberate content bounds; the review question is whether the
value represents user-scalable Interface, Conversation, or Code content.

Choose Interface control tiers by action role rather than feature. Page-level,
application-wide, and primary actions use the regular control tier;
contextual-toolbar and inline secondary actions use the compact tier. A
component-specific selector must not silently make an equivalent Task,
Integrated Review, Git, or GitHub action larger. Regression coverage should
compare the role group, not merely assert whichever token each selector already
uses.

Review target size and label size independently. A primary or page-level action
can retain a regular hit target while using the shared Interface action text
scale. Do not let menu items, breadcrumbs, or text-bearing toolbar controls
inherit root body text merely because their height belongs to a regular tier.

Shared appearance tokens do not grant shared selector ownership. Define root
tokens centrally, but consume them inside the component that owns the DOM. When
a stateful range applies live changes, patch its value and preview without
rerendering the parent and replacing the focused range element.

## Browser Test Ownership

Browser regression tests follow the same ownership boundaries as the product.
Place a test with the surface whose behavior would need to change if the test
failed. App Shell, Task Detail, Integrated Review, Git, GitHub, and Settings
coverage should not accumulate in one integration spec merely because those
surfaces can be reached from the same browser session.

Keep independently failing behaviors in independent tests. One test may cover
the complete lifecycle of one route or component contract, but it should not
serially walk unrelated modes to save fixture setup. Retain only a small
cross-owner smoke test when switching between owners is itself the behavior
under review.

Support modules may own API stubs, transport controls, fixture data, request
counters, and deterministic delay gates. User actions, URL transitions, DOM
assertions, and visual assertions should remain visible in the owning spec.
Do not replace a large test with a page-object language that hides the
interaction and expected behavior reviewers need to inspect.

Browser tests must be deterministic in every supported project and under
normal parallel execution. Review must reject a test whose result depends on
retries, repeated execution, or favorable scheduler timing; those are test
defects, not evidence that the behavior is covered.

Each browser test declares its minimum viewport coverage with a native
Playwright tag. The tag answers one question: does the behavior under test
change with the viewport size or the input method, mouse or touch? It changes
when it takes a different production path or shows a different result.

- No: the test runs once, in the desktop browser. This holds even when the
  test has to render, measure, or scroll to check the result, and for keyboard
  behavior that works the same on every screen; rendering alone needs no
  viewport tag. Its tag answers whether the server's side changes while the
  test runs:
  - `@server-changes`: a stream event arrives, a connection drops, a held
    response is released, a response starts returning something else (such as
    a failure that later succeeds), or the page reloads or returns to the
    foreground.
  - `@server-steady`: every response stays as prepared before the test acts,
    including a prepared failure.
- Yes: tag the fewest of `@desktop`, `@foldable`, and `@phone` that reach every
  distinct path or result. When that takes all three, tag `@all-viewports`
  instead.

`@all-viewports`, `@server-changes`, and `@server-steady` are never combined
with another coverage tag. Review should reject untagged tests and tags that do
not match these answers.

`@webkit` is added beside a coverage tag the desktop browser runs (`@desktop`,
`@all-viewports`, `@server-changes`, or `@server-steady`), never alone, when
the test checks behavior that can differ by browser engine and has broken in
WebKit or shares the cause of a WebKit break: where a scrollport keeps or
restores its place, a scrollport shown again after it was hidden, what a
top-layer popover or dialog covers, or where focus goes. The test must pass in
Playwright's WebKit. Leave out what Playwright's WebKit cannot run, such as
microphone or clipboard-write permissions and CDP sessions, and pixel or touch
checks, where Linux WebKit draws and handles input unlike Safari.

When an expected result depends on the order of independently delivered events
or asynchronous completions, the test must gate the exact boundary the
assertion needs. A test that releases one request and expects a newer request
must await the newer request starting; an unrelated DOM update is not proof
that it has started. Prefer a test-local deferred promise or an assertion that
polls the owned signal. A fixed delay or an immediate request-counter read is
not an acceptable substitute for that ordering contract.

Browser fixtures must be isolated by test:

- Use test-local mutable state and unique filesystem paths.
- Clean up files, watches, timers, and subscriptions created by the test.
- Do not depend on execution order or a shared mutable fixture that requires
  serial execution.
- Run the affected specs with normal parallel workers. When changing fixture
  boundaries or suspected shared state, also run them with one worker and
  require the same result.

When product ownership moves, move its regression spec and support fixtures in
the same change. Prefer ownership and failure boundaries over arbitrary
line-count limits: a long fixture containing one coherent wire contract can be
valid, while a short test that combines unrelated owners is not.

Tasks Detail Git and GitHub behavior belongs in focused specs below
`frontend/tests/e2e/tasks/`. App Shell coverage should assert only application-lifetime
coordination and route/asset boundaries. Task and Section behavior must be
exercised through fixtures owned by their Tasks surface.

## Frontend Verification

For frontend layout or review-surface changes:

- run Playwright in desktop, foldable, and phone projects
- inspect screenshots when visual behavior is the point of the change
- test clipping, scrolling, and selection stability directly
- include edge-case fixture values that exercise the layout contract
- distinguish code changes from what the browser is actually serving

For CSS changes, tests should catch behavior, not just element presence:

- matching header heights where panels align
- no clipped header text
- preserved scroll positions where navigation should not move the viewport
- stable visual structure across supported viewport widths

When a local server is used for manual review, verify that the served assets
include the intended change and say when a browser refresh is required. A
passing unit or Playwright assertion does not prove that the currently open
browser tab has the latest CSS or JavaScript.
