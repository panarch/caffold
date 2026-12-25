# Caffold v0.38.0

Bots in a **workspace** now share a board and files. Plan your next feature with one Bot while another tracks Friday’s release. When a fix is ready, open the linked Task from the board to review the changes.

## Give Bots a shared workspace

Each existing Bot automatically gets its own workspace with its board and files. In **Bots**, select **+** beside the workspace name to create another Bot there.

You choose the roles. Each Bot keeps its own conversation and schedules.

Suppose you’re building Lumen, a log search tool. Ask **Planner** to split the release checks between two other Bots.

> Ask Release watch to track the CSV fix. Have Docs editor check the quickstart against the sample in Files.

![The Lumen workspace groups Planner, Release watch, and Docs editor. In the Planner conversation, the discussion moves from the CSV fix to saved searches.](assets/v0.38.0/planning.webp)

While those checks are underway, keep planning saved searches with **Planner**. All three Bots can update the same board.

## Assign issues to Bots

An issue can have one assigned Bot from the workspace. Assignment alone doesn’t start work. You can ask Planner to assign the issue and send a request in the same message.

> Assign “Safe CSV exports” to Release watch and ask it to check whether the export still contains API keys.

![On the Lumen board, Safe CSV exports shows Release watch, the Redact API keys in CSV Task, and the Check exports schedule. Planner’s saved searches are in Up next.](assets/v0.38.0/shared-board.webp)

Open **Safe CSV exports** and choose where to go next.

- **Assigned bot** — Select **Release watch** to ask what’s still blocking the release.
- **Linked task** — Open **Redact API keys in CSV** and choose **Working Tree** to inspect the changes.

**Moving a Bot?** Choose **Move bot** in **Bot details**. Its conversation and schedules move with it. The board and files stay in the original workspace. Moving clears the Bot’s issue assignments and unlinks its schedules from issues. Moving back won’t restore either.

## Switch between Bots and Tasks

Press `T` from any screen or choose **Switch conversation** in the Bots or Tasks list. Choose **Planner** under **Bots** or **Redact API keys in CSV** under **Tasks**.

![The conversation switcher is open over the Lumen board with Redact API keys in CSV first in the Tasks tab.](assets/v0.38.0/switcher.webp)

## Check schedules across Bots

Open **Calendar** at the top of **Bots** to see the month across workspaces. Filter by Bot or select a day to see past runs alongside upcoming schedules.

![Thursday’s calendar shows the morning export and documentation checks, followed by upcoming requests for Planner, Docs editor, Release watch, and Swim log.](assets/v0.38.0/calendar.webp)

Expand the morning **Check exports** run to read the original prompt and see whether Caffold accepted it. To see what the Bot found, open the **Release watch** conversation.

## Other improvements

- **Long conversations** — Typing and scrolling are smoother in both Bots and Tasks. Loading earlier messages keeps your place.
- **Browser view** shows a page dialog’s message over the last frame and resumes when the dialog closes. If the last tab closes, the view waits for the agent to open another.
- **Claude image previews** — Choose **View details** on a Claude `Read` call to preview the current image if the file is still available.
- **New Tasks** — Ask an agent to create a Task in an existing folder under the server root, even if the folder has no Section yet.
- **Unread dots** stay as they were when a successful reply contains only `[ACK]`.
- **Board spacing** — Tall cards in a neighboring box no longer leave large gaps between related issues.
- In **Settings**, update buttons stay readable on narrow screens and runner details appear in the **Runtime** card.

> **Board and file links have changed.** Old links no longer work. Your boards and files are still available in their new workspaces.
