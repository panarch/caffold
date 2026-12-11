# Approvals

An agent asks before it does something its approval mode does not already
allow, such as running a command, reaching the network, or writing outside its
workspace. Caffold puts the request in the conversation and the turn waits for
your answer.

![A command approval request waiting in the conversation](../assets/screenshots/approval-card-light-desktop.webp#only-light)
![A command approval request waiting in the conversation](../assets/screenshots/approval-card-dark-desktop.webp#only-dark)

## Answer a request

The request shows what the agent wants to do, in the agent's words: the command
and the directory it runs in, the network destination, the access it asks for,
or the tool and its arguments, with the agent's reason. Choose one of the
answers it offers. Which answers appear depends on the agent and the kind of
request:

| Answer | What it does |
| --- | --- |
| **Allow** | Allows this request once. |
| **Allow for this session** | Codex: allows requests like this one for the rest of the session. |
| **Allow Always** | Allows it now and keeps the rule the agent proposed, so the agent stops asking. Grok keeps that rule for the working directory, shared by every Caffold Task there. |
| **Deny** | Refuses the request. Codex, Claude Code, Antigravity, and GitHub Copilot can carry on without it; a Grok turn ends. |
| **Deny and Stop** | Refuses the request and stops the turn. |
| **Cancel** | Skips a Codex or Antigravity tool call without asking to stop the turn. |

A refused request reads as declined in the conversation. While a request is
waiting, the Task list shows the Task as waiting for approval, and a
[notification](../get-started/notifications.md) can tell you.

When an agent wants to ask you a question rather than ask for permission,
Caffold has it ask in the conversation. Answer it in the Composer like any
other message.

Caffold's own tools, which name the Task, prepare a worktree, and keep Notes,
add no Caffold approval request. Antigravity and GitHub Copilot may ask through their native
permission flow before calling them.

If a GitHub Copilot approval loses its connection, reopen the Task. A request the CLI still needs keeps its original card so you can answer it.

## Approval modes

The approval mode decides how much the agent asks. The button beside the model
in the Composer shows the current mode, for example **Auto review**, and opens
the **Permissions** menu. Each agent offers its own modes, from asking before
most actions to never asking, and the menu lists the ones the chosen agent and
model offer, each with a short description. Modes that give up the protection
of asking are marked in red. On a phone, and in the conversation card over a
file, the button shows only a shield, red for such a mode.

![The Permissions menu of a Codex Task](../assets/screenshots/approval-modes-light-desktop.webp#only-light)
![The Permissions menu of a Codex Task](../assets/screenshots/approval-modes-dark-desktop.webp#only-dark)

- The next turn always runs under the mode the Composer shows.
- In a Codex, Claude Code, Antigravity, or GitHub Copilot Task you can change the mode between turns.
- Antigravity's **Bypass permissions** skips native permission prompts.
  Entering or leaving it restarts the idle CLI session and resumes the same conversation.
- GitHub Copilot offers the modes your organization allows. A request your organization requires you to approve goes directly to you, including under **Caffold decides**.
- A Grok Task fixes its mode when its conversation starts. Its Composer shows
  the mode but cannot change it; start a new Task to use another mode.

Every agent's menu also offers **Caffold decides**, a mode of Caffold's own in
which an approval model answers the routine requests and leaves the rest to you.
See [Caffold decides](caffold-decides.md).
