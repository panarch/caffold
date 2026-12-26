# caffold-runner

**This crate does not parse what it carries.** It supervises agent child
processes and moves newline-delimited JSON between them and one client. It
never interprets a frame, never inspects the arguments it spawns, and never
learns a Caffold product concept. Everything it would need to understand in
order to be useful — turns, approvals, models, sessions as the product means
them — belongs to the backend driver above it.

The runner outlives the Caffold backend, so it is the piece that must keep
working across a backend release. Its surface stays small and stable because it
does not depend on the shape of the traffic.

## Why it exists

Codex gives Caffold a persistent app-server daemon, so a Codex turn survives a
backend restart. Claude Code has no equivalent: its programmatic interface is a
child process the host owns over stdio, and a turn ends when that host does.

The runner keeps the same child across backend replacements. A client
can reconnect, consume output produced in its absence, and reconcile pending
work with the agent. Replacing the runner itself ends its children. See the
[Claude lifecycle](../../docs/architecture/agent-runtimes.md#claude-lifecycle)
for the automatic upgrade boundary.

## Shape

```text
driver or CLI   — owns its input and checkpoint
   |  unix socket, newline-delimited JSON
runner          — process supervision and bounded output journal
   |  stdio
agent child
```

One child per session and one subscribed client per runner. The default
instance uses the data directory beside the database, so an installed
application, a development server, and a test run each get their own. A caller
can select a separate instance with `--socket <directory>/runner.sock`; that
directory also owns its child records. Instances need separate directories as
well as distinct socket names. The subscription is a single connection: every
attached session delivers its output down it, each event naming its session, and a second client
asking to subscribe is refused while the first still reads. That one connection
is what "the backend" means to the runner, which is what its lifecycle rules
are stated against.

The runner starts in its own process group so a signal sent to Caffold does not
take it along. Its default socket remains `<data-dir>/claude-runner.sock` so
renaming the executable preserves existing Claude sessions. The backend checks
the operating system's Unix-socket path limit before starting it and reports
the path, measured byte length, limit, and corrective action when the configured
data directory is too deep.

The runner ends itself after ten minutes with no subscriber (`daemon run
--idle-timeout`, in seconds; zero disables it). It outlives the backend on
purpose, so a backend that dies without ceremony cannot say so — going
unsubscribed that long is the signal, and the runner leaves by the same door a
deliberate stop uses: children closed, the book of children emptied, the
socket removed. A backend that reattaches before expiry resets the timer. The backend's `/api/claude/restart` and `/api/antigravity/restart`
stop their respective instance and start a fresh one on the installed binary.

A runner that starts owns nothing from before. Shutting down ends the children
it supervises, but a runner killed outright runs no shutdown code, and its
children would go on with the pipes to them gone — unreachable, and still
writing to conversations the next runner would report as having no session. So
each child is written down as it starts, and a runner ends whatever the last one
left before it answers anything. The previous runner's death has already
closed stdin: startup gives all surviving children one concurrent two-second
EOF cleanup window, then rechecks their process birth identities before
forcing exit. This lets native writers finish without interpreting their
protocol or tracking a process tree.

The payload retains its original JSON. Each journal entry also carries the
session ID, child incarnation and output sequence.

## Using it

Choose a directory for this instance. The following commands use the current
directory for the child and a separate temporary directory for its runner.

```sh
dir=$(mktemp -d)
caffold-runner daemon start --data-dir "$dir"
caffold-runner session create --data-dir "$dir" --session example --cwd "$PWD" -- /bin/cat
caffold-runner attach --data-dir "$dir" --session example
```

Type a line of JSON, such as `{"hello":1}`, to see it in a frame event.
Interrupt `attach` to disconnect. Use `session list`, `session close --session
example`, and `daemon stop` with the same `--data-dir "$dir"` to inspect and
clean up the instance.

`session create` starts journaling without claiming the subscription. With a
command after `--`, `attach` reserves the subscription before spawning. Without
a command it joins an existing session. A second subscriber is refused.
Creation reuses a session of the same name. After a child exits, consume its
remaining output and explicitly close it before reusing the name.

The CLI prints event envelopes, including live stderr diagnostics and the
child's exit code. It acknowledges output after flushing stdout. Disconnecting
between those steps can print the same incarnation and sequence again. A
terminal can attach only to sessions with the CLI's checkpoint format.
This check prevents accidental mixing of drivers on one socket. It does
not authenticate the local user. Stopping a shared daemon ends all its
children.

The backend locates `caffold-runner` beside its own executable. Set
`CAFFOLD_RUNNER` to use a different executable during development. A dedicated
instance can be addressed with `caffold-runner daemon status --socket
/path/to/instance/runner.sock`; it uses its own child-record directory and
does not replace the default Claude instance.

## Output recovery

The CLI and application drivers use a common socket protocol. Direct socket
clients should check `daemon_status` for `protocol_version: 2` and
`recovery_version: 1`. Rust clients use `Client::request` and
`Client::next_event` on the same connection. Events received while waiting
for an answer are delivered first. A mismatched CLI and daemon must be
updated together before creating or attaching sessions.

A recoverable child has one incarnation and a bounded journal of encoded
stdout frames, each with a monotonically increasing sequence. Unacknowledged
frames remain there while connected as well as while disconnected. The driver
supplies an opaque checkpoint string and the output prefix it applied. The
runner replaces them atomically and releases only that prefix. It never parses
the checkpoint or stores a transcript on disk. Stderr stays diagnostic and is
not journaled.

`session_create_recoverable` accepts an opaque `initial_state` only for a
new child. With `attach: false` it returns session information without
subscribing. Otherwise it creates and attaches. `session_attach_recovery`
requires the incarnation listed by the existing session. Both attached forms return a
snapshot with the checkpoint, acknowledged sequence, fixed replay fence, and a
new subscriber lease. Replay begins after that reply. A `replay_fence` event
ends the fixed prefix. `session_replay_live` accepts the checkpoint through
that exact fence before later output and new input may flow. Repeated
disconnects resume from the last accepted checkpoint. Old connection/lease,
different incarnation, regressing acknowledgement, and output not delivered
cannot mutate the state.

`session_send_recovery` reserves stdin capacity, replaces the checkpoint and
enqueues one raw frame in a single acceptance boundary. Its success means
enqueue only. A full queue refuses both the frame and the
checkpoint. A later pipe-write failure is a journaled `transport_error`. A
client whose send receipt was lost must recover from the checkpoint.
Do not automatically resend the frame.

The default journal limit is 64 MiB of encoded bytes per child and the maximum
checkpoint is 16 MiB. A caller may lower those limits when creating the child.
The stdout reader stops at capacity until acknowledgement frees space. An
individual encoded frame that cannot fit, invalid stdout, or a read failure
produces an explicit transport error. Natural exit drains stdout before adding
`exit`, and the exited session retains unacknowledged output until explicitly
closed. It is not replaced by a create request. Closing, stopping, the existing
no-subscriber timeout, or replacing the runner discards this memory.
An explicit close retains the session and child record if it cannot confirm
completion, so the caller can retry with the same cleanup reference.

## Tests

`cargo test -p caffold-runner` runs everything the runner is responsible
for against a stand-in agent, including survival across a client disconnect,
reattachment, exit reporting, the refusals, and a runner killed outright leaving
nothing behind. It also checks recoverable snapshot/replay/live boundaries,
lost receipts, repeated disconnects, tiny byte budgets, pipe-write failure,
output before Exit, and a new incarnation after runner replacement. It spends
no model usage and is deterministic.

One assumption cannot be checked that way — whether Claude itself still honours
a client that left and came back. That is opt-in, needs an authenticated CLI,
and spends model usage:

```sh
cargo test -p caffold-runner --test live -- --ignored
```
