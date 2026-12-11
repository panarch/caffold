# Keep and read Notes

Notes are Markdown documents your agents keep for you across Tasks: decisions,
findings, checklists you reuse. A Note belongs to no Task, Section, or
repository, and every Task's agent reaches the same Notes.

![The Notes tab with a Note open beside the tree](../assets/screenshots/notes-light-desktop.webp#only-light)
![The Notes tab with a Note open beside the tree](../assets/screenshots/notes-dark-desktop.webp#only-dark)

## Keep Notes through an agent

Ask the agent in any Task, in your own words:

- "Save what we decided about theme tokens as a Note under Lumen / Decisions."
- "Add the new color to the Theme tokens Note."
- "Read the Release checklist Note before you start."
- "Show me the versions of Theme tokens and restore the one from Tuesday."

Every Codex, Claude Code, Grok, Antigravity, and GitHub Copilot Task has Caffold's Notes tools. With them
the agent can create, read, rename, move, rewrite, and delete Notes and the
folders that hold them. A folder can be deleted only once it is empty.

Two Tasks cannot overwrite each other's changes by accident: a change made to
an outdated copy of a Note is refused, and the agent reads the Note again
first.

## Read Notes

Open **Notes** at the bottom of the navigation pane. The tree lists folders
first, then Notes, each by name. Choose a Note to read it, beside the tree on a
wide screen or in its place on a phone, where **Back** returns to the tree.

**Note details** in the Note header shows when the Note was created and last
changed, and which Task did each, with a link to that Task's conversation.

In Note details, **Copy path** copies the Note's path and id to paste to an
agent, and **Copy Markdown** copies its content. **Download** saves it as a
Markdown file.

The open Note does not change on screen by itself. Notes reads the tree and
each open Note again whenever you come back to it or bring the app back to the
foreground.

Notes is for reading. To change a Note, ask an agent.

## Read two Notes side by side

Keep a decision open while reading the checklist that puts it into practice.
In this example, **Theme tokens** holds Lumen's color and theme decisions;
**Release checklist** lists what to check before shipping, including those
tokens. Read the reference and the checklist together without switching
between them.

![Theme tokens on the left and Release checklist on the right, on an unfolded foldable](../assets/screenshots/notes-side-by-side-light-foldable.webp#only-light)
![Theme tokens on the left and Release checklist on the right, on an unfolded foldable](../assets/screenshots/notes-side-by-side-dark-foldable.webp#only-dark)

On a wide screen:

1. Open the Note you want to keep as a reference, then choose **View side by
   side**, the two-column icon in its header.
2. Choose a second Note from the tree that opens beside the reference.
3. Choose the second Note's title to read another Note beside the same reference.
   Either title can replace the Note in its own pane.

Here, **Theme tokens** stays open while you choose **Announcement outline**
to read next beside it.

![Theme tokens stays open on the left while the right pane offers another Note, including Announcement outline](../assets/screenshots/notes-side-by-side-picker-light-foldable.webp#only-light)
![Theme tokens stays open on the left while the right pane offers another Note, including Announcement outline](../assets/screenshots/notes-side-by-side-picker-dark-foldable.webp#only-dark)

The return arrow cancels selection and brings back the Note you were reading.
**Close side by side** returns to the tree and the first Note,
including when you are choosing a replacement.

**Tasks**, **Notes**, and **Settings** stay at the bottom of the navigation pane.
Switch away and return to Notes to keep the same pair and reading positions.
On a narrow screen, the first Note fills the screen. Widening it brings the
pair back.

## Where Notes are kept

Notes are stored with Caffold's data on the host; see
[Data and privacy](../reference/data-and-privacy.md). An agent can read an
earlier body and save it as the current version. Deleting a Note permanently
deletes all its versions. [Removing Caffold's data](../reference/uninstall.md)
deletes every Note.
