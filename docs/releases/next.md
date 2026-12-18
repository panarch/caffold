# Caffold v0.36.0

Your Bot can now put a review queue beside a map of related work on the same board. Open linked Tasks without scrolling through long descriptions, or ask your Bot to check another board for updates.

> **If you might return to v0.35.0**, stop Caffold and back up its data directory before updating. The older app can’t open the upgraded Task store.

## Organize your board with lists and boxes

- **Lists** — Keep issues in a specific order. Use one list for a prioritized backlog or a review queue, or arrange several as Kanban columns.
- **Boxes** — Map out a feature, release, or workflow. Group related issues on the canvas while keeping their connections visible.
- **Label sections** — Group labels by purpose, such as status, priority, or area. Section order determines which badges appear first on cards.

Ask your Bot to combine all three on one board. Here’s a request for Lumen PM, the Bot coordinating the launch of a log search tool.

> Put the decisions waiting on me in a Review list, most urgent first. Group the homepage work in a Website launch box. Sort the labels into Status and Area sections, in that order.

![Two lists sit beside a Website launch box where the search demo and install snippet connect to the homepage preview.](assets/v0.36.0/board.webp)

Lumen PM puts **“Demo or install first?”** at the top of **Review** because the homepage preview depends on your answer. On that card, **Needs decision** comes before **Website**.

Tap the **minimap** to jump across a large board without zooming out. **Pinch to zoom** in on the card under your fingers or trackpad pointer.

## Check the work behind an issue

An issue’s **linked Task and schedules** now appear above its description. Open the first card on your phone and tap **Check the mobile layout** to read the Task conversation. On Lumen’s homepage at 390 pixels wide, the demo pushes the install command below the fold.

![The mobile homepage issue shows the linked layout check and Friday’s launch review above the description.](assets/v0.36.0/issue.webp)

## Find work across boards

- **Linked issues** — Ask a Task to find the open issues linked to it and read their boards for context.
- **Bot search** — Tasks and Bots can find other Bots by name and read their boards on the same host. Only the Bot that owns a board can edit it.

Try asking Lumen PM for an update.

> Find Build watch and check its board. Did the Linux install pass?

## Follow conversations with less scrolling

- **Grouped commands and tool calls** — Consecutive commands or calls of the same kind share a row as soon as the second starts. A spinner shows work in progress. Expand the row to inspect each call.
- **Acknowledgments** — A single automated message and its `[ACK]` reply can fold into one line. Tap it to expand. If a turn succeeds and the final reply is exactly `[ACK]` after trimming whitespace, Caffold keeps the reply and skips the completion notification, even if you started the turn.

## Other improvements

- On **macOS**, a backup copy of Caffold Server could sometimes appear in Spotlight. Caffold’s built-in updater now uses ZIP backups to help prevent this.
- You can reopen and archive **Muse** Tasks after remounting the session volume at the same path.
- Earlier messages load even if a Bot sent a prompt before you opened the Task.
- Open a Bot’s conversation over **Files** without losing your place.
- The **Labels**, **Boxes**, and **Lists** tabs stay visible as you scroll.
- **Work details** and folded replies have larger tap targets on small screens.
- Board titles and cards follow the reading direction in right-to-left languages.
- If you use Jev with **Caffold decides**, the update to Jev 1.16 may prompt you to approve more actions, such as sending a message or stopping a service.
