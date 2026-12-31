# Vision

Caffold started with a fairly personal observation: I had stopped typing much
code. A coding agent was doing more of that work, but I was reading more code
than before, checking diffs and test results, deciding whether the result made
sense, and explaining what should happen next.

That was a good change—I could get more work done—but the part that still
needed me was tied to the same terminal and desk. When foldable phones became
wide enough to read a meaningful diff, it seemed reasonable to ask whether the
rest of the loop could travel with me too.

The first useful piece was a code and diff viewer. It was meant for a phone,
but it was also more comfortable than expected on a desktop. From there the
scope became clearer: a viewer alone was not enough. To do real work, the same
place also needed the agent conversation, approvals, command results, Task
state, and a way to give the next instruction.

I initially expected this could be a lightweight companion to an existing
agent client. In practice, a live coding-agent session is not something
independent clients can casually share. Caffold therefore keeps its own Task
surface connected to each supported agent's programmatic runtime on one
trusted host. It does not pretend that the work itself has moved onto the
phone.

## The basic idea

My Mac or Linux host runs Caffold, the selected coding agent, and Git.
I can open the same Task in a registered browser or installed PWA on
another device and pick up where I left off.

```text
ask for work
    -> see what the agent is doing
    -> inspect the code, diff, commands, and tests
    -> approve, interrupt, or give the next instruction
    -> inspect again
```

Sometimes the work spans several Tasks. I can discuss a feature with a Bot,
ask it to delegate implementation and review to different agents, and follow
both Tasks on the workspace board. When a Bot reports that the work is ready,
I can open the linked Task and read the actual diff.

Git remains the source of truth for code. Each agent owns its conversation
and execution. Caffold connects that evidence to the work I asked for.

## The model and harness belong together

A coding agent is not just a model endpoint. Its harness decides which tools
exist, how context is gathered, how permissions are requested, how a turn is
steered or interrupted, how sessions survive, and how new capabilities reach
the user. That behavior is a material part of the agent.

Caffold connects to each supported harness through its own driver. For
example, Codex keeps threads in its app-server, while Claude Code writes
its own transcripts. The driver knows how to reopen the conversation and
how to ask the running agent what still needs attention.

The interface shares only concepts that have a stable Caffold meaning—Task,
Conversation, turn, activity, approval, and review context. Agent-specific
models, modes, tools, wire messages, readiness, and process behavior stay with
the agent-specific driver. A new feature should reach the product at its native
fidelity first; portability is useful only when it preserves what the feature
means.

This is why multi-agent support is not a runtime plugin API or a promise that
every agent behaves identically. It is a way to give more than one first-class
harness the same review-centered workspace without reducing either one to a
common protocol's smallest subset. The implemented boundary is described in
[Agent runtimes](../architecture/agent-runtimes.md).

## What Caffold should make easier

- Begin in an ordinary checkout without setup ceremony.
- Choose the native agent that fits the work when a Task begins.
- Leave a longer Task running and return without reconstructing its context.
- Read the actual changes instead of relying only on an assistant's summary.
- Use the same workflow on a desktop, foldable, tablet, or phone instead of a
  separate reduced companion surface.
- Give direction by text, images, or voice.
- Create an isolated worktree when separation is useful, without making it a
  prerequisite for every Task.

The browser is a practical choice here. It gives Caffold one responsive
interface across devices and lets each device install that interface as a PWA.
The layout can adapt without changing the kind of work available: desktop,
foldable, and tablet are first-class ways to use the whole workspace. A phone
shows less at once, but it stays connected to the same Task and workflow rather
than becoming a separate lightweight product.

Caffold is self-hosted. The developer controls the machine that runs the
agents, holds the repositories, and uses their credentials. Registering
another browser gives that same person another way to direct the work.

## What should stay true as it grows

Bots can delegate work, follow Tasks, and act on a schedule while the
browser is closed. The developer can inspect those instructions, review
the results, and redirect the work. Each Task stays with one agent.
[Continuing with another agent](workflows.md#continue-with-another-agent)
opens a separate Task with access to the earlier history.

Direct controls belong in Caffold when they make a repeated review step
clearer or safer. For example, I can use the shell in a Task or Section to
check a result myself, leave it running, and return from another device.
Specialized editing and repository operations can stay with the selected
agent and my existing tools.

Every action Caffold offers works from the keyboard. A control only a pointer
can reach is a defect to fix, not an exception to document. The keyboard is one
complete way to work rather than a required one: touch and voice reach the
same Task on screens without a keyboard.

The aim stays concrete: let the user's machine keep doing the mechanical part
while the developer can read, decide, and continue the work from whichever
screen is at hand.
