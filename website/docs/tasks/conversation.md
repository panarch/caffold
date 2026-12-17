# Follow a conversation

A Task's **Conversation** shows the agent's conversation as it happens: your
prompts, the agent's messages, the work it does, and the approvals it asks
for.

![A finished Task: the prompt, the agent's answer, and its plan above the Composer](../assets/screenshots/task-conversation-light-desktop.webp#only-light)
![A finished Task: the prompt, the agent's answer, and its plan above the Composer](../assets/screenshots/task-conversation-dark-desktop.webp#only-dark)

## What the conversation shows

- **Your prompts**, as you sent them, with their
  [attached files](start-a-task.md#attach-files).
- **The agent's messages**, formatted as Markdown. While a turn runs, its
  progress messages appear as they arrive.
- **The work**: commands with their output, changed files, reasoning
  summaries, and tool calls. When a turn finishes, its work folds into one
  **Worked for** line with the number of updates; choose it to unfold the work.
- **Approval requests** and how each was answered. See
  [Approvals](approvals.md).
- **How each turn ended**: completed, interrupted, or failed, with the error
  the agent reported.
- **Acknowledged notices**: when another Task's notice, an agent's message, or
  a schedule needed nothing from you, the agent answers `[ACK]` and the turn
  folds into one line with the kind of message that started it and its time.
  Choose the line to unfold the turn.

![The same turn with its work unfolded: a progress message, the test command, and the changed files](../assets/screenshots/task-work-details-light-desktop.webp#only-light)
![The same turn with its work unfolded: a progress message, the test command, and the changed files](../assets/screenshots/task-work-details-dark-desktop.webp#only-dark)

**View output** opens a command's full output when available. **View details**
on a tool call shows what the agent passed the tool and what came back.

## View an image

To see a screenshot in an answer, ask the agent to save it in the workspace
and include it as a Markdown image. Caffold shows a description for an
external image or a file it cannot open. Choose a picture to enlarge it.
If the agent made the picture a link, choosing it follows the link.

## Read a diagram

A Mermaid code block in the agent's answer has a **Preview Mermaid** button.
Choose it to open the diagram in a dialog, and scroll the dialog to read a large
diagram. **Copy code** on the block copies the Mermaid source.

If the diagram cannot be drawn, the dialog shows why, with the source. Choose
**Retry** to try again.

## Copy a message

Every message in the conversation, yours and the agent's, has a **Copy
message** button beside its time. It copies the agent's messages as Markdown
and your prompts as you sent them.

## Use the agent's commands

In a Claude Code or Grok Task, type `/` at the start of the Composer to pick
one of the agent's commands. Caffold puts the command in the Composer; send it
like any message.

## Earlier history

Scroll to the top of the conversation, or choose **Load older messages**, to
load earlier turns.

## Coming back to a Task

The Task list shows where each Task stands:

- a spinner while a turn is running;
- an alert when the Task is waiting for your approval, a question mark when it
  is waiting for your answer, and a warning when its turn failed;
- a dashed circle when its turn has finished but the agent still has work
  running in the background;
- a dot when a turn finished since you last opened the Task;
- otherwise, how long ago its last turn finished.

To be told when a turn ends or an approval is waiting, turn on
[Notifications](../get-started/notifications.md).
