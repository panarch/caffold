# Backend And API Review Policy

This policy extends the common [Review Policy](policy.md) for backend,
HTTP API, storage, filesystem, and external-tool changes.

## Backend And API Review

Backend changes should keep the browser API conservative unless the feature
explicitly introduces a mutation.

- Keep the application root limited to dependency construction, lifecycle
  shutdown, and router composition. Feature state and handlers belong to their
  route owner.
- Keep a route module's private state, HTTP DTOs, validation, handlers, and
  route registration together.
- Put route registration functions first in their owning module or `impl` block.
  Define handlers in the order the route table first names them, including the
  order of HTTP methods on the same path.
- Lower application modules must receive the narrow capability they need. They
  must not accept Axum extractors or a complete route state merely because the
  handler already has it.
- Do not move unrelated dependencies behind an `AppState`, generic
  `SharedState`, service locator, or catch-all `shared` module to make an
  extraction compile.
- Trace every writer of externally owned state affected by a backend
  extraction. Routes, caches, databases, file watchers, and optimistic events
  must not become alternate writers for that state.
- Keep path handling rooted and canonicalized.
- Do not allow path escape through symlinks or traversal.
- Return clear JSON errors for unsupported files and operations.
- Treat external tools and services as integration boundaries.
- Avoid mutation unless the feature explicitly asks for it.
- Shape responses for review surfaces instead of exposing raw implementation
  details by default.

## Rust Module Boundaries

Apply the common [Source Module Ownership](policy.md#source-module-ownership)
rules when a Rust implementation expands beyond one file.

- `name.rs` and the modules it privately owns beneath `name/` form one ownership
  boundary. Implementation private to that boundary belongs beneath `name/`,
  not beside `name.rs` in its parent's namespace.
- Keep owner-private child module declarations private and give their items the
  narrowest visibility required by the owning module. Do not widen visibility
  to make an extracted implementation appear shared.

## Rust Names And Paths

Make ordinary Rust names read as the vocabulary of the file that uses them.

- Import types, traits, constants, and enum variants used as ordinary file
  vocabulary through the nearest appropriate `use` declaration. Do not repeat
  `crate::...` or `super::...` in signatures, constructors, matches, or call
  sites merely to avoid adding an import.
- Keep a name module-qualified only when the qualifier carries meaning needed
  in that flow, such as distinguishing colliding protocol and shared-model
  types or making an operation's owner clear. Use the shortest owner path that
  preserves that distinction; do not spell unrelated module ancestry.
- Apply an intentional qualification consistently within the flow where the
  distinction matters. If its reason is not evident from the surrounding code,
  import the item or name the distinction explicitly rather than leave the
  reviewer to infer it.
- Keep imports in the narrowest scope that consumes them. Test-only imports
  belong inside the inline test module.

## Rust Unsafe Code

Do not add or expand `unsafe`, including tests, without first demonstrating
necessity and obtaining explicit user approval. Existing use grants no further
permission.

Only approved case: terminal PTY startup
([`pre_exec`](../../caffold/src/app/terminal/shell/pty.rs)) and its isolated
SIGCHLD regression test ([`raise`](../../caffold/src/app/terminal/shell.rs)).

## Agent Integration Review

Caffold preserves each supported agent's native harness behind the shared Task
surface. Review an agent change against the ownership described in
[Agent Runtimes](../architecture/agent-runtimes.md), not against an assumed
provider-neutral protocol.

- Organize native behavior by provider. Keep changes to how one provider
  fulfills an existing Task contract in its driver and tests. Reject shared
  modules that implement one operation separately for several providers.
- Keep provider protocols, payloads, models, permission details, readiness,
  and process behavior inside `caffold/src/agent/<provider>/` and its owning
  entry point. Task and frontend code should consume Caffold conversation and
  operation types rather than branch on raw provider messages.
- Before sharing logic beyond dispatch, identify the rule that must hold for
  every participating provider. Allow minor duplication to keep independent
  decisions local. For example, Caffold verifies and transfers ownership of
  a managed worktree. Each driver decides how to release its native session.
- Add a shared agent type or driver operation only when the product consumes a
  stable meaning that the participating drivers can implement honestly. Do
  not move a provider feature into shared vocabulary merely to make two APIs
  look alike.
- When a new provider fits the existing Task contract, limit shared changes
  to registration, dispatch, and capability decisions.
- When a layer repeats the provider list in a type, `match`, or constructor,
  identify the decision or state that requires it to distinguish providers.
  Forwarding dependencies alone does not justify repeating the list.
- Keep the driver set closed and exhaustive. An unsupported capability needs
  an explicit decision at the match site; it must not inherit another
  provider's default or disappear behind a catch-all branch.
- Preserve source-of-truth ownership. Do not copy an agent transcript, infer
  live status from browser state, or turn Caffold persistence into an
  alternate writer for agent-owned conversation state.
- Keep process-survival infrastructure narrow. A runner or proxy may own the
  lifetime and transport needed across backend replacement, but protocol
  parsing, account policy, approvals, and Task behavior stay with the driver.
- Treat a Task's recorded provider as immutable. Conversation identifiers,
  cwd behavior, history, permissions, and recovery are not interchangeable
  across agents even when their rendered turns look similar.

Protocol fixtures and deterministic integration tests must cover translation,
unknown optional events, malformed load-bearing fields, approvals, and
recovery. Changes to installation checks, authentication, live process
survival, or real provider compatibility also require the corresponding
ignored live suite before release; a stand-in transport cannot establish
those external contracts.

## Rust Test And Coverage Ownership

Rust unit tests should follow the implementation owner closely enough that a
reader can understand the behavior, its private state, and its regression
coverage in one place.

- Put tests for private functions, schemas, queries, conversions, and error
  paths in an inline `#[cfg(test)] mod tests` in the implementation file that
  owns that behavior.
- Keep each unit test focused on one behavior. Order tests as those behaviors
  appear in the implementation. For cases of the same behavior, follow the
  order of its branches.
- Do not use file-backed unit-test modules: no `#[cfg(test)] mod tests;`
  declarations, `caffold/src/**/tests.rs` files, or `caffold/src/**/tests/`
  hierarchies.
- If an inline test module makes its production file expose unrelated
  responsibilities, split the production implementation into coherent owners
  before colocating their tests. Do not use an external unit-test hierarchy to
  hide an oversized production owner.
- Do not widen a production API solely for test access.

If Rust integration tests are introduced, place them under the crate's own
`caffold/tests/` directory only when they exercise a real public crate, HTTP,
process, storage-backend, restart, or application boundary. Keep each behavior
scenario and its assertions visible in the owning test crate so the public
contract reads as executable documentation. Shared support may provide reusable
setup, fixtures, or transport helpers, but must not own behavior or assertions.
Size, asynchronous execution, or helper count alone does not make a test an
integration test.

Coverage is review evidence, not an ownership model or a reason to obscure a
test.

- Run focused tests first, then measure the affected production files with
  `cargo llvm-cov`. Report which production paths were measured and inspect
  their missing lines; do not improve a number by counting test or support
  code as product coverage.
- Add behavior-focused cases for valid uncovered paths. Do not expose private
  production APIs, add opaque helpers, combine unrelated scenarios, or rewrite
  readable assertions only to satisfy a percentage.
- Treat a high line-coverage number as incomplete evidence. Boundary failures,
  storage replacement, restart recovery, and browser/API integration still
  require tests at their actual boundary.
- Do not introduce a repository-wide coverage threshold until the command,
  exclusions, and supported integration environment are reproducible. A
  threshold must follow stable measurement and owner-aligned tests, not define
  them retroactively.

## Storage Ownership

Keep storage modules aligned with physical persistence ownership.

- Outside immutable schema/migration code and shared store infrastructure, a
  `task_store` implementation module must correspond one-to-one with a physical
  application table. Do not add feature-named store modules for projections or
  workflows that combine tables.
- A table owner may enforce invariants across multiple rows of its own table,
  including dense ordering and lifecycle compaction.
- The application owner must compose cross-table reads and writes through the
  store's scoped read or transaction boundary. Keep response projection and
  external-service orchestration in that application owner, not in the store.
- A route handler may own a one-off composition. Repeated application behavior
  may move to a narrowly named application module, but not to a storage facade
  merely because it needs the same lock or transaction.

## Storage Migration Review

Caffold upgrades a Task store from schema v5 onward: v5 is the oldest supported
start version. Treat every released storage schema from that version on, and
every transition between them, as an immutable historical contract. Schema
snapshots and transitions below the supported start version are not kept.

- Migration orchestration owns version detection, refusal of unsupported
  versions, ordered execution, staged replacement, final validation, and
  publication. A version transition owns only its fixed input and output
  versions.
- Keep each historical schema snapshot and transition independent from mutable
  application table definitions, row types, creation functions, and validators.
  Small duplicated definitions are intentional when they preserve that
  boundary.
- Adding schema version `N + 1` should add a new version snapshot and an
  `N`-to-`N + 1` transition. Update latest-version orchestration, fresh schema
  initialization, and end-to-end coverage without modifying older snapshots or
  transitions.
- Treat an older migration file changed by a new schema version as a review
  warning. Require a specific compatibility reason and regression coverage for
  any exception, such as correcting an actual historical migration defect or
  adapting mechanically to a compiler or dependency API change.
- Shared transaction, reporting, and temporary-file lifecycle helpers may be
  reused because they do not define a schema or data-conversion contract.
- With GlueSQL 0.21.0 (`gluesql-redb-storage` 0.21.0) and redb 2.6.3 in
  `Cargo.lock`, redb can skip checksum finalization if a transaction writes
  rows and renames the same table ([redb #1126](https://github.com/cberner/redb/pull/1126)).
  Commit the copied rows before renaming the table, as in v29 to v30. This
  intermediate commit stays private because only the validated staged copy
  replaces the original. When Caffold changes GlueSQL or redb, recheck the
  locked versions and retest the single-transaction sequence. Update the
  affected versions or remove the restriction once the fix is verified.
  For regression checks, migrate enough synthetic rows to span multiple
  pages, close the temporary database cleanly, and require the locked redb's
  `check_integrity()` to return `Ok(true)`.
- A transition reads and writes only the store it is given. It does not start,
  ask, or wait on an agent, app-server, runner, network service, or any file
  outside the store. A value an agent would decide is derived from the store's
  own columns by a fixed rule, or left for the agent's adapter to settle after
  startup.

Review every migration with exact input-version, output-version, data
preservation, wrong-version rollback, migration-history, and supported
start-version coverage, including the refusal of each version below the
supported start version. Verify that the refusal message explains the reason
and identifies a release that can upgrade the store. Replacement migrations
must also prove that intermediate and final-validation failures preserve the
original database and remove staged state.

## Backend Verification

For narrow backend changes:

- run Rust unit tests that cover the changed boundary
- run formatting and clippy checks when Rust code changes
- test storage replacement, restart recovery, and external-tool behavior at
  their actual integration boundary when the change affects them
