# Worktrees

A Task can move into a Git worktree of its own, so that its changes stay apart
from your main checkout and from other Tasks. Nothing moves automatically; you
ask the agent when separation is useful, and the same Task and conversation
continue in the worktree.

## Move a Task into a worktree

To prepare a worktree and use it in one request, ask the agent in the Task.

```{ .text .cf-prompt }
Move this task into its own worktree, then write a plan there.
```

The agent prepares the worktree and Caffold starts the requested follow-up
in the same Task. If you want to choose what to do later, ask only for
preparation.

```{ .text .cf-prompt }
Move this task into its own worktree.
```

Your next prompt then runs in the worktree. New Task shows this preparation
flow as a guide. If the Task's [terminal](terminal.md) was open, it closes
when the worktree is ready. The next terminal opens in the worktree.

![New Task with the worktree guide, and branch icons on the Tasks that run in worktrees](../assets/screenshots/new-task-light-desktop.webp#only-light)
![New Task with the worktree guide, and branch icons on the Tasks that run in worktrees](../assets/screenshots/new-task-dark-desktop.webp#only-dark)

In the Task list, a branch icon marks a Task that runs in a worktree Caffold
prepared. Caffold keeps these worktrees under `worktrees/` in its
[data folder](../reference/data-and-privacy.md#where-data-is-stored).

## Bring your uncommitted changes

By default, staged, unstaged, and untracked changes stay in your checkout. To
take them along, say so:

```{ .text .cf-prompt }
Move this task and my current changes into an isolated worktree.
```

Ignored files and build output stay where they are. An unfinished merge or
rebase, or changes inside a submodule, stop the move instead.

## Which branch the worktree uses

- If the checkout is on a branch other than the default one and has no
  changes, that branch moves to the worktree, and the checkout switches to the
  default branch.
- If the checkout is on the default branch or on a detached commit, the
  worktree gets a new branch named `caffold/<task-name>-<id>`, unless you ask
  for a name.
- A branch with uncommitted changes can move only together with those changes,
  because Git cannot check out one branch in two places. Ask to bring the
  changes, or commit them first.

## Continue with another agent

Continuing with another agent starts a new Task, run by that agent, on the
same files. The new Task reads the previous one's history and the current
files, summarizes where the work stands, and waits for your next request; the
previous agent is not asked for a summary.

1. Open the model picker beside the follow-up prompt and select another agent,
   such as **Claude**.
2. Choose **Continue with Claude**, review the model and its options in the
   dialog, and continue.

![Choose another agent from the model picker](../assets/screenshots/task-handoff-picker-light-desktop.webp#only-light)
![Choose another agent from the model picker](../assets/screenshots/task-handoff-picker-dark-desktop.webp#only-dark)

![Continue with another agent](../assets/screenshots/task-handoff-light-desktop.webp#only-light)
![Continue with another agent](../assets/screenshots/task-handoff-dark-desktop.webp#only-dark)

A worktree Caffold prepared moves to the new Task with its uncommitted changes
and build output, and the previous Task stays in Active so you can read its
conversation; its notice links to the new Task. In an ordinary directory or a
worktree Caffold did not prepare, both Tasks remain usable.

Creating the Task and receiving its summary are separate steps. If creation
succeeds but opening fails, use **Open created Task**. If the connection ends
without a result, check the Task list before trying again.

## Clean up

Archiving a Task removes the worktree Caffold prepared for it and keeps its
branch; see [Archive, restore, and delete](archive-and-delete.md). Caffold
never removes a worktree it did not prepare, and never deletes a branch.

If removal fails and leaves the worktree unusable, its Task can show
**Delete task** instead of Retry. See
[Delete a broken worktree Task](archive-and-delete.md#delete-a-broken-worktree-task)
for the permanent deletion dialog and what it removes.
