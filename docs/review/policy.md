# Review Policy

Caffold is scaffolding for agent-assisted development. Changes to Caffold
should be reviewed with the same bias the product gives its users: make the
relevant state visible, keep the workflow inspectable, and avoid trusting
generated output until the behavior has been checked.

This document is the repository engineering policy, not a fixed roadmap or
compatibility contract. It defines the common review rules and links to the
area-specific policies that apply to a change.

## Review Priorities

Review changes in this order:

1. Preserve the review workflow.
2. Keep the source of truth clear.
3. Keep the interface dense, readable, and mobile-usable.
4. Prefer narrow, observable changes over broad rewrites.
5. Verify behavior in the browser, not only in code.

## Change Scope

Make the smallest coherent change that completes the requested current
behavior. Include the work required to keep the affected behavior and its
ownership boundaries correct under this policy and verifiable. Smallest means
the narrowest complete behavior, not the fewest edited lines.

Do not add abstractions, state, persistence, compatibility, or infrastructure
only for hypothetical future needs. Existing policy debt is out of scope unless
the change would rely on it or preserve it in the affected behavior. In that
case, correct the nearest owning boundary needed for the current behavior, then
stop.

Every part of the diff must support the requested behavior, an affected
invariant, or its verification. Keep independent improvements as follow-up
work.

## Readable Source Flow

Write code with the human reader in mind. Minimize the effort required to
understand the intent, follow the logic, and recognize which parts belong
together.

Treat each source file as a document that should explain itself from top to
bottom. Present the file's intent and primary behavior before the implementation
details required to carry it out. When a language can resolve a declaration
regardless of its position, present the main flow first and define its supporting
details afterward. Do not place lower-level helpers before the flow that calls
them merely to follow a definition-before-use style.

This is a reading-order rule, not a requirement to group every public
declaration before every private one or to split code into more modules. Keep
each related flow coherent, ordered from purpose to orchestration to detail. Do
not reorder declarations when source order is itself semantic, such as
initialization, migration steps, or the CSS cascade.

Leave a blank line between adjacent functions, methods, and test cases.
Within each, keep related statements together and use blank lines to
separate distinct steps such as validation, execution, and persistence.

When repeated escapes make a string hard to read, use a raw string or
change the quote delimiter while preserving the string's exact value.

## Source Module Ownership

Keep extracted implementation inside the nearest existing production owner. If
one owner exclusively consumes the implementation, place it in that owner's
private child namespace rather than beside the owner in its parent's namespace.
Promote an implementation to a sibling or common ancestor only when multiple
owners at that boundary consume it or when it owns an independent domain
boundary.

File size, test placement, and hypothetical reuse do not by themselves justify
promotion. When a language supports an entry module with an adjacent private
implementation namespace, treat the entry module and that namespace as one
ownership boundary and apply the same rule recursively.

## Review Workflow

Caffold exists to make review-heavy agent work practical from a browser. A
change should not make these actions harder:

- understand what changed and why it matters
- inspect diffs and surrounding source files
- keep project, task, and repository context visible
- review agent, command, and test state when available
- return later without losing orientation
- use the same review flow on desktop, mobile, and foldable-width screens

When a change affects layout, navigation, scrolling, or review surfaces, the
review should include desktop, foldable, and phone viewports.

## Source of Truth

Caffold should present state without pretending to own state it does not own.

- git is the source of truth for file changes, diffs, logs, and repository
  state.
- Codex app-server is the source of truth for Codex thread and turn behavior.
- Claude's transcript is the source of conversation history for Claude Tasks;
  the live Claude process owns its active turn and pending control requests.
- Grok's leader is the source of truth for Grok sessions, turns, approvals, and
  history; Caffold's driver-private binding owns only which native session a
  Task runs on.
- Antigravity's native SQLite trajectory owns persisted history; its live ACP
  process owns input, permissions and settings. Its driver owns disposable
  display identities and replaces them on reconstruction. Driver checkpoints
  retain request control and the same child's latest account/context
  observations, never a second conversation ledger.
- GitHub Copilot CLI owns its native history, pending approvals and account policy.
  Its SDK adapter owns live delivery and retains the CLI across backend replacement.
- Caffold storage is for Caffold-owned metadata, indexes, recovery data,
  UI-facing summaries, and the Notes agents keep through Caffold's Notes tools.
- The browser UI is a view and control surface, not durable state.

External domain state must not be reconstructed from Caffold databases,
derived events, watched files, pending UI requests, or browser state. A copied
snapshot may support diagnostics or indexing, but it must not decide the
current lifecycle, badge, or whether a control is available. If the owning
source is unavailable, expose an unavailable or error state instead of a
guessed state.

Keep domain state, transport state, and UI request state separate. Subscription
leases, revisions, cache invalidations, optimistic submissions, and loading
indicators may coordinate communication, but they do not change the external
domain state being displayed.

Every review that changes state handling must trace each affected state field:

- its owner;
- every writer and the source that authorizes it;
- whether the value is persisted;
- every backend and frontend consumer.

An affected state flow is not ready while an unowned writer, stale fallback, or
cross-layer status overlay remains in that flow.

### Conversation Projection Evidence

When provider history, live observations, snapshots, and deltas contribute to
one conversation, keep their evidence and authority explicit across the whole
projection:

- Reconcile two records as the same item only under exact identity supplied by
  the adapter or operation that observed or accepted it. Content equality,
  timestamps, arrival proximity, conversation position, elapsed time, and
  timeouts are not identity or causality evidence.
- The backend owns reconciliation of provider history and live observations,
  including which source owns conflicting fields and which extent of the
  projection a snapshot owns. Do not select a source by comparing cross-source
  update timestamps or by treating a locally observed value as provider
  history.
- Independently delivered snapshots and deltas require a Task-scoped
  publication revision: capture each accepted delta at publication and each
  snapshot with the watermark it includes. The frontend applies that contract
  mechanically; lifecycle progress, transport arrival, and legacy session
  revisions must not substitute for it.
- A snapshot owns projection membership only within the extent it declares.
  Inside that extent an absent, previously readable item is deleted; outside
  it, retained records stay until a snapshot covering them arrives. A snapshot
  that declares no extent, such as one still loading history, owns the exact
  items it contains and nothing else.
- Conversation position answers only where an item appears, and direct
  observation time answers only whether an item timestamp may be displayed.
  Neither value chooses identity, source authority, lifecycle, or freshness.

Reject frontend provider branches or browser-side arbitration that reconstruct
these backend decisions. An unavailable owning source remains unavailable; it
is not repaired with a timestamp fallback or a guessed item match.

## Explicit Control Models

An enum or asynchronous request does not by itself require a state machine.
Require an explicit finite control graph when one owner coordinates events from
two or more independently delivered sources and accepting an event or
asynchronous completion depends on the current control phase, request
generation, or prior event order. Those sources may include user intent,
timers, transports, child owners, process state, or browser lifecycle signals.

Before implementation, make the control model reviewable:

- name the mutually exclusive control nodes;
- define the accepted events and intents;
- enumerate the complete set of allowed transition edges;
- identify the effects started, suspended, or canceled by each transition;
- identify domain, transport, request, and child state that remains orthogonal
  to the control graph; and
- derive externally visible presentation instead of treating every display
  value as a control node.

Every node change must pass through one transition authority. The allowed-edge
declaration is complete, not illustrative. Do not multiply independent state
axes into a Cartesian product merely to represent every observable
combination. A single request whose next action follows only from its current
data may remain a simpler local state model.

If a second related failure reveals another unmodeled control path, stop
incremental patching and restate the graph before changing the implementation
again.

## Policy Areas

Apply every area affected by the change. The split is for reviewability, not a
permission to ignore a boundary that crosses files or processes.

- [Frontend Review](frontend.md) covers layout, responsive
  behavior, integrated review navigation, Web Components, CSS ownership,
  component lifecycles, appearance ownership, browser tests, and frontend
  verification.
- [Backend and API Review](backend.md) covers backend ownership,
  route and capability boundaries, external state writers, path safety, and
  mutation policy, including Rust tests, coverage, and backend verification.
- [Documentation Review](documentation.md) covers current-state writing,
  document and fact ownership, directly affected stale references, and
  documentation evidence.

## Verification Across Boundaries

Verification belongs with the production owner. Apply both area policies when
a change crosses the frontend and backend, and test their integration at the
actual HTTP, storage, process, or browser boundary affected by the change.

Do not claim behavior was verified from a unit test, coverage percentage, or
browser assertion that does not exercise the relevant boundary. Record what was
run or inspected and identify any supported environment that remains
unverified.

## Review Output

Review comments should lead with concrete risks and observed behavior.

- Point to the affected file, component, API, or workflow.
- Separate must-fix regressions from follow-up improvements.
- Avoid broad summaries when one specific boundary is the problem.
- Do not claim behavior was verified unless it was actually run or inspected.
- When the evidence is uncertain, say what remains unverified.
