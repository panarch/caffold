# Keyboard navigation

Every action in Caffold works from the keyboard. If one doesn't, that's a bug.
The keys below work whenever you are not typing in a field, and the
[key combinations](#key-combinations) work everywhere, even in the terminal.
Selecting text and zooming the page are left to the browser, as on any other
page.

## Choose an action: <kbd>F</kbd>

Press <kbd>F</kbd> and short codes appear on the actions you can take in the
current place: the workspace, or the dialog or popover that is open. Type a
code to run its action. While you are typing, or in the terminal, use its
[key combination](#key-combinations) instead.

![Action codes over a Task conversation](assets/screenshots/action-hints-light-desktop.png#only-light)
![Action codes over a Task conversation](assets/screenshots/action-hints-dark-desktop.png#only-dark)

- <kbd>Backspace</kbd> removes the last letter you typed.
- <kbd>Esc</kbd> leaves without choosing.

## Scroll an area: <kbd>S</kbd>

Press <kbd>S</kbd> to put codes on the areas that scroll, then type a code to
choose one. In the chosen area:

| Keys | Scrolls |
| --- | --- |
| <kbd>J</kbd> / <kbd>K</kbd> | down or up a little |
| <kbd>D</kbd> / <kbd>U</kbd> | down or up by half the area |
| <kbd>H</kbd> / <kbd>L</kbd> | left or right |

Press <kbd>S</kbd> to choose another area, <kbd>F</kbd> to switch to actions,
or <kbd>Esc</kbd> to stop scrolling.

## Go to a definition: <kbd>G</kbd>

In a file whose repository has [language servers](review/changes.md#go-to-a-definition)
on, press <kbd>G</kbd> and codes appear on the names you can look up, with
the code around them dimmed. Type a name's code to open its menu with **Go to
definition** chosen, then press <kbd>Enter</kbd>, or <kbd>Tab</kbd> to
**Find references**.

![Codes on the names in a diff, with the code around them dimmed](assets/screenshots/review-name-hints-light-desktop.png#only-light)
![Codes on the names in a diff, with the code around them dimmed](assets/screenshots/review-name-hints-dark-desktop.png#only-dark)

## Switch Tasks: <kbd>T</kbd>

On the Tasks screen, <kbd>T</kbd> opens the Task Switcher with codes already on
its rows. It lists your [pinned](tasks/sections.md#pin-a-task) Tasks first and
then the rest. Each part starts with Tasks that haven't finished a turn yet,
then the most recently finished, so a Task you just started or just heard back
from is near the top. Type a row's code, or choose a
row, to open that Task. The **Switch task** button, the clock at the top of the
Task list, opens the same list.

![The Task Switcher](assets/screenshots/task-switcher-light-desktop.png#only-light)
![The Task Switcher](assets/screenshots/task-switcher-dark-desktop.png#only-dark)

## Leave a field: <kbd>Esc</kbd>

While you are typing a prompt, the keys go into the prompt. Press <kbd>Esc</kbd>
to leave the prompt, and the keys work again. In the terminal, <kbd>Esc</kbd>
goes to the program there; leave with <kbd>⌘</kbd>+<kbd>J</kbd> or
<kbd>Ctrl</kbd>+<kbd>&#96;</kbd> instead.

## Shortcut help: <kbd>?</kbd>

<kbd>?</kbd> opens the list of keyboard shortcuts from anywhere, including in
the middle of choosing an action or scrolling. Inside the list,
<kbd>F</kbd> reaches its close button and <kbd>S</kbd> scrolls it. Press
<kbd>?</kbd> or <kbd>Esc</kbd> to close it.

![Keyboard shortcut help](assets/screenshots/keyboard-shortcuts-light-desktop.png#only-light)
![Keyboard shortcut help](assets/screenshots/keyboard-shortcuts-dark-desktop.png#only-dark)

## Key combinations

These keys work while you are typing, in the terminal, and when keyboard
navigation is off. Each action has two: the first line for keyboards with
<kbd>⌘</kbd>, the second for keyboards without it, such as on Windows, Linux,
or Android.

| Keys | Does |
| --- | --- |
| <span class="cf-keys"><kbd>⌘</kbd>+<kbd>J</kbd></span><br><span class="cf-keys"><kbd>Ctrl</kbd>+<kbd>&#96;</kbd></span> | opens the [terminal](tasks/terminal.md) of a Task or Section, or goes back from it |
| <span class="cf-keys"><kbd>⌘</kbd>+<kbd>B</kbd></span><br><span class="cf-keys"><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd></span> | shows or hides the side panel, wherever the button in the top-left corner can |
| <span class="cf-keys"><kbd>⇧</kbd>+<kbd>⌘</kbd>+<kbd>F</kbd></span><br><span class="cf-keys"><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd></span> | puts codes on the actions, as <kbd>F</kbd> does |

## Turn it off

Keys with <kbd>Ctrl</kbd>, <kbd>Alt</kbd>, or <kbd>⌘</kbd>, and keys typed
while an input method is composing, always go to the browser, except the key
combinations. To give every single key back to the browser as well, turn off
**Keyboard navigation** in **Settings → Keyboard**, which also lists all the
shortcuts. The key combinations keep working, since they are the only way out
of the terminal from the keyboard.
