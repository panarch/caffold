# How Caffold works

Caffold runs on one computer, the *Caffold host*: the Mac or Linux machine that
has your coding agents, Git, and your repositories. You use it from a browser,
on the host or on your other devices.

```text
       browser or installed app
  (desktop, foldable, tablet, phone)
                   |
       local address or private
        Tailscale HTTPS address
                   |
       Caffold server on the host
                   |
  +----------+-----+----+----------+
  |          |          |          |
Codex · Claude Code · Grok · Antigravity · GitHub Copilot · Muse Code
                   |
      Git checkouts and worktrees
```

## One host does the work

On a Mac, **Caffold Server** is a menu-bar app that keeps the Caffold server
running; on Linux, the systemd user service `caffold.service` does. The agents
run on the host, their commands run there, and your repositories and
credentials stay there.

## Every screen is a window

The Caffold interface is a web app that the host serves:

- on the host itself, open `http://127.0.0.1:5178`;
- on another desktop, tablet, or phone, open the private HTTPS address that
  Tailscale provides. See [Use other devices](other-devices.md).

Every window shows the same Tasks, and closing one never stops the work: a turn
keeps running on the host. To use Caffold from another device, the host has to
stay awake and reachable, with Caffold running.

## A Task is one piece of work

A Task holds one agent conversation together with the directory it works in,
usually a Git repository. The model you choose when you start a Task
determines which agent runs it. The Task keeps that agent.

You write to the agent in the **Composer**, the prompt box at the bottom of the
Task. A **turn** is one stretch of the agent's work: it starts when you send a
prompt and ends when the agent answers.

## Coordinate work across projects

Open **Bots** and start a conversation without choosing a project folder.
For example, ask "Find the Task that checks CLI releases. Ask it what changed
and have it report back here." You can also ask the Bot to start a Task in a
project. Open **Tasks** to follow that work directly.

You can ask a Bot to create another Bot. To give it work right away, include
the first request. For example, “Create a Bot for release checks and ask it
to find the Tasks tracking CLI updates.” Otherwise, open the new Bot in
**Bots** when you're ready to send its first message.

To keep following a Task, tell the Bot "Subscribe to the CLI release Task
and let me know when it needs my attention." Caffold tells the Bot when a
turn finishes or fails, even if you continue the work directly in the Task.
Check **Subscribed Tasks** in the Bot header to see what it follows.
Ask the Bot to stop following a Task when you're done. Archiving a Task ends
all subscriptions. If you restore it, ask the Bot to subscribe again.

Ask the Bot "Check for CLI releases every Monday at 9 am in Seoul and
notify me if anything changed." To change or cancel the schedule, ask
the Bot in the same conversation. To check what you asked for before a
change, open **Automation**, select the schedule and follow **Previous
version**. This also works before the first run. Older schedules without
a recorded replacement link have no version controls.

Ask the Bot “Put the release checks we discussed on the board and show
what needs to happen before we publish.” Open **Board** and use the
floating conversation to ask for changes. Try “Group the mobile checks
in a box and send me the link.” You can include lists and other boxes.
An empty list keeps the box visible. If nothing inside is visible, the
link shows the box in **Labels, boxes and lists**.

For a longer queue, try “Put the checks in a list in review order.”
Select **View all** at the bottom to read the full list at normal size.
When reopening an issue, tell the Bot where to put it.

You can ask the Bot to connect a list to a box or an individual issue.
A connection stays on the board even when its arrow is hidden, such as
between joined lists or when an issue moves into a list. If a move would connect a box or list
to something inside it, ask the Bot to remove that connection as part of
the move.

Linking a Task to an issue
leaves its subscription unchanged. To stop a linked schedule, ask the
Bot to cancel it even if the issue is closed.

If you want a file handy later, ask the Bot to put it in **Files**. For
example, attach a ticket and say "Keep this PDF in Files under Tickets."
At the entrance, open that Bot, choose **Files**, and tap the ticket to
preview it. Uploading a file alone does not put it there. If you need the
original to stay at its old location, ask the Bot to make a copy.

Bots share memory in [Notes](../notes/index.md). They can add, edit, merge
and delete content in **any top-level folder named Bots**, including folders
you created before using a Bot. Keep other notes outside those folders.
You can read and correct what Bots remember there.

Continuing with another agent creates a new Bot that summarizes the conversation
and waits for your instructions. Replies to earlier requests still go to the
original Bot, which keeps its board, subscriptions and schedules. Deleting a
Bot removes its board, subscriptions, schedules, run history, conversation,
attachments and Files. Shared Notes and the Tasks it started stay on the host.

## Ask the agent to make changes

Caffold shows you the conversation as it happens, brings you the agent's
approval requests, and keeps the files, the diff, and the Git history next to
the conversation. To change something, ask the agent in the Task, in your own
words.

| To | Say, for example |
| --- | --- |
| [Commit the changes](../review/changes.md#act-on-what-you-found) | "Commit these changes with a message that explains why." |
| [Move the Task into a worktree](../tasks/worktrees.md) | "Move this task into its own worktree." |
| [Keep something as a Note](../notes/index.md) | "Save what we decided about theme tokens as a Note." |
| [Work from a plan](../tasks/current-plan.md) | "Keep a current plan for this work." |
| [Rename the Task](../tasks/start-a-task.md#start-from-new-task) | "Rename this task to Dark theme." |

These work with every agent: Caffold gives each one tools and instructions for
worktrees, Notes, plans, and the Task's name. If the agent does not do what you
asked, ask again more specifically.

## Where to go next

- [Install Caffold](install.md) on the host.
- [Set up at least one agent](agents.md).
- [Run your first Task](first-task.md).

What Caffold does not do is listed in [Limits](../reference/limits.md).
