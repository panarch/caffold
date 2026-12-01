# Sections

The Task list groups your Tasks into Sections. A Section is a directory: the
first Task you start in a directory creates its Section, and later Tasks there
join it. A Section is listed for as long as it has active Tasks.

A Section whose directory is a Git repository shows a repository icon. Tasks
that move into a [worktree](worktrees.md) stay in their repository's Section,
marked with a branch icon.

## Open a Section

Choose **New Task** (+) at the end of a Section's row to open it. An open
Section offers, for its directory:

- **New Task**, which starts a Task there with the model, reasoning level,
  speed, and approval mode of the last turn started in that Section.
- For a repository, **Working Tree**, **Branch**, **Git**, and **GitHub**, which
  show the repository itself without opening a Task. See
  [Review changes](../review/changes.md). Outside a repository, **Review**
  shows the directory's files.
- A [terminal](terminal.md) in the Section's directory, from the last button
  in the header.
- **Existing conversations**, which forks a Codex, Claude Code, Grok, or GitHub Copilot
  conversation into the Section. See [Fork a conversation](fork.md).

![A Section opened: New Task in its directory, existing conversations, and its GitHub repository](../assets/screenshots/section-detail-light-desktop.png#only-light)
![A Section opened: New Task in its directory, existing conversations, and its GitHub repository](../assets/screenshots/section-detail-dark-desktop.png#only-dark)

## Fold a Section

Select a Section's name to fold its Tasks away, and select it again to show
them; **Pinned** folds the same way. A folded Section still shows how its
Tasks are doing, and each browser remembers what you folded.

## Pin a Task

Open the Task, choose **Task details** at its top right, and choose
**Pin task**. The Task moves to **Pinned** at the top of the Task list and to
the top of the [Task Switcher](../keyboard.md#switch-tasks-t). Choose
**Unpin task** to return it to the top of its Section. Archiving a Task unpins
it.

A Section whose Tasks are all pinned stays in the list, so you can still open
it.

## Reorder

Open **Task list actions** (☰) at the top of the Task list and choose
**Reorder Tasks** to move Tasks within their Sections or **Reorder Sections**
to move whole Sections. Drag the rows into the order you want; press
<kbd>Esc</kbd> or choose the button again to finish.
Pinned Tasks move among themselves, and Pinned stays at the top. The order is
kept on the host, so every screen shows the same list.

The [Task Switcher](../keyboard.md#switch-tasks-t) lists the same
Tasks, pinned ones first, in its own order, without changing this one.
