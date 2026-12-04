# Settings

Open **Settings** at the bottom of the navigation pane. What you set in
**Appearance**, **Fonts**, **Keyboard**, and **Files** is saved in each
browser; everything else is saved on the host.

![Settings → Appearance](../assets/screenshots/settings-appearance-light-desktop.png#only-light)
![Settings → Appearance](../assets/screenshots/settings-appearance-dark-desktop.png#only-dark)

## Appearance

**Theme** is **System**, **Light**, or **Dark**. **Interface size** scales
controls and interface text, while **Conversation text** and **Code text** set
the size of conversations and of code, diffs, and command output. **Reset all**
returns to the defaults.

## Display language

Caffold chooses the initial display language from the first browser's preferences
and saves it on the host. Changes under **Interface → Display language** take
effect immediately in open Caffold windows on every connected device.
With Arabic selected, navigation and panels start on the right. Code, diffs,
and the terminal still read from left to right.

## Fonts

**Interface font** and **Code font** choose the fonts this browser uses, with a
sample below them. Geist is built in, and the code fonts under **Nerd Fonts**
also draw the icons and Powerline symbols that terminal prompts use.

Other fonts are kept on the host for every browser. **Download** fetches one of
the presets from the project and version shown beside it. Once downloaded,
every browser uses the copy on your host. **Upload fonts** adds your own TTF or OTF files: a
variable font, or a monospaced code font's Regular (400) and Bold (700) files.
Each section says what it holds, and **Uploaded** lists which files Caffold
uses.

![Settings → Fonts](../assets/screenshots/settings-fonts-light-desktop.png#only-light)
![Settings → Fonts](../assets/screenshots/settings-fonts-dark-desktop.png#only-dark)

## Keyboard

Turns **Keyboard navigation** on or off and lists its shortcuts. See
[Keyboard navigation](../keyboard.md).

## Files

Sets the order and direction of file trees in Working Tree, Branch, Git, and
GitHub. The direction also applies to the working directory picker. Trees
start on the left by default, including when the app uses Arabic. Choose
**Right to left** to start them on the right. The preview shows both choices
as you change them.

## Language Servers

Turns on the languages whose names you can
[look up in Review](../review/changes.md#go-to-a-definition): Rust and
TypeScript/JavaScript, each with the server it uses. **Running** lists the
servers that are on, with their memory and a **Turn off** button. A server
that isn't installed is installed from the Task details of a repository that
uses it; see [Turn it on](../review/changes.md#turn-it-on) for the whole
setup.

## Name & Icon

Sets the **Name** and icon that browser tabs and installed apps show for this
host. Choose a color, or **Default** for the gray icon.

![Settings → Name & Icon](../assets/screenshots/settings-name-and-icon-light-desktop.png#only-light)
![Settings → Name & Icon](../assets/screenshots/settings-name-and-icon-dark-desktop.png#only-dark)

## Notifications, Remote Access, and Voice Input

- [Notifications](../get-started/notifications.md): this browser's notifications,
  and every browser that receives them.
- [Remote Access](../get-started/other-devices.md): the private address for your
  other devices.
- [Voice Input](../voice-input.md): how dictation becomes text.

## Approval Model

The approval model **Caffold decides** asks, Jev or OpenAI, an API key for each,
and the extra rules. See
[Caffold decides](../tasks/caffold-decides.md#set-it-up).

## Codex, Claude, and Grok

The Codex, Claude, and Grok pages open with your plan's usage as the agent reports it,
followed by what Caffold found: the installed version and path, the signed-in
account, and the state of the process Caffold talks to. **Service status**
opens the provider's status page, and **Refresh** reads everything again.
Status refreshes when you enter the page or return to the window. It does not
refresh periodically while you leave the page open; use **Refresh** to read it
again. Codex's newest release is checked on entry, return, Refresh, and after a
runtime restart or update.

- **Codex** identifies the running **App-server version** and shows the
  **Installed App-server version** when it differs or the running version is
  unknown. **CLI and diagnostics** lists the CLI version and path, its minimum
  supported version, and the App-server path. The CLI connects to and manages
  the App-server; their versions can differ. Codex also says how to fix an
  installation that is not ready, and offers **Restart runtime** and
  **Update Codex**. See
  [Updates](updates.md#codex).
- **Claude** offers **Config directory**, the folder Claude Code keeps its
  sign-in, settings, and conversations in (the same folder as
  `CLAUDE_CONFIG_DIR`). Leave it empty for the default. Caffold saves a folder
  only when Claude Code is signed in with it. New Tasks use the folder set when
  they are created; existing Tasks keep theirs. Claude also offers **Restart
  runtime**. See [Updates](updates.md#claude-code-and-grok).
- **Grok** shows Caffold's Grok leader and the connection to it.

### Codex reset credits

When Codex has rate-limit reset credits, **Settings → Codex** lists them under
the usage, each with its expiry.

![Codex usage and two reset credits](../assets/screenshots/settings-codex-light-desktop.png#only-light)
![Codex usage and two reset credits](../assets/screenshots/settings-codex-dark-desktop.png#only-dark)

**Use this reset** asks Codex to use that credit to reset an eligible usage
limit. It asks for confirmation first, because a used credit cannot be
restored. If Codex counts credits it does not list, **Let Codex choose a reset**
uses one of those. If Caffold cannot confirm what happened,
**Retry previous reset request** sends the same request again, and Codex will
not use a second credit for it.

## Antigravity

The Antigravity page shows your **Usage** for each model group with its reset
time, the installed **CLI**, the **Google account** and its plan, and whether
the **Models** catalog is loaded. Caffold reads them when you open the page and
when you choose **Refresh**, without sending a prompt to a model.
**Service status** opens Google AI Studio's status page. If you are not signed
in, run `agy` on the host; see
[Set up your agents](../get-started/agents.md#antigravity).

**Runtime** shows Caffold's Antigravity runner, the process that keeps
Antigravity sessions going: whether it runs and its process ID, the
**Sessions** it holds, its build, and its **Idle timeout**.
**Restart runtime** asks for confirmation, ends running Antigravity turns, and
starts the runner again from the installed Caffold. Saved conversations and
the sign-in remain; open a Task to resume its conversation.

![Antigravity runtime status and restart control](../assets/screenshots/settings-antigravity-runtime-light-desktop.png#only-light)
![Antigravity runtime status and restart control](../assets/screenshots/settings-antigravity-runtime-dark-desktop.png#only-dark)

## GitHub Copilot

**Usage** shows the allowances GitHub reports for the signed-in account. For
a finite allowance, read the amount used, the limit, the percentage remaining
and the reset date when available. GitHub can report **AI credits**, **Chat**
and **Code completions** separately. An unlimited allowance reads **Unlimited**.

**Agent** shows the GitHub account, its plan, the CLI version and path Caffold
uses, and the SDK protocol. Choose **Refresh** after signing in, switching
accounts or updating the CLI. **Service status** opens GitHub Status.

![Copilot account allowances, plan and installed CLI path](../assets/screenshots/settings-copilot-light-desktop.png#only-light)
![Copilot account allowances, plan and installed CLI path](../assets/screenshots/settings-copilot-dark-desktop.png#only-dark)

**Runtime** shows the Copilot runner shared by all Tasks on this Caffold
server, its process ID, session count, build and idle timeout. To use an
updated CLI in existing Tasks, choose **Restart runtime** and confirm. This
ends running Copilot turns. Open a Task to continue its saved conversation
with the installed CLI and the same GitHub sign-in.

**Models** at the bottom lists the models available to the account. Choose a
model when you open **New Task**.

![Copilot runner and available models](../assets/screenshots/settings-copilot-models-light-desktop.png#only-light)
![Copilot runner and available models](../assets/screenshots/settings-copilot-models-dark-desktop.png#only-dark)

## About Caffold

**Updates** shows the version of Caffold, the newest release, and how the last
update ended. **Check for Updates** looks for a new release right away. When
Caffold can install one, the button becomes **Update Caffold**, which starts an
update; see [Updates](updates.md#caffold).
The page reads its server and update status on entry and when you return to
the window. These reads can use cached release information and do not repeat
periodically while the page stays open.

**This window** shows the build this window runs. **Reload to update** loads a
new version into this window, and **Copy diagnostics** copies the details to
include in a bug report.
