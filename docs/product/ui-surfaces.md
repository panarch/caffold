# UI Surfaces

This document maps the implemented browser surfaces and their product
boundaries. The Tasks workspace selects either a Task or a managed Section as
the stable context for local work.

## Task workspace

The Task workspace is the only routed application workspace. It contains the
Task navigator, Global New, Task/Section Detail, Bots, Notes, and Settings. The
workspace tabs show Bots, Tasks, Notes, and Settings in that order. Each returns
to the screen it last showed. From the Tasks, Bots, Notes, or Settings list, system
Back leaves Caffold in one action. From a Conversation, browser and system
Back return to the corresponding list, and Forward restores that Conversation. Other
details opened by a link keep the screen containing the link as their browser
Back destination. A screen's own Back opens its parent within the selected
tab. Reselecting the tab also opens that parent when a detail fills its
list's place or when Tasks or Bots is showing a linked Note.
With the list visible, reselecting its tab scrolls it to the top. A Notes
pair displayed side by side stays in place.

While a newer Caffold release exists, or this window has a new build ready
to load, Settings and its About Caffold entry
carry a small static green dot on the icon's top corner, in the color of a
Task's unseen-completion dot; their accessible names say which.

Each workspace navigation button shows its label under its icon. The four
buttons float in a panel at the bottom. Where the workspace shows one pane at a
time, as on a phone, a phone turned on its side, and a foldable held upright,
the panel stands in the middle of the bottom edge, up to a width a thumb
crosses, and what scrolls under it fades out. It stays over an open Note or
Settings page and is absent while Tasks or Bots shows a detail or creation
page. On an iPhone or iPad it has the rounded shape and insets of iOS's own tab
bar. Where a list and its detail stand side by side, the panel stands at the
bottom of the navigation pane and is hidden whenever the pane is. There its
equal buttons use the width needed by the widest label with padding in the
selected interface font, and stay a little wider than tall when every label is
short. Widening the pane leaves that width unchanged. The content
fills the pane's height, and its scroll area leaves enough space at the end to
bring the last item above the floating panel. Action Hints omit items partly
covered by the panel or faded out beside it. Scrolling them clear and entering
Action Hint mode again makes them available.

Folded and held upright, or opened in landscape, an iPhone Duo keeps a strip at
the right of its screen for the clock and the camera. With Caffold on its Home
Screen, the workspace tabs stand in that strip as a column of icons. They stay there
over every screen, an open conversation too, and leave only while the on-screen
keyboard is up. Everything else, dialogs and menus included, keeps to the left
of the strip. Opened upright, or folded and on its side, the phone shows the
panel at the bottom.

Desktop reading surfaces may keep the Task navigator visible. Code surfaces
use the available detail width. Foldable and phone layouts use the same
master-detail system and show one contextual Back appropriate to the deepest
visible route. On a phone, a button that shows only an icon draws no square
around it, and headers, list rows, the conversation, and boxes start and end
on the line where the first and last of those icons stand. Every header's
title starts on one line too: behind Back, or on the Tasks, Bots, Notes, and
Settings lists behind the host's meerkat, which stands on the header's bottom
edge where Back would be. A Note's or a Settings page's header is as tall as
its list's.

Split panes remember the width the user last chose in this browser, one width
for each kind of pane: the navigation pane shared by Tasks, Bots, Notes, and Settings,
Bot Files, Integrated Review for every Task and Section, Git Compare, Git Log commits, and
GitHub Pull Request files. A window too narrow for that width narrows the pane,
and the chosen width returns when the window widens again.
A divider in keyboard focus takes the arrow keys, Home, and End to change the
width, and `Escape` leaves it.

Wherever a split pane's list sits beside its detail, a button in the
workspace's top corner above the navigation pane hides the list so the detail
takes the full width. The button shows the list again at the width it had. The list hides only while the detail
has something open: a Task, New Task, a Note, a Settings page, or a file.
Otherwise the button stays in its place but is unavailable. Each kind of pane
remembers whether it was hidden, the same way it remembers its width. Beside
that button, the navigation pane's header names its tab: Tasks, Bots, Notes, or
Settings.

The review file screens, Integrated Review, Git Compare, a Git Log commit, and
GitHub Pull Request files, place their list by window width. Up to 560 px
wide, the list and the open file take turns. There an open file of Integrated
Review, Git Compare, or a commit leads the screen: its heading replaces the
Task's header, and its Back is the only one. On a phone that heading takes two
rows, Back and the path over its change summary, then the file's view choice
at the start and its buttons at the end. A Pull Request file keeps the Task's
header and the GitHub header above its own. Up to 1,060 px, an open file takes
the width and the list folds into a strip at the navigator's edge, as wide as the
corner button's column, naming the list and how many files it holds. The strip
or the corner button opens the list over the file as a drawer, between 320 px
and 70% of the screen at the list's remembered width; choosing a file, the
darkened file, Escape, or the corner button closes it, and no screen remembers
it open. Wider, the list sits beside the file as described above.

## Bots

A Bot is one ongoing conversation that can coordinate Tasks across projects on
the host. Open **Bots** and send a first prompt. The first Bot creates a
workspace with the displayed name. Edit it in place before sending. Choose
**New bot** from the Bot list menu to pick an existing workspace or create
one. The picker defaults to the open workspace or the first in list order
and explains who shares the board and files. Leaving without sending creates
nothing. The same menu lets you reorder workspaces and reorder Bots within
each workspace separately.

In an existing Task or Bot, a choice in the idle Composer takes effect
immediately. You can keep typing while the agent confirms it. Sending and
further choices wait. Opening the menu, refreshing the model list and
restoring a draft leave settings unchanged. New Task and Bot drafts keep
their choices until submission. Choosing another agent opens the existing
handoff flow.

Select a workspace name to fold or expand its Bot list without leaving the
current view. The **+** beside the name opens **New bot** with that workspace
fixed. Switch to **Board** or **Files** in the workspace header and back
without losing the draft. The info menu lets you rename the workspace or
delete it once empty.
**Automation** lists upcoming schedules with the responsible Bots. In a Bot
conversation it shows just that Bot's schedules, calendar and run history.

The Bot header switches between **Conversation**, **Board** and **Files**.
Files opens the shared `files/` directory. A missing or empty folder at
the top shows an empty list. Files updates as the contents change and offers
Refresh if live updates are unavailable. Absolute references to files here
can open in this tab. Relative file links in Bot conversations stay as text
so a move cannot redirect the reader to a different file with the same name.
Folders expand in place. Switching tabs preserves the conversation draft,
the expanded folders and the tree's scroll position.

Files follows Integrated Review's split, drawer and phone layouts. A file
opens in Preview when supported. The switch to Source appears only when
both views are available. On a phone the file's Back returns to its row in
the tree. File details and copied paths start inside Files.

When you open Board or Files from a Bot, a round button opens its
[floating conversation](#detail) over the page. Folding it keeps your place.
Opening the workspace directly leaves the conversation out.

**Board** shows open issues, labels and directed connections across the
available width. Open the floating conversation to ask the Bot to arrange
issues, assign one to a Bot in the workspace or change connections. Select a
card to read its description, open its assigned Bot or Task, or follow a
connection or schedule within the same dialog. The
toolbar lists closed issues, labels, boxes and lists and offers zoom, fit
and return to origin. A Bot can group labels into label sections. Their
headings appear in the Labels tab, and badge order follows that grouping
across the board. Only a closed issue can be permanently deleted. Confirmation
removes its connections and leaves the linked Tasks and schedules intact.

Pinch on the board to zoom around the point between your fingers. On a
trackpad, pinch with the pointer over the part you want to inspect. One
finger on a touchscreen or a regular scroll gesture pans the board.

An independent list is one card wide. Adjacent lists can share the gap
between them to give each panel more space. Titles and labels wrap, and
each assigned Bot, linked task or schedule takes one line. Select a title to
fit just that list or use its footer to read every issue at normal size. Closing
an issue opened from the full list returns to the selected row. Connections
involving list members remain available in issue details.

The minimap in the top corner where reading starts shows the open issues
and outlines the visible area. Select a point to center the board there
or drag the outline to move without changing zoom. The button beside the
issue count toggles the minimap. It starts open and remembers the last
choice for each workspace in this browser. With the button focused and the
minimap open, the arrow keys pan the board. Escape closes the minimap
after any open menu.

**Automation** opens a read-only list of [Bot schedules](../architecture/agent-runtimes.md#bot-schedules).
Each row pairs every condition with its value and ends with the next run.
Times follow the schedule's zone, shown here when it differs from the browser's.
Open a row to see the full prompt and its zone. Ask the Bot in Conversation
to create, replace or cancel a schedule.

The detail shows **Active** while a run remains, **Replaced** when a later
version links to it, and **Ended** otherwise. **Previous version** and
**Next version** open one adjacent schedule at a time. Only known links
appear. You can follow them even before the first submission.

In a Bot, **Run history** remains available even with no upcoming schedules.
It groups attempts by day in the browser's time zone, newest first. A schedule
takes one row in a day, with the first and last time and the count when it ran
several times. Replacing a schedule starts a new row. Collapsed rows mark only
rejected and unconfirmed attempts. Expand a row in place to compare the
submission result, scheduled and attempted times, zone and original prompt. A row
for several attempts lists them first, with the rejected and unconfirmed ones on
top, and **Show more** goes on to the rest.
Opening another version from a row leaves it in place. Close the detail to
return to it. Scrolling loads older days. Reopening starts with the latest
attempts.
Both schedule details and expanded runs display the saved prompt as Markdown.
Copy beside Prompt copies the full source, including its formatting.

**Calendar**, above the workspaces in the Bot list, shows a month of every
Bot's schedules at once. The button in the header, below the title on a phone,
chooses which Bots appear, and this browser remembers the choice. It lists only
Bots that have ever had a schedule, in every month. **All bots** also takes in a
Bot that gets its first schedule later. The calendar button in a Bot's
Automation opens the same month for just that Bot, whatever the shared calendar
shows.

The arrows beside the month and year go to the month before and the one after.
Select the month and year to open the twelve months of a year below it. The
arrows there turn the year, and choosing a month goes to it. The month on screen
has a background, and the current month is bold. **Today** at the bottom
returns to the current month with today in view.

Gray items are runs, on the day they were requested in the browser's time
zone. Green items are upcoming runs. A schedule that runs several times a day
takes one item for its runs and one for what is left, each with its count. A
date without room for every item says how many it has. Select a date to list
them all by time, in the same rows as run history. An upcoming row opens on its
conditions and prompt alone. A date with no items opens too.

Past dates show recorded attempts alone. Occurrences skipped while Caffold was
off leave no record, so an empty date does not prove that nothing was due. An
occurrence waiting for a busy Bot stays upcoming past its time and becomes a run
once requested. The calendar is read-only and changes as schedules do.

**Subscribed Tasks** beside Bot details shows the Tasks this Bot follows,
grouped by Section. Looking at the list keeps unread completions marked.
Select a row to open the Task. Caffold posts turn completions and failures
in the Bot conversation even when the Task sends no report. Each update
links to the Task. A direct report appears separately.

Bot details shows the name, status, ID and current workspace. A prepared
browser is available there too. Active turns, including questions and approvals,
and background work block moving or deleting the Bot. An idle Bot can move
with its conversation and settings. The confirmation shows which upcoming
schedules lose their issue links. They continue on the same Bot and use its
new workspace. Issues assigned to the Bot become unassigned and keep their
linked Tasks. Moving back does not restore the links or assignments.

Deleting a Bot removes its conversation, subscriptions, remaining schedules
and their runs, and leaves its assigned issues unassigned. The confirmation
counts upcoming schedules. To keep them, ask the Bot to transfer them to
another Bot in the same workspace before deleting it. The workspace keeps its
board and directory even after the last Bot leaves. Deleting an empty
workspace removes both, including hidden files.
Notes and delegated Tasks remain.

**Continue with another agent** creates a Bot in the same workspace. It reads
the original conversation, summarizes it and waits. Existing requests still
report to the original Bot.

## Web Previews

**Settings → Web Previews** shows the web preview server on this computer, its
local and Tailscale addresses, and the total number of registered web previews.
The addresses identify the server. Open a web preview from its title. The list
groups web previews by Bot or Task, including archived Tasks. When the list is
empty, the page still shows the server and explains where to ask an agent for a
web preview.

**Custom HTTPS port** holds the external port where your own HTTPS proxy serves
web previews. Two example addresses show what the port changes. Saving applies
it to every registered browser. **Delete** and saving an empty field both ask
for confirmation. Caffold does not open the port or test the connection.

Open Bot details or Task details to find **Web previews** when the conversation
has at least one web preview. The row shows a window icon, the count in
parentheses and a short description. In Task details it follows Pin or Unpin
when available. The row and its count stay in place until you close and reopen
details.

The conversation list opens in a centered dialog on a wide screen and a bottom sheet on a
phone. Deleting the last web preview leaves the list open with an example request
to send the agent. The next time you open details, the row is gone.

A linked title has an external-link icon. Activating it requests a separate
window so you can keep the conversation beside the web preview. Your browser may
open a tab instead. You can also drag the link or copy its address with the
icon beside the title.

**Delete** stays level with the title even when the description wraps. Deletion requires
confirmation and includes the entry's files. The list opens web previews on the
hostname where this browser registered, using the local web preview port, the
confirmed private Tailnet port, or the saved custom HTTPS port. Unavailable
links cannot be opened or copied.
Addresses copied from the list keep their original host and port.
[Conversation links](workflows.md#review-a-web-preview) use the address
for the browser displaying the message.

## Task Navigator

The Task navigator provides:

- active and Archived sections;
- a Pinned group above the Sections;
- repository grouping derived from canonical Task cwd/worktree state;
- task title, recency, and availability, with execution and unseen-completion
  state in Active, where the Task open now shows no unseen completion;
- a worktree mark on each active Task that runs in a worktree Caffold prepared
  for it;
- exclusive Task and Section reorder modes for the persistent Active order;
- New Task, Archive, Restore, and eligible delete actions.

The navigator header holds Switch conversation and Task list actions. Task list actions
opens a menu of New Task, Reorder Tasks, and Reorder Sections; while either
reorder mode is on, the same button finishes it. With neither an active Task nor
a Section to list, the Active list shows "No active Tasks" and a New Task button
in place of its rows, above the Archived section.

The Archived section is left out while no Task is archived; an Archived list
that could not be read keeps the section to show its error.

Each Archived group header has a Delete button for the loaded Tasks in that
repository or directory. Archived rows show their last completion or activity time alongside Restore
and Delete. They carry no running, approval, input, error, or background-work
badge. Restore and Delete retain their own request progress and failure
indicators; a conversation-unavailable warning replaces Restore when the
provider cannot confirm the conversation exists.

A Section header or the Pinned header folds its group's Task rows and unfolds
them again; a chevron after the name shows which. A group with no row of its
own, and the heading of Tasks awaiting recovery, does not fold. A folded header
shows the state of the Tasks it hides, in a row's own order: the most pressing
of awaiting approval, awaiting input, failed, running, and background work, or
else the unseen completion of any Task but the open one. Opening a Task
of a folded group from elsewhere, such as the conversation switcher or a link, unfolds
that group; folding the open Task's group keeps it folded. Each browser keeps
which groups are folded. Headers that show no rows, folded or of a Section
whose Tasks are all pinned or archived, sit close together, as in Section
reorder mode.

Each managed Section header ends with New Task (+), which opens Section Detail;
the open Section's New Task shows as pressed, and its header stays a fold
control without a selection mark. The selected Section is
represented by local id; its managed logical path supplies the fixed cwd and
its repository capability controls which shared review surfaces are available.

A verified missing Section directory adds a small warning beside its name.
Section Detail replaces creation with an inline folder reconnection form,
using the same host-side directory picker as Global New. It shows the previous
location, lets the user choose or type the new location, and reconnects only
after an explicit action. It uses the existing content column on desktop,
foldable, and phone. Unknown or unreadable folders offer recheck; they are not
shown as missing. A failed active repair retains the candidate and names the Task and reason;
previous successes remain usable. Archived repair failures do not appear in
Section Detail; an unsuccessful Restore reports its own error when requested.

Pinning a Task takes its row out of its Section and puts it first in the Pinned
group, where it is drawn like any other Task row. Unpinning returns the Task
to the top of its Section, and archiving unpins it. Pins are kept on the Mac, so
every screen shows the same Pinned group.

A Section stays listed while it holds a Task, active or archived, so a Section
whose Tasks are all pinned or archived keeps its header with no rows under it.
Archived Tasks have their rows only in the Archived section. Deleting the last
Task of a Section takes the Section off the list.

Task reorder mode moves Tasks within their current Section, and pinned Tasks
among themselves; a folded group still unfolds from its header there, and the
headers show neither New Task nor the state of folded Tasks, as rows show no
state there. Section reorder mode presents the managed Section headers
without their Task rows, chevrons, or New Task and moves the Sections as units;
the Pinned group stays first. Only one mode is active at a time; recovery and
Archived content are not reorderable.

Selecting a Task opens its Conversation. Direct Task URLs load by `taskId`
without requiring the Task to appear in the currently loaded navigator page.

## Conversation switcher

The conversation switcher is a modal window for going to another Bot or Task
from any screen of the workspace. Its two tabs, **Bots** and **Tasks**, stay in
that order. Each lists its conversations by when they last finished a turn,
newest first; merely opening one does not carry it up the list. Conversations
that have not finished a turn yet come before those, newest activity first, so
one on its first turn stays above the ones that finish while it works. The
Tasks tab puts pinned Tasks first in the same order, above a divider. A row
with nothing else to report shows the time it is ordered by.

It opens on the tab for whichever of Bots and Tasks was on screen last, or on
Bots when neither has been since the page loaded. Looking at the other tab in
the switcher does not count.

`T` opens it from the keyboard, and a Switch conversation button opens it by
pointer. That button stands in the header of the Bots, Tasks, Notes, and
Settings lists, and beside the compact Back when a Bot, its Board or Files, a
workspace, a Task, a Section, a creation page, or a Git commit has replaced the
list, so no screen shows two. That Back goes up one level, to the list or to a
commit's Log. On a phone it keeps the header's start and the button its end.
Where neither is on screen, as on a Note or a Settings page that has replaced
its list, a wide code or Board surface, and a compact file or GitHub screen,
`T` opens the switcher.

The X in its header closes it, as do Escape and a click or tap outside it. It
opens with the focus on the list rather than on a row, so no conversation looks
chosen before one is. On a wide screen it is a window in the middle, never
shorter than half its tallest; on a phone, 620px wide or narrower, it is a sheet
along the bottom edge at least half the screen tall. The longer of the two lists
sets its height, so changing tabs moves neither the window nor its tabs.

Each tab takes its order from the first loaded list and keeps it until the
switcher closes, so a conversation that finishes while it is open does not move
the row being aimed at. Rows keep showing the current title, the workspace a Bot
belongs to or the Section a Task sits in, and the state as the navigator shows
it, and a conversation that leaves its list leaves the tab. Beside each tab's
name stands what a folded group's header would say of the tab's rows. Choosing a
row opens that Bot or Task, with its own list as the browser Back destination.

Its order is independent of the navigators' persistent orders and does not
change them. Archived Tasks are not listed. Each tab says apart whether its list
is loading, could not load, or is empty, and opening the switcher again asks for
a list that could not load.

## Keyboard navigation

Every action in Caffold works from the keyboard, and a control the keyboard
cannot reach is a bug. This covers every control Caffold draws. Selecting and
copying text and zooming the page belong to the browser, and the terminal's
special key row repeats keys a hardware keyboard already has.

While keyboard navigation is on, single keys typed outside an editing field
drive the workspace, an open dialog, or an open popover, whichever holds the
current context:

- `F` puts short codes on the actions available there. Typing a code runs
  that action, `Backspace` removes the last typed letter, and `Escape` leaves.
- `S` puts codes on the scroll areas there. In the chosen area `J` and `K`
  scroll down and up by a tenth of its height, `D` and `U` by half of it, and
  `H` and `L` left and right. `S` chooses another area, `F` switches to
  actions, and `Escape` leaves.
- `G` puts codes on the names in code that can go to their definition, in a
  Review file whose repository has language servers on. The code around them
  dims. Typing a code opens that name's menu with Go to definition chosen.
- `T` opens the [conversation switcher](#conversation-switcher) with codes on
  its rows and its other tab. Choosing that tab by its code puts codes on the
  rows it shows.
- `?` opens the keyboard shortcut help, which lists these keys, and closes it
  again. `F` and `S` work inside it too.
- `Escape` in an editor leaves it where its surface supports that, so the keys
  work again. In a [terminal](#terminal) `Escape` goes to the program running
  there.

With no menu, dialog, or mode left for it to close, `Escape` on a button or
another control leaves that control, so its focus ring goes away. This works
with keyboard navigation off too.

A key held with Ctrl, Alt, or Meta, a repeated key, and a key typed during
input composition are left to the browser, except the key combinations below.
They work even while typing, in the terminal, and with keyboard navigation off:

- `⌘J` or `` Ctrl+` `` on a Task or Section enters its terminal, or returns
  from it.
- `⌘B` or `Ctrl+Shift+B` shows or hides the side panel wherever its corner
  button can.
- `⇧⌘F` or `Ctrl+Shift+F` puts codes on the actions there, as `F` does, so the
  buttons above a terminal are within reach from inside it.

Each action has a combination for Apple keyboards and one without ⌘. They are
read from the physical key, so a Korean input source still works.
**Settings → Keyboard** turns keyboard navigation off for the browser and
leaves the key combinations on, because they are the only way out of a
terminal from the keyboard. The App Shell ownership and mode contract belongs
to [Frontend Architecture](../architecture/frontend.md#task-workspace).

## New Task

Global New owns:

- its selected cwd and route representation;
- model and agent selection, reasoning or effort, speed, and approval choices;
- the prompt draft, attachments, and voice input;
- the directory field above the Composer;
- three example requests below the Composer: work in a separate worktree, a
  plan, and a web preview.

Its header reads **New Task**.

A New Task intent from an existing Task starts at that Task's repository root,
not its managed worktree root. The bootstrap initial path and `.` are later
fallbacks. The current New Task owns directory selection and its route value.

The directory field shows the chosen directory: an absolute path, written with
`~` below the home directory, on a server rooted at `/`, and the path below the
root on a server started with `--root`. A long path keeps its end in view.
Selecting the field lists the folders directly inside the chosen directory: `..`
first except at the root, then folders by name, then hidden folders, and no
files. Choosing a folder makes it the directory at once and lists what is inside
it. The pencil button types a path instead. The list follows what is typed,
keeping the names that start with the text after the last `/`, so typing `.`
shows the hidden folders. The arrows move the highlight, Tab completes the
highlighted name, and Enter chooses the highlighted folder or the typed path and
returns to the prompt. A path that cannot be listed shows why below the field
and leaves the directory as it was. Escape steps back from typing to the list
and from the list to the closed field, and leaving the field drops a typed path.
The field is locked while the Task starts.

Codex readiness gates only Codex surfaces. Its install, update, sign-in,
restart, and recovery guidance lives in Codex Settings. The workspace
navigation, the Settings list, the Tasks home, and New Task show no Codex
state, and Settings opens on its usual first page whatever that state is. A
Codex Task stays readable and its composer usable; a Codex-run submit is
refused by the server with the blocking cause, shown in the composer.

Only the Task store — shared by every agent — takes the Tasks surface over
while its migration blocks operations, with its own retry lifecycle.

Each offered model identifies its agent. Task creation starts a conversation
with that agent in the selected cwd and binds the Task to it; later turns can
choose only models from the same agent. Codex, Claude, Antigravity, GitHub Copilot, Muse Code, and Goose follow-up composers
can still change permission mode between turns. Every agent's list also offers
**Caffold decides**, which runs that agent under whichever of its own modes asks
about the most and has the approval model chosen in Settings hold back only what
an automatic mode would stop for, plus whatever the extra rules in Settings
or the person's last ten prompts in the Task name. Its description names that model. A Grok session fixes its mode when the conversation starts, so choosing
it there changes who answers rather than what Grok asks about. A Grok Task's follow-up
composer shows the session's approval mode and does not let it change,
including on an empty Task. Until the empty Task is durably created, New Task
keeps the sent prompt and attachments in its locked Composer, and a turning
progress icon takes the send arrow's place; the answer opens the Task without
waiting for a turn. The retained New Task submission then moves into
that Task's Composer and is sent through the ordinary prompt flow.
Managed-worktree preparation happens explicitly from the resulting Task; it
is not an implicit side effect of task creation.

Global New and Section New provide the same Composer, turn options, and error
behavior. The model menu offers each agent's models as that agent answers, so
a model can be chosen while another agent is still answering. An agent still
answering shows **Loading models...** when browsed. An installed agent that
could not be asked is listed in red and, when browsed, shows why with a button
that opens its Settings page, closing any dialog the menu sits in. An agent
that is not installed is left out, except a Task's own agent, which is listed
the same way; when no agent is installed, the menu says so and offers
Settings.

Some models need a separate check for reasoning levels. The model menu
stays open for other choices while the check runs. Send waits for the
answer. If the check fails, open the model menu and choose **Retry** or
select another model. Models with no adjustable level omit this control.

The model menu offers a model's speeds
after **Normal**, under the names its agent gives them, and the closed model
control marks a faster speed with a lightning bolt, or a rocket for
**Ultrafast**. Section New fixes cwd to
the Section's managed logical path and shows it where Global New shows the
directory field, without the field's controls. It omits setup guidance and
preserves its draft across same-Section surface switches.

Section New presents an **Existing conversations** card with **Fork conversation**.
The dialog offers the built-in agents and accepts a native Thread ID or Session ID.
Codex also accepts `codex://threads/<id>` links. Explicit
**Preview conversation** reads the provider-owned metadata and recent messages
without resuming or adopting the source. Changing the provider or ID invalidates
the preview and any pending lookup.

Idle and not-loaded previews enable **Fork task**; the latter says **Live status
unavailable**, not idle. Known active, system-error and unrecognized states
keep the action disabled. The backend also requires an active managed source
to be idle. Provider failures are shown for the selected source; a Codex
installation failure does not hide the other agents.

Fork creates the child at the selected Section's project root. Files, branches
and worktrees are not copied. While creating, inputs and user dismissal are
blocked. A successful creation whose handoff fails offers **Open forked task**,
reusing the same result. A lost transport response clears the preview and asks
the person to check the Task list before retrying.

## Detail

Detail provides Summary actions, the subject-aware view switch, a terminal,
Integrated Review, Git, and GitHub. A Task adds Conversation; a Section adds
fixed-context New Task. Outside Git, a Task or Section offers Review on its
folder's files beside them. The view switch shows an icon before each view's name,
and only the icons in a narrow window, such as a phone, a foldable, or a small
desktop window; it keeps the same look on every view. The header names the
subject: a Task by its title, a Section by its directory's name, with the full
path on hover. On a phone the header takes two rows: the title between Back
and Switch conversation, then the view switch at the start and the Git logo button,
the terminal button, and Task details at the end. For a Task or Section in a
Git repository, the Git logo button opens one menu: Compare and Log, then,
past a divider, Pull Requests and Issues. Switching Task or Section context
reloads repository data, while safe local state may survive surface switches
within one context. If a Section loses repository capability, Git and GitHub
return to New Task and an open Review stays on its files.

In Browser view and on file screens (Working Tree, Branch, a Git commit, Git
Compare and GitHub Pull Files), a round button with the Conversation icon
sits in the bottom corner. Its translucent fill shows the content beneath it.
On file screens the header shows whether the Task is working. While a finished
turn is unseen, the button carries a steady green dot and its name says so.
Opening the conversation here or on another device clears the dot.

The button opens a card with the conversation, Current Plan and follow-up Composer.
The card sits above the screen, including a foldable's list drawer, without
changing the width of the underlying view. Focus goes to the card's header,
which carries the same icon. The card opens at a third of the screen's
width and two thirds of its height, never
smaller than 25rem by 32.5rem. A handle at its top corner resizes it, and the device
keeps the size. On a phone it opens as a sheet over the whole screen and leaves
the keyboard down. The card's header folds it, as does `Escape` outside the
Composer; in the Composer and on the resize handle, `Escape` first leaves for
the header. A phone's sheet also folds when the dimmed space above it is tapped
and when a link in it opens a file or a password request. On larger screens
the card stays open between views that offer it. It folds on any other screen,
for another Task and after a reload. What scrolls under it ends with room for the
round button, so the end of a file, the adjacent file cards, and on a phone the
end of the file list come up above it; opening, folding, or resizing the card
leaves that room as it is. The Conversation screen, a Section, Git Log, GitHub
lists and details, and the terminal have no button.

## Task Detail

Task Detail presents the selected conversation, command requests,
follow-up Composer, and Task actions. Integrated Review, Git, and GitHub remain
shared repository surfaces.

Task details opens from the Task details control. It heads with the Task's
title and status, then reads where the Task works as one line: the repository,
or the folder outside Git, with the folder inside the repository the Task works
in; the branch, or the commit a detached checkout sits on; and **worktree** when
the checkout is a worktree of its own. Pressing the line unfolds the full paths,
each with Copy: **Path** for a Task at the top of its checkout or outside Git;
otherwise **Repository**, then **Worktree** for a worktree of its own, and
**Working directory** for a folder inside the checkout. A path reads as the New
Task folder field reads it. The paths fold again when the popover closes.
The **Task ID** row has a Copy button. If the Task was created under a custom
Claude config directory, **Claude config** shows that directory with its own
Copy button. The Task keeps that directory for its life.

Task actions follow as one list. Each row shows an icon, its name, and below
the name what it does, or why it cannot be done now, such as **Available when
the Task is idle.** While a row's request runs, such as **Archiving...**, a
turning progress icon takes the icon's place. While Archive runs, every other
row and the buttons under it wait, saying **Unavailable while the Task is
archiving.** The follow-up Composer waits for Archive too: Send, Attach, voice
input, and its options are unavailable and the same words show above it, while
its draft stays editable. What a row reports, such as each
language server's state or why its last request failed, sits under the row,
with the button that answers it.

Task actions offer **Pin task**, or **Unpin task** for a pinned Task, once the
Task list has placed the Task in a Section. The button shows its progress until
the Task list has read the change back.

Once the agent prepares a browser for this Task, **Browser view** stays in Task
details even after the browser closes. The viewer fills the workspace with the
tab the agent has selected and any password request, or tells the person there
are no open tabs. It follows the agent as tabs open, change and close. While
the page shows a native dialog, the last image stays and the dialog's message
appears over its lower edge. The agent answers the dialog. Its own header shows
the site address and a Copy button when the tab has an origin. Closing the
viewer restores the Task layout. Opening the conversation keeps the stream
connected. A pending password request adds a lock beside **Close** and leaves
the conversation undisturbed. The button keeps a soft green background. Its
icon swings twice in the first 0.6 seconds of each two-second cycle and stays
still with reduced motion. Pressing the lock or following the agent's input
link opens the form.

When **Settings → Language Servers** has a language on and the Task's
repository holds a project of it, Task actions offer a **Language servers**
switch for that repository. While on, a
line for each language says whether its server is getting ready, with the
server's progress, ready, with its memory, sleeping, or that it is not
installed, for Rust in the repository's toolchain, could not start, with what
it printed below, or stopped. Servers that
are not installed add one **Ask an agent to install** button, with the
server's name or how many, which opens a dialog like the update one listing
each server, its toolchain, and its install command, and starts a Task in the
home folder that installs them on the host. Opening the details, or showing
the repository in Review, looks again for a server that failed, so one
installed since then gets ready without turning servers off and on. Turning
on holds the switch
until every server is ready; [Integrated Review](#integrated-review) then lets
names be pressed.

An idle Task exposes **Fork task** in Task actions. An active Task keeps the action disabled with an explicit reason. The action opens
a **Fork task** dialog that performs the same native fork without an ID lookup.
Its description's second line reads **Files are not copied.**, or, for a Task
in its own linked worktree, **The new Task won't have the changes in this
Task's worktree.** Its **Folder** is New Task's directory field with the folder
list kept open at a fixed height, starting at the source Task's Section folder,
so opening, browsing folders, or typing a path never resizes the dialog. **Fork task**
starts the child in the chosen folder, places it at the top of that folder's
Section, making the Section when there is none, and opens the distinct managed
child. While the fork runs, the dialog cannot be dismissed. A failure stays in
the dialog. When the child is made but its details cannot be read, the
dialog's **Fork task** stays disabled with that error and **Open forked task**
under it; a child made but not opened is opened again by the next press instead
of forking again. Forking remains separate from worktree isolation.

**Archive task** says it removes the worktree and keeps its branch when Caffold
prepared the Task's worktree. Task details offers **Discard changes and archive**
under it after an eligible ordinary
Archive refusal. The action opens a native confirmation dialog naming the Task
and its worktree folder, explaining file loss and conversation/branch retention.
Only confirmation sends the destructive request.

### Conversation

Conversation renders the canonical agent conversation as a review timeline:

- prompts and agent responses;
- reasoning summaries, tool calls, and other work the agent names;
- commands, output, and file-change records;
- approvals and canonical outcomes;
- interruption, failure, reconnect, completion, and unavailable states;
- follow-up Start or Steer behavior derived from canonical conversation state.

A `mermaid` code block in the agent's answer offers **Preview Mermaid** beside
its Wrap and Copy. It opens a dialog with the diagram drawn from the block's
source in the conversation's theme, typeface, and text size, while the block
keeps showing the source that Copy copies. When the diagram cannot be drawn, the
dialog shows the reason with the source and Retry.

A code block in the agent's answer, Command output, or Tool call details shows
JSON indented two spaces a level once all of it has come: a whole JSON object
or array, or two or more lines that are each one (JSON Lines), with a blank
line between the records. Only the whitespace changes, so numbers, repeated
keys, key order, and escapes read as written. A fence still being written, and
the output of a command or call still running, show their text as it arrives.
**Stop formatting JSON** beside Wrap shows the text as written, and **Format
JSON** indents it again; Copy takes the text as shown. JSON already indented
this way offers neither.

Command output, Tool call details, Message from an agent, a code block's
Markdown and Mermaid previews, image previews, and the current plan's Plan and
Checklist open in dialogs of one kind. On a phone, 620px wide or narrower, each
opens as a sheet along the bottom edge of the screen below a narrow dimmed
strip, with room after the end of what
it shows so the last lines clear the screen's rounded corners. In wider windows
each is a window in the middle as tall as the screen. Message from an agent is
instead only as tall as what it shows, up to those heights. Each closes with its
close button, Escape, or a press outside it, and the focus goes back to what
opened it.

A command reads as one line: how far along it is, the command on one line, its
duration and a failure's exit code once it ends, and **View output**. A command
still running reads **In progress** on a tinted row as tall as a finished one,
so its ending changes only its words and color and moves nothing around it.
**View output** opens **Command output** with the whole command, its working
directory, status, and what it printed. Each automatic approval linked to that
command appears here with the model's name, its estimate of how likely the
request was to need your confirmation, and the decision time.
The dialog follows the command while it runs and fills in when it ends.

When a second consecutive command starts, both share one **N commands**
card. Its header stays one line tall and counts every command as it starts.
The header lines up with the rows inside. While any command runs, the
folded card takes on a yellow border and background. A spinner appears
before the failure and decline icons and their counts, keeping those
counts in place. The tint and spinner fade in so short calls draw little
attention. The tooltip and accessible name describe the statuses.
Opening the card shows each command with **View output**.
A running command keeps its yellow tint.
Empty thinking around the commands folds in as a **Thinking** row holding
only its time. A finished turn's work details group finished commands and
keep each card open or closed as it was left.

A tool call reads as one line laid out as a command's: how far along
it is, the agent's own name for the tool, the MCP server and duration when the
agent reports them, and **View details**. View details opens **Tool call
details**, which shows the tool, server, status, and duration above an
**Input** section with what the agent passed the tool and a **Result** section
with each piece of what came back, in order: text as text, other content as
JSON, and binary content such as a picture as a note of its kind. The input
and each text or JSON piece are code blocks named JSON or Plain text, with the
JSON formatting, Wrap, and Copy of the code blocks in an agent's answer; Copy
takes the text as shown. A call that looked at an image file ends with a
**Current image** section: the file as it is when the dialog opens, which
may no longer be what the agent saw, shown as a prompt's picture is, with the
same preview. It takes the place of Result when nothing came back or only a
picture did. A call still
running offers View details too; its Result says no result has arrived yet and
fills in when one does. Consecutive tool calls share an **N tool calls**
card from the second call onward, with the same progress and result counts
as commands. Running calls have a yellow tint both on their own and inside
the open card. Commands and tool calls always group separately.
Work that is not a call to a tool keeps a card with the
agent's name for it and its status.

The agent compacting its context reads as one centered capsule with its time:
**Compacting context**, then **Context compacted**, or **Context compaction
failed** in red. The agent waiting reads as the same capsule: **Waiting for
30s** while it waits, then how long it actually waited, such as **Waited 16s**
when new input ended it early, or **Waited** when the agent recorded no times.
An automatic approval with a target ID appears only in **Command output**.
If the command is missing, the approval stays hidden even after the turn ends.
Automatic approvals without a target ID and other approval outcomes use the
same capsule. So do other events with nothing more to show. Each capsule
keeps its appearance when the turn folds into work details. When the
capsule and its time do not fit one line, the time moves
under the capsule, and a capsule wider than the line wraps inside itself.

A prompt a person sent reads as the characters typed into the Composer, so
Markdown syntax in it stays literal. Agent responses, reasoning summaries, and
messages an agent sent render as Markdown.

Task and Bot conversations can display local Markdown images with absolute
paths inside the server's workspace root. In Tasks, relative paths start at
the worktree root or the Task's working directory. In Bots, relative images
show their descriptions. Choose an image to enlarge it.
If the author wrapped the image in a link, choosing it follows that link.
External and unreadable images show their descriptions.

A message an agent sent through Caffold sits where a prompt does, in an
outlined bubble instead of a filled one, with **Sent by an agent** before its
time: a request or reply from another Task, or the follow-up Caffold sends once
it has moved a Task into its worktree. Its code blocks offer what the code
blocks in an agent's answer do. One that arrives while a turn is running folds
into that turn's work details as a person's message does. Sent by an agent
opens **Message from an agent**. For a request or reply it shows the sending
Task, linked while that Task is open and named as archived or deleted
otherwise, the request's ID, and the ID of the request a reply answers. For a
worktree follow-up it shows Caffold's instruction. Either kind adds the time
the message shows, when it shows one. **Header the agent received** below
shows the block the agent read above the message, as plain text with Wrap and
Copy.

Caffold asks an agent to answer only `[ACK]` when another Task's notice of a
finished turn, a message from an agent, a voice call event or a schedule
needed nothing from the person. A turn with just that input and an
acknowledgment folds into one line with the message label or call event
and its time. Folded lines in a row sit with no
space between them. Choosing a line opens the turn as it would otherwise read.
A turn the person wrote in, a failed or interrupted turn, and any other answer
stay as they are.

A successful turn whose final answer is exactly `[ACK]`, whoever started it,
leaves the unseen-completion dot of its Task or Bot as it was. A conversation
already read stays read, and an earlier unread answer stays marked.

Every agent response and every prompt carries a **Copy** action beside its
time: the answer of a finished turn, a message shown inline while a turn is in
progress, a message folded into a finished turn's work details, and a prompt a
person or an agent sent, inline or folded. A response's Copy follows its time; a
prompt's comes just before its time, after Sent by an agent when the prompt
has it. Copy places the message's text on the clipboard exactly as the
conversation holds it: the Markdown source of a response or of a prompt an agent
sent, and a person's prompt as sent, with the lines naming its attached files.
Its icon shows the outcome for a moment, a check once the text is copied and a
warning when it is not, and nothing beside it moves. Reasoning summaries, a
message that holds only suggested requests, and a prompt of pictures alone
have no Copy action.

A message whose agent offered requests to send next shows each one as a button
of its own below the message: an arrow and the name the agent gave it, in the
filled style of the conversation's other buttons. Choosing one puts its
request in the Composer after anything already written there, ready to read and
send; nothing is sent until the person sends it. The buttons are unavailable
while the Task cannot be reached, as the Composer is, and choosing one adds
nothing while voice input is filling the Composer. Copy leaves them out.

A Task opened straight from creation is a valid zero-turn conversation. Its
retained initial input uses the ordinary prompt contract: the message appears
immediately, upload progress stays in that message, and the adapter's accepted
identity hands it to the canonical conversation. A definitive rejection
restores text, attachments and selected options for retry. An unknown outcome
stays visibly unconfirmed and is not resent automatically.

Every agent accepts steering during work through the common Composer. With an
empty draft, its primary action stops the turn; with text or attachments, it
sends into that turn. Readonly, transport, submission and stopping restrictions
still apply. A native permission can reject an additional prompt until it is
answered. A late response does not erase newer choices, text, files or focus.

A follow-up composer can send once its own agent has answered; the other
agents' answers only fill in the agents it can hand off to. The follow-up model
picker offers other agents for an available writable workspace. Browsing
another agent that has answered shows a short explanation and a **Continue
with** button named for that agent; the current Task's selected model and options
stay unchanged. The button opens **Continue with another agent**, with that agent's default model
initially selected. Its modal uses the shared model, effort, speed and permission
choices and explains which model supplies the summary and how the directory is
reused. The picker keeps its active-turn, transport, readonly and archiving
locks.
The target opens with a preparation prompt; its conversation shows the actual
submission and outcome. A source in another Task's managed worktree shows a
history-only notice and a link to its current owner, with prompt and terminal
controls unavailable. See [Continue with another agent](workflows.md#continue-with-another-agent).

The Composer owns its draft, attachments, selection, and voice capture. A
message that does not reach the agent returns to the Composer in the order it
was sent and ahead of anything written since, and the conversation no longer
shows it. A rejected message, and one whose upload failed or was stopped,
returns with its attachments. A stop that cancels messages sent into the turn
before the agent took them in returns their words, whose file lists still name
the uploaded files; their pictures are not attached again. When
the selected voice provider is not ready, its voice action opens
**Settings → Voice Input** instead of recording. Task child switching does
not interrupt the selected Task's stream.

The Composer takes files from **Attach files**, from pasted files, and from
files dropped on its panel, up to ten per message and 5 GB each; it refuses
folders. A picture an agent is shown as an image
([Send files with a prompt](workflows.md#send-files-with-a-prompt)) appears as
a thumbnail that opens a preview. Every other file appears as a one-line chip
that is only as wide as its name and, when the name is too long for the
Composer, shortens it before its extension. For identified input, while a sent
message's files upload, its header reads `Uploading N%` and each path in its
file list carries its own progress bar, which goes when that file is up.
Dispatched input keeps its progress in the Composer. The message bars take no room
of their own, so the lines do not move as they go, and they wrap the same way
once the message is confirmed. During the
upload the Composer's primary action is **Cancel upload**, or **Stop current
turn** while a turn is running, which also stops that turn. A failed upload is
reported with the name of the file.

A Task's follow-up Composer shows how full the conversation's context is as a
small pie immediately left of the microphone, in the agent's own count (see
[Agent Runtimes](../architecture/agent-runtimes.md#runtime-comparison)).
Choosing it opens the used and window token counts above it in the same form as
Task details, or `Not reported yet.` until the agent has reported one. The pie
keeps its place whatever the model label says and hides while voice input runs;
in a Composer 520px wide or narrower, as on a phone, **Attach files** hides with
it, and so does the approval-mode control where it shows only a shield.
New Task has no pie.

In a Claude, Grok, or Goose Task, typing `/` at the start of the follow-up Composer
opens the agent's commands above it, narrowed by the name as it is typed:
names that start with it first, then names that contain it, in the agent's
order. Each row shows the name and up to two lines of the agent's description;
the highlight changes only the row's background. Arrow keys move the highlight,
Enter or Tab, or a click or tap, writes the command into the Composer to finish
and send, and Escape closes the menu. Commands that would change what Caffold
keeps for the Task, such as the model, are not offered, though a prompt naming
one still goes to the agent. Once the Composer holds a command and a space, the
command's arguments, when the agent describes them, show above the prompt
until it is sent or the command is removed. A prompt that starts with `/`
reads in the code typeface. New Task offers no commands.

In phone portrait a Task's follow-up Composer is a full-width bar along the
bottom edge of the screen with a line across its top, and its prompt and
controls keep the conversation's side margin.

Where its row has little room, as on a phone and in the floating conversation's
card, a Composer's or dialog's approval-mode control shows only a shield, in a
circle the microphone's size, so the model label keeps its room. The shield is
the same for every mode and turns red for a mode that gives up a protection;
choosing it opens the same mode list.

In windows 900px and wider the model and approval-mode menus open attached to
their control. In phone portrait they open as a sheet along the bottom edge of
the screen with rounded top corners, and in other windows as a card centered
above the bottom edge.

When the selected Task's effective working directory contains the valid
[current plan document pair](workflows.md#current-plan-documents), a compact
read-only control floats directly above the follow-up Composer without moving
it. Its padded left segment shows the optional Plan title and opens the Plan;
its adjacent completed/total segment opens the Checklist. The visible segments
use the normal control hit height while the title truncates inside its own
segment. Both actions use one shared Markdown dialog; task-list checkboxes
remain disabled, and a document path inside the Task project root is displayed
relative to that root while its original Files path remains the read target.
Conversation always retains enough bottom scroll space for the floating
control. The strip stays available while a turn is active. Unless the latest
successful read found the pair or a problem with it, the strip occupies no
layout space, even while plan updates are paused or reads fail. Status stays on
the same single row: a partial or unreadable pair replaces the Plan and
Checklist segments with one warning segment such as `CHECKLIST.md missing` or
`Plan files unreadable` instead of guessed progress, and paused updates or a
failed reread keep the last readable plan with an added warning icon. Either
warning opens a non-blocking popover above the strip that lists each issue with
its original error. Paused updates and failed reads also offer Refresh, which
rereads the plan documents; the paused-updates warning remains until live
updates resume. Other plan or history files remain available through Files
without a dedicated resolved-plan surface.

### Integrated Review

Integrated Review is the product surface for Working Tree and current Task
Branch review. It combines:

- Working Tree or Branch scope, comparing the working tree, uncommitted and
  untracked changes included, with the last commit or with where the branch
  left its base;
- Changes or Files navigator;
- Diff or Visual for the change, and Source or Preview for the file, each as
  the file allows: Visual shows an image's two sides side by side or paints the
  pixels that changed, a raster image has no Diff, and Source marks the lines
  the scope changed beside their numbers;
- one selected task-root-relative path.

The navigator and file-view choices show an icon before each name. The
navigator's show only the icons where the navigator is narrow, and the file
view's where Review is narrow, whether or not a file is open.

This is also the product path for general file/source inspection through the
reusable file navigator, source viewer, text viewer, supported image viewer, PDF
viewer, Word document viewer, PowerPoint viewer, Excel viewer, Hangul document
viewer, audio player, and video player. File details shows the file's name,
folder, format, size and when it changed. The folder unfolds the full path
and, for a change, Repository, each with Copy. Download saves the current
file, including a large or binary file that no viewer can show.

Opening a binary file, text that is not UTF-8, or text over 1 MB shows a notice
that it cannot be previewed, with Download, in Integrated Review and Bot Files
alike. A file that is missing or cannot be read shows an error instead.

In Working Tree and Branch, a changed file keeps these details and Download
across Diff, Visual, Source and Preview. The status sits beside the file name
and Diff names the comparison base. Size always describes the current file.
For a deletion or a comparison of past versions, File details shows the
change alone and offers no Download.

A Markdown file's Preview leaves out a leading YAML frontmatter block, which
Source shows.
In Diff and Source, Wrap in the file's header fits long lines to the viewer's
width instead of scrolling them sideways; a wrapped line goes on from the start
of the code column. Each browser remembers the choice for every file view,
Git's and GitHub's included.

In Source, Minimap in the file's header shows the code in miniature over its top
right corner: a bar for each row on screen and a frame around the part in view.
Added lines have green bars, and a short red line at the right edge marks where
lines were removed. In a long file neighboring rows share a bar. Pressing the
minimap or dragging along it moves the code there. It starts hidden, and each
browser remembers the choice for every file view. The button is unavailable
while the whole file is in view and in Diff.

In the Preview of a picture, a PDF, a Word document, a PowerPoint deck, or a
Hangul document, Zoom in the file's header sets the size it is drawn at. Fit
width fits each page, slide, or picture to the viewer's width, and Fit page
fits each whole one within the viewer; neither draws it larger than its own
size, which for a document is the size it prints at. A percent from 10% to
400% draws every page at that share of its own size: − and + move through set
steps, the slider's middle is 100%, and a percent can be typed. Every file
opens at Fit width, and reading the same file again keeps the size. A change of
size keeps the page read, or the middle of a picture, in place. A workbook, an
audio file, and a video have no Zoom.

The Preview of a WAV, M4A, MP3, AAC, or FLAC file is the browser's own audio
player, which never starts by itself and plays, pauses, and seeks the file once
it has been read whole. Leaving the file or Review stops it. When the browser
cannot play the file, or the file cannot be read, Preview says so and points to
Download in the file's details.

The Preview of an MP4, M4V, MOV, or WebM file is the browser's own video
player, which never starts by itself and offers full screen. It fills the view
at the video's own proportions, drawing a small video larger. It plays as it
streams the file, so a video of any size starts without being read whole and
can be sought to any place. Leaving the file or Review stops it. When the
browser cannot play the file, or the file cannot be read, Preview says so and
points to Download in the file's details.

Where a file view is narrow, as on a phone, its line numbers scroll sideways
with the code, and Diff shows one number for each line: the old file's on a
removed line and the new file's on the others. Once Source's numbers have
scrolled out of view, each line the scope changed keeps its mark as a thin strip
at the left edge.

Pulled past a sideways end, Source and Diff stop instead of bouncing; at the
top and bottom they bounce as other scrolling lists do.

A file opened from Changes ends, in Diff, Source, Visual, and a notice about
it, with cards for the changed files before and after it in the list's order,
a file in both Working Tree groups counted where it first shows; a card opens
its file as the list does. Git Compare, a commit, and Pull Request files end
their files the same way.

When the repository has language servers on, the names in Source and on the
new side of Diff can be pressed. A name opens a small menu with Go to
definition and Find references; while the server is still getting ready, the
menu says so and waits. Cmd or Ctrl and a click goes straight to the
definition. One definition opens in Source at its line, even outside the
repository, such as in a toolchain; none, or a server's failure, is said at
the name. Several definitions, and the references with the line that declares
the name among them, open a list in the navigator's place, grouped by file, each line with its code and the name in
bold; choosing one opens it, and its × button brings the navigator back. On a phone
the list takes the file's place, and on a foldable it opens over the file.
Commits, Compare, the old side of a diff, and Pull Request files have no
pressable names, since a language server knows only the working tree.

### Git

The shared Git child contains only behavior not duplicated by Integrated
Review:

- arbitrary-ref Compare, where both base and head may differ from the Task's
  current branch;
- bounded Log, commit detail, changed files, diff, and source inspection.

Compare and a commit show an image's change as Visual and other changes as
Diff; an SVG offers both in the file's header, as icons alone where the header
is narrow.

Git is non-authoring. Log exposes an explicit Fetch action that updates the
selected repository's remote-tracking default branch and reports its
relationship to the current checkout; it never fetches automatically. Git does
not expose stage, commit, checkout, reset, merge, rebase, stash, or publication
controls. Its active repository watch reacts to ref-derived invalidation only,
rereading Compare or Log whenever a ref moves, so neither offers a Refresh; it
does not own Working Tree status or the Integrated Review selected path.

Compare's and a commit's file lists head themselves as Integrated Review's do:
Compare's names the range as its Base and Head refs, each chosen where it
reads, and a commit's names the commit by its hash and subject. In windows
900 px and wider Back to log stands before them; in narrower ones the Back at
the top of the screen leads to the Log instead.

### GitHub

The shared GitHub child derives its repository from the active Task or Section
context and the authenticated GitHub CLI. It provides:

- Issue list and detail;
- Pull Request list and detail;
- Pull Request changed files, unified diff, and source inspection;
- scoped availability, loading, error, and Retry states.

GitHub refreshes remote state when the user enters or retries a surface. It does
not publish comments, reviews, Pull Requests, or other GitHub mutations.

Issue and Pull Request detail expose the same Start Task action. For an Issue,
the user chooses a base ref. For a Pull Request, the canonical base/head is
read-only and an arbitrary base cannot be selected. Both create a setup-only
Task. The complete sequence and safety boundary are defined in
[Product Workflows](workflows.md).

### Terminal

Every Task and Section has a terminal button in the Detail header: left of the
Task details button on a Task, and last on a Section. It stays pressed while the
terminal is shown and is unavailable until a Task's working directory is known.
The button, `⌘J`, and `` Ctrl+` `` share one toggle: the terminal screen
returns to the surface it came from, whether or not it shows the shell, and any
other screen opens the terminal, starting a shell when there is none and taking
it from another screen that shows it.

The terminal fills the Detail body. Like the code surfaces it leaves out the
Task navigator on wide layouts, whichever surface opened it, and the side panel
button stays in its corner but cannot open anything. While a phone's or
tablet's on-screen keyboard is open it ends above the keyboard, so the prompt
and the special key row stay in sight. Its bar holds the special key toggle,
**Kill terminal**, and **Hide header**, which gives the terminal the Detail
header's height too. The header and the controls in its corner then leave, and
the bar becomes a column on the terminal's right with **Show header** on top
and **Leave terminal**, which leaves as the terminal button does. Each browser
remembers the choice for every terminal it shows.
The special key row — Esc, Tab, a one-shot Ctrl, the four arrows, Copy, and
Paste — starts shown on touch screens and remembers the choice per browser.
On a touch screen a finger held on a word selects it and, without lifting,
drags to select more; a tap clears the selection. Copy, available while text
is selected, copies it and clears the selection, and Paste pastes the
clipboard into the shell.
A terminal shown on another screen offers **Open here**; a Task or Section
without a running terminal offers **Open terminal**. A screen that reappears on
its own, by reload, link, Back or Forward, or a returning browser tab, attaches
only when no other browser tab shows the terminal; a connection its own tab lost
does not count. When the terminal a screen is using ends, by **Kill terminal**,
`exit`, or anything else, the screen goes back to where it was before the
terminal without saying why. The shell's lifetime is defined in
[Terminals](../architecture/terminal.md#lifetime).

### Surface state

Switching among Integrated Review, Git, and GitHub may preserve selection,
disclosure, and scroll within the same Task or Section. Returning to a surface
reconciles current source state. Integrated Review shows a file it returns to
where it was last read, whether Review comes back on screen or the file is
opened again: source or a diff at the same part of the same line, and a
document or Visual at the same part of the same page, slide, or picture, even
at another width or zoom or with Wrap changed; Markdown at the same scroll; or a
workbook at its last sheet with each sheet where it was. A document that
changes while it is read is drawn again at the same place. A reload starts
every file at its top. Changing Task, Section, or repository context discards
retained external context. The implementation contract is defined in
[Frontend Architecture](../architecture/frontend.md).

## Notes

Bots and Tasks share one tree of Markdown Notes across workspaces and
repositories. Agents [maintain Notes](workflows.md#keep-notes-through-a-bot-or-task)
through Caffold's tools. The Notes surface is read-only.

- The navigation pane shows the Notes tree in the shared File Tree:
  directories before Notes, each ordered by name, independent of the Files
  ordering setting. Directories start closed, and opening one reads what it
  holds; a directory that fails to load says so and is read again when it is
  opened again. The directories that hold the open Note open so the Note stays
  in view.
- Choosing a Note opens it beside the tree on desktop and foldable layouts and
  in place of the tree on a phone, where Back returns to the tree.
- View side by side in the open Note's header moves it to the list's place and
  opens the Note tree beside it to choose a companion. The return arrow cancels
  selection. Once both are open, each title chooses a replacement for that pane.
  The Note in the other pane is unavailable in the tree. Closing the companion
  pane returns to the ordinary tree and the last committed primary Note,
  including when a replacement selection is still open.
- A pair uses the two existing columns without adding a common header or
  document tabs. Opening one leaves the workspace tabs where they are, and
  switching away and back retains the pair and reading positions. Where two
  usable columns do not fit, Notes shows the primary Note. Widening the
  surface restores the pair and any open selector.
- The Note header shows its name on one line and an Info button at its end.
  Above the Note's Markdown, and scrolling with it, are the directories that
  hold the Note, when it is not at the top of the tree. The Info button opens
  Note's details. They show its name, directories, creation and modification
  times, and the Bot or Task that created it. If another conversation made
  the last change, it appears too. Active entries link to the Bot or Task.
  Archived Tasks show their name and status. Deleted Tasks are marked as
  deleted. Neither has a link.
- Below those details are Copy path, Copy Markdown, and Download, each a row
  with an icon, its label, and a line saying what it does. Copy path puts the
  names of the directories that hold the Note and the Note's name, joined by
  ` / ` and followed by `(note id: <id>)`, on the clipboard, and Copy Markdown
  puts the Note's Markdown content there. Each copy briefly reports Copied or
  a failure, in its label and its icon. Download saves the Markdown Caffold
  holds for the Note when it is chosen, which can be newer than the Note on
  screen, in a file named after the Note. Copy Markdown and Download are
  unavailable for an empty Note.
- The content renders as Markdown. An empty Note and a Note that no longer
  exists each say so, and a failed read offers Retry.
- An agent points the person at a Note, or at two Notes side by side, with a
  link. A link to a Note opens it in place wherever Caffold renders Markdown: a
  Task's conversation, another Note, a Markdown file preview, the current plan,
  or a code block's Markdown preview. Following a Note link from a Task keeps
  Tasks selected and Back returns to the link's source. The Notes tab reopens
  the document or list last used there. [Workspace tabs](../architecture/navigation.md#workspace-tabs)
- With no Notes, the tree explains that an agent in a Task can save one.
- Entering Notes, or returning the app to the foreground while Notes is shown,
  reads the top of the tree, every directory already opened, and each open Note
  again, and choosing a Note reads that Note again. Nothing updates on its own
  while Notes stays open.

## Voice Chat

**Voice Chat** below Calendar puts **Recent calls** and **Contacts** in the
page header. Recent calls groups attempts by local start date, including
canceled and failed calls. The date stays visible as you scroll and older
calls load automatically. Open a call to read its summary and transcript.
For a finished call, **Delete** sits beside the Bot's name. The trash icon
beside a date lets you delete that day's finished calls across all Bots.
Check the date and count before confirming. The count includes older calls
that have yet to load. **Redial** opens the same choices as selecting
someone in **Contacts** or using **Call** in Bot details. With no history,
the first screen is Contacts when a service has a key and Voice Chat
settings otherwise. Removing a key leaves call history available.

The **Call** dialog shows the model, preview language and selected voice
above a scrollable list. Each voice shows its full description when available.
Generating a voice sample in a language you choose can incur provider
charges. Caffold saves completed samples on the server so you can replay
them on another device without generating them again.
The preview button becomes a stop button during playback. Listening to a
sample leaves the selected voice unchanged. A failed preview shows the
error next to the voice.

Call details show when Caffold is gathering recent messages, when the
voice service is connecting and when the first reply is pending. A short
tone repeats in the calling window until the call connects or ends. You can
speak as soon as the call connects. A failed call shows the reason in its
details. A successful connection remembers that Bot's voice settings.
Canceling while the Bot prepares the conversation tells the Bot it can
stop preparing. The cancellation appears in that turn's work details if
the Bot received it. Selecting the message opens the canceled attempt.

If more than one microphone is available, **Call device** appears beside
the Bot's name in the calling window during a call. On phones that pair
the microphone and speaker, this can switch between the earpiece and
speakerphone. The choices depend on the browser and device.

On supported browsers, **Picture-in-Picture** in call details opens a
small window with the Bot's name, call status and elapsed time. A browser
tab may offer this even when a home screen app on the same device cannot.
The bars in the small window and the call bar move with the Bot's voice.
The microphone turns greener as the audio sent by this device gets louder.
Closing the small window keeps the call going. Whether the microphone
continues to pick up your voice on the home screen depends on your device
and browser.

While the calling window is visible during a live call, Caffold asks the
browser to keep the screen awake. You can still lock the screen yourself.
The device may decline the request to save power.

The call bar stays above the workspace when you close the
dialog. Select the Bot's name or call status to reopen it. On narrow
screens the bars give way to the controls. Mute and pause work
independently. When you dictate a message in the calling window, Caffold
stops sending microphone audio to the call and lowers the Bot's volume.
It restores the volume when recording ends and respects any mute or pause
changes you made. Other windows can read along and hang up. Ending the call leaves an open
transcript in place. Deleting a call removes its summary and transcript.
The messages in chat remain.

## Settings

The Settings list groups its pages under Interface (Appearance, Display Language, Fonts,
Keyboard, Voice Input, Voice Chat), Code (Files, Language Servers), Server (Name & Icon,
Remote Access, Devices, Notifications), Agent Tools (Approval Model, Browser Use, Web Previews), and
Agents (Codex, Claude, Grok, Antigravity, GitHub Copilot, Muse Code, Goose).
About Caffold comes last, outside them.
While an update waits, an update entry with the green dot comes first, above
the groups, and opens About Caffold. It reads **Caffold update ready** while
this window has a new build to load, and otherwise **Caffold X available**
with the newest release's version.

Settings includes:

- Appearance controls for System/Light/Dark theme, Interface scale,
  Conversation text, and Code text;
- Display Language sets the host’s display language across its open screens.
  The first browser supplies the initial preference. Arabic places navigation
  and panels at the right-hand start of the workspace;
- Fonts, which chooses the Interface and Code fonts this browser draws with,
  lists each preset's upstream project and version, manages downloads with
  **Download**, **Cancel**, and **Delete**, and keeps uploaded fonts with **Upload fonts**. Geist Sans and
  GeistMono Nerd Font are built in; every other font is on the host for every
  browser to choose. An upload takes TrueType and OpenType files: an interface
  font must be variable across weights 400 to 700, and a code font monospaced
  and either variable or a Regular (400) and a Bold (700) file, as the
  Uploaded section says under its heading. A font missing its Bold or Regular
  file waits for it before it can be chosen, and a refused file is listed with
  the reason. When the chosen font is not on the host, still needs a file, or
  this browser cannot read it, the role draws with its built-in font and Fonts
  says so under the choice;
- Keyboard, which turns [keyboard navigation](#keyboard-navigation) on or off
  and lists the shortcuts it provides;
- Files, which orders code file trees and chooses which side those trees and
  the directory picker start on, with a live preview;
- Language Servers, which turns each language on or off, naming its server,
  and lists the running servers with their repository, state, and memory, a
  total, and **Turn off**;
- Notifications controls for the current browser's permission and subscription,
  plus the active browser-installation count, labels, short IDs, and removal;
- Name & Icon, which sets the host's name and its icon: the gray meerkat
  (**Default**) or that meerkat in one of eleven colors of the same lightness,
  shown as a grid of twelve. Browser tabs, the name and icon a browser installs
  Caffold with, notifications, and About show them, and a phone shows the icon
  at the start of the Tasks, Bots, Notes, and Settings headers. A registered browser
  can change them: an icon is saved when it is picked and a
  name with **Save**. An app installed earlier keeps the name and icon it was
  installed with;
- Remote Access status and constrained Tailscale Serve controls, with the ready
  private Tailnet URL, copy/open actions, QR handoff, and same-tailnet guidance;
- Devices, where a registered browser can issue a one-use key, edit a device
  name, or revoke an individual registration. Each entry shows when the device
  registered, its approximate last use, and who issued its key. The issuer is
  **Host** or the issuing device's current name and ID. If that device is
  no longer registered, only its ID appears.
  **Auth log** opens a dialog with the latest 50 authentication events and a
  button to read older events when available. Clearing a name restores the browser
  and OS label. Revoking the current device returns it to registration.
- [Web Previews](#web-previews) for inspecting the server and managing its web previews;
- Voice provider choice among host-local Whisper, OpenAI, Gemini, and Grok, a
  [row for each](#provider-rows-and-keys) with the model it uses, and Keywords,
  one per line, that OpenAI, Gemini, and Grok receive with each recording.
  Whisper's row says whether its model is downloaded, and its button downloads
  the model, cancels the download, or, once confirmed, deletes the model. While
  Whisper is chosen, Keywords says that Whisper does not use them and stays
  editable. A list the server refuses shows the reason between the field and
  **Save keywords**;
- [Voice Chat](#voice-chat), with a switch for the menu and Bot details action
  and a [row for each service](#provider-rows-and-keys) with its models and its
  separate key for calls. OpenAI's key dialog names the permissions the key
  needs. Turning off those entry points keeps an active call on screen;
- Browser Use shows whether the host can run Playwright CLI and its browser,
  saved login profiles, and extra rules. The agent manages profile names and
  purposes in conversation. A person can delete a profile here.
- Approval Model, where Jev or OpenAI is chosen as the approval model from a
  [row for each](#provider-rows-and-keys), and optional extra rules are written
  below both. The chosen model judges to the
  standard of a coding agent's automatic permission mode on its own, holding
  back only what such a mode would stop for; the extra rules only add to that
  standard or take away from it. Rules the server refuses show the reason
  between the field and **Save extra rules**. Saving a key also checks it with
  its provider. A key that was saved and could not be checked keeps its dialog
  open with the reason. Without a key for the chosen model, **Caffold decides**
  stays in every composer's approval-mode list and says what is missing rather
  than disappearing;
- Codex plan usage, credit balance, and rate-limit reset credits as Codex
  reports them, installation readiness and repair
  guidance, runtime status with an explicit confirmed runtime restart
  available while the canonical runtime is ready or requires restart (the
  ready-state action is neutral, while a required restart retains attention
  styling), Updates with the newest Codex release, whether Codex's own
  automatic updates are on, and an explicit confirmed **Update Codex**
  action, and diagnostics, with a **Refresh** action;
- Claude installation status, shown and never gated on: the plan's usage
  windows as the agent itself reports them, the binary's version and path, the
  signed-in account and plan, and the runner's process state, with a
  **Refresh** action; the **Config directory** new Claude Tasks run under,
  directly above the Agent block, saved only once Claude reports a sign-in there
  and empty for Claude's default, which its placeholder names; while another
  folder is saved, **Use default** beside **Save** returns to the default; after
  a save the account and usage are read again; plus an explicit, confirmed
  restart that stops the runner
  and every Claude session it holds, starts a fresh runner on the installed
  binary, makes the model menu offer the models that binary lists, and lets
  conversations resume when their Tasks are opened;
- Grok installation status, shown and never gated on: plan usage as the
  leader reports it, the executable's version and path, the signed-in account
  as the leader confirms it, the leader on Caffold's socket with its own
  build, and the state of Caffold's connection, with a **Refresh** action;
  opening the page starts no leader, session, or turn;
- Antigravity with installed CLI path, version and readiness, CLI sign-in guidance,
  last observed account and plan, and
  one refresh of account, quota and model choices on page entry or **Refresh**;
  entry observes an already running job without starting another, and status
  reads alone start no native job. **Runtime** shows the runner process and
  offers a confirmed **Restart runtime** that ends its sessions and uses the
  installed runner binary while retaining Google sign-in and saved conversations;
- GitHub Copilot shows account allowances under **Usage**, followed by the
  signed-in GitHub account, plan, CLI version and path, and SDK protocol.
  **Service status** opens GitHub Status. **Refresh** reads the account,
  quotas and model catalog again. **Runtime** shows
  the server's Copilot runner and its session count. **Restart runtime**
  asks for confirmation before ending running Copilot turns and starting
  a fresh runner. Tasks can resume their saved conversations. **Models** at
  the bottom lists the available models in catalog order;
- Muse Code with the signed-in account, usage windows when available,
  separate CLI and daemon versions, workspace trust diagnostics and the
  model catalog. **Refresh** queries the same shared daemon.
- Goose with CLI version and path, **Models**, and the dedicated runtime.
  **All** groups models by provider and, within OpenRouter, by model ID prefix.
  Collapsed groups summarize the checked models. **Shown** lists just those
  models directly under each provider. Search works in either view. The count
  beside **Shown** includes the Goose default and stays the same during search.
  Checkboxes control the Task picker for everyone using this server. A supported
  Goose default stays checked. Unchecking another model keeps it available to
  Tasks already using it until they switch. Refresh updates the inventory
  without sending a prompt.
- About Caffold in two sections. **Updates**, the same card as Updates and
  Runtime on the agent pages, shows the version the server runs, the newest
  release linked to its page, and the last update's outcome. Its one button, as
  wide as its label, stands beside the description, or under it where the page is
  narrow. While this window has a new build ready to load, the primary action offers
  **Reload to update** and shows the same progress as the update dialog.
  Otherwise the button reads **Update Caffold** when the server
  offers an update Task, and stays disabled while an update runs. Otherwise it
  reads **Check for Updates** and keeps the last answer visible during the
  check. While GitHub limits requests, the card shows when you can check
  again, disables the check button and links to GitHub's latest release page
  from the latest version row. **Update Caffold** opens a
  dialog with the Start Task dialog's geometry that confirms the update and
  chooses the agent; the Task starts in the update directory with the
  directory's Section's last turn settings when the Task list knows that
  Section. **This window** holds the build list and the shared
  update status, including progress after a reload request. Copied diagnostics
  also include the Caffold version, newest release, last update, private
  handoff node, target and observed worker builds, and navigation-attempt
  count for stalled-update investigation.

The update dialog offers **Later** and **Reload to update**. A request keeps
the dialog open and changes **Later** to **Close**. Both the dialog and About
show **Applying update** with a disabled action and explain that the window
will reload automatically. A delay brings up **Try again**. Closing the
dialog leaves the request in progress.

When the newest update attempt was rolled back or could not be restored, each
browser shows an OK-only dialog once, remembering the attempt in its own
storage.

Normal update checking and readiness are distinct from the viewport-fixed red
build-mismatch alert. That exceptional alert appears only after update checking
has settled without a prepared replacement for a differing server build.

Appearance, Fonts, Keyboard, and Files choices are persisted in browser-local
settings rather than Task or server state. The fonts Fonts offers beyond the
built-in two are kept on the host.

On phones and tablets the page keeps one scale: pinching does not zoom it, and
neither does tapping into a field. Turning the device does not resize the text.
Appearance's Interface scale, Conversation text, and Code text set the sizes
instead. Desktop browsers keep their own page zoom.

Notifications reconcile a browser-owned `PushSubscription` and local
installation ID with server-owned registration or revocation state. Permission
is requested only by the explicit **Enable** action. Removing another browser
revokes that installation; opening Notifications there applies the revocation
locally instead of silently subscribing again.

Remote Access projects the backend-owned Tailscale state and Caffold Serve
operation. Localhost can enable, disable or retry the main and web preview
mappings together. A web preview connection failure leaves a working main URL
visible. If only one connection is disabled, use Disable again to stop the
remaining one. On a remote address the Serve controls are read-only. The
page still shows the ready address and the server's QR code for that URL.
Browser request progress and transport errors remain separate from that
canonical status, so a failed refresh retains the last server-reported state
for context but disables Serve controls until a later status response
revalidates them. The surface does not administer accounts, tailnet membership,
ACLs, arbitrary targets, or Funnel.

Codex, Claude, and Grok Settings each open with plan usage, directly below the
page header. The header holds the page description, a **Service status** link,
and **Refresh**. **Service status** opens that provider's status page in a new
tab: Claude at <https://status.claude.com>, Codex at <https://status.openai.com>,
and Grok at <https://status.x.ai>. On a narrow settings pane the description and
link stay together and **Refresh** moves below them. While Codex readiness
reports a state other than `ready`, its repair guidance sits above usage.

Tasks and Codex Settings present the same backend readiness and restart
outcome. Codex Settings keeps manual restart available for `ready` and
`restartRequired`, confirms the interruption boundary, and refreshes canonical
readiness after success. Refreshed readiness releases the Codex surfaces it
holds. The browser is the complete settings surface, while the macOS menu may
expose a compact control when both surfaces use the same server state and
action.

Codex Settings checks for a newer Codex only when the page opens, on Refresh,
and after a restart or update. **Update Codex** runs Codex's own updater once.
It is available under the same readiness as restart unless the check found
Codex current, asks for its own confirmation, and reports what Codex says it
did, including whether the runtime restarted. A restart and an update never run
together: while one runs, the other is unavailable.
[Codex App Server](../architecture/codex-app-server.md#explicit-update) owns
the update contract.

Claude Settings shows **Updates** between Agent and Runtime: the newest Claude
Code on the channel Claude follows, that channel, and whether open sessions run
another version than the installed one. It checks only when the page opens, on
Refresh, and after a restart or update. **Update Claude Code** runs Claude
Code's own updater once, after its own confirmation, and is available for a
native installation the check did not find current. When the version changed or
an open session runs another version, the update also restarts the Claude
runtime, and the confirmation says so before it runs. A restart and an update
never run together: one asked for while the other runs, from any window, is
refused and says so. [Agent Runtimes](../architecture/agent-runtimes.md#claude-lifecycle)
owns the update contract.

When Codex reports a balance, **Credit balance** follows the usage windows
and shows the number of whole credits remaining, including zero.

Codex Settings lists the rate-limit reset credits Codex reports below its
usage, each with its expiry when Codex gives one. While Codex is ready and
signed in with ChatGPT, **Use this reset** on a listed credit asks Codex to use
that credit; when Codex counts credits it does not list, **Let Codex choose a
reset** asks it to use one of those. Both ask for confirmation first, because
Codex uses a credit only when an eligible rate-limit window can be reset and a
used credit cannot be restored. Each request carries its own idempotency key.
When Caffold cannot confirm the outcome, it offers **Retry previous reset
request**, which sends that same request again so Codex does not use a second
credit for it; the other reset actions stay unavailable until then.

### Provider rows and keys

Voice Input, Voice Chat, and Approval Model list each provider once. Under its
name, a row shows the model or the company it sends to, and whether a key is
saved. On the pages with a choice, pressing the row chooses the provider. One
without a key can still be chosen, and its row then says that it needs one. The
button at the end of the row manages the key and nothing else. Where the row is
narrow, the button shows only its icon.

Without a key, that button opens a dialog to add one. With a key, it opens a
menu with **Replace key** and **Remove key**, each with its own dialog. Removing
asks first and, for the chosen provider, says what stops working. A saved key is
never shown again, and each page keeps its own. Saving or removing a key leaves
the chosen provider as it is and closes the dialog. When the server refuses, the
dialog shows the reason and keeps what was typed. Closing the dialog or leaving
the page discards it.

## Product boundaries

The browser UI does not provide:

- more than one terminal per Task or Section, a terminal beside the
  Conversation, or a terminal size the person drags;
- automatic Task creation from Issue/PR context without an explicit user
  action;
- external-worktree adoption or force cleanup;
- split diff, hunk comments, or durable review annotations;
- a Caffold-owned duplicate of an agent's conversation;
- editing, checklist mutation, or archive controls for current plan documents;
- creating, editing, renaming, moving, or deleting Notes by hand, or Note
  history and restore;
- native agent Plan-mode selection or structured clarification forms;
- changing an existing Task's agent in place.
