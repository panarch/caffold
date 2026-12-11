# Start a Task

A Task is one piece of work given to one agent. You start it with a directory,
a model, and a first prompt.

![New Task with the model menu open: the agents under Provider, Codex's models, and the reasoning level and speed](../assets/screenshots/new-task-model-picker-light-desktop.webp#only-light)
![New Task with the model menu open: the agents under Provider, Codex's models, and the reasoning level and speed](../assets/screenshots/new-task-model-picker-dark-desktop.webp#only-dark)

## Start from New Task

1. Open **Task list actions** (☰) at the top of the Task list and choose
   **New Task**.
2. Check the directory above the prompt; the Task works there. To change it,
   select the directory and choose a folder from the list, or choose the pencil
   button, type or paste a path, and press Enter.
3. Open the model menu, which shows the current model. Under **Provider**,
   which lists the agents [installed on the host](../get-started/agents.md),
   choose the agent, then choose one of its models under **Model**. When the
   model offers them, the same menu also sets the **Reasoning level** and
   **Speed**.
4. Choose an approval mode from the button beside it. See
   [Approvals](approvals.md).
5. Write the prompt and send it. You can [attach files](#attach-files) to it,
   or [dictate it](../voice-input.md).

The Task opens right away and your prompt appears immediately in the
conversation. Near the end of the first turn,
the agent names the Task after what you asked for. To rename it later, ask the
agent, for example `Rename this task to Dark theme`.

## Attach files

Every Composer takes files: New Task, a Task's next prompt, and a prompt you
send into a running turn. Attach up to ten files of up
to 5 GB each:

- choose **Attach files**, the paper clip, and pick them;
- paste files or screenshots into the prompt; or
- drop them on the Composer.

Folders cannot be attached. A picture shows as a thumbnail you can choose to
see larger, and any other file by its name; the X on each takes it out.

![New Task with a pasted screenshot and an attached log](../assets/screenshots/composer-attachments-light-desktop.webp#only-light)
![New Task with a pasted screenshot and an attached log](../assets/screenshots/composer-attachments-dark-desktop.webp#only-dark)

Sending uploads the files to the host one at a time, into a folder of their own
under `.caffold/uploads/` in the Task's working directory, and upload progress
appears in the message. **Cancel upload** stops it and returns the prompt
to the Composer; during a running turn, that button is **Stop current turn** and
also stops the turn.

Once the files are up, the prompt reaches the agent with an **Attached files**
list of their paths, which the agent reads and the conversation shows.

![The sent prompt with its screenshot and its Attached files list](../assets/screenshots/conversation-attachments-light-desktop.webp#only-light)
![The sent prompt with its screenshot and its Attached files list](../assets/screenshots/conversation-attachments-dark-desktop.webp#only-dark)

A PNG, JPEG, GIF, WebP, or AVIF picture of up to 10 MB also reaches the agent
as an image; whether the agent reads it depends on the model you chose. Any
other file reaches the agent through its path.

Files the agent received stay in the working directory. Caffold keeps them out
of Git, so they do not show in [Working Tree](../review/changes.md), and
[archiving](archive-and-delete.md#archive) a Task in a Caffold worktree removes
them with the worktree.

## The model chooses the agent

Every model belongs to one agent: Codex, Claude Code, Grok, Antigravity, or GitHub Copilot. The model you
choose for a new Task decides which agent runs it, and the Task keeps that
agent for its whole life. To continue the same files with another agent, open
the model picker, choose that agent, then its **Continue with** button; see
[Worktrees](worktrees.md#continue-with-another-agent).

Between turns you can still change the model, among the same agent's models,
and the reasoning level and speed the model offers. Whether the approval mode
can change depends on the agent; see [Approval modes](approvals.md#approval-modes).

## Other ways to start a Task

- **From a Section.** Choose **New Task** (+) on a Section in the Task list to
  start a Task in its directory with the choices last used there. See
  [Sections](sections.md).
- **From GitHub.** An Issue or a Pull Request can start a Task that prepares its
  own worktree. See [GitHub](../review/github.md).
- **From an existing conversation.** Fork a conversation into a new Task. See
  [Fork a conversation](fork.md).
- **From another Task.** Describe the work you'd like to hand off. Your agent
  can find a related Task and send it your request, or start a new Task if
  needed. You can ask for the result in the same conversation.
