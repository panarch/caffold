# Caffold v0.40.0

You can now **self-host Caffold with built-in device authentication**. Use your own HTTPS address to run Tasks and review changes from your phone or laptop. You choose which devices can access your files and coding agents.

## Manage access to your workspace

**After updating**, pair the devices you already use, including the computer running Caffold. Each browser needs its own one-time key. Pair only devices you trust with full access to your server.

- **First device** — Run `caffold auth pair` on the Mac or Linux host as the user who runs Caffold. On macOS, you can also choose **Devices → Add Device…** from the Caffold menu bar.
- **Additional devices** — Choose **Settings → Devices → Add device** on any paired device. For example, you can get a key on your phone to connect a laptop while you’re away from the host.

On the device you’re adding, enter the key within five minutes and choose **Connect**.

In **Settings → Devices**, use **Edit alias** to give each device a recognizable name. You can see roughly when you last used it and check **Auth log** for recent registrations.

![Devices shows a Mac and a phone it registered. The phone’s menu offers Edit alias and Revoke device.](assets/v0.40.0/devices.webp)

If you lose your phone, open **Devices** on your computer and choose **Revoke device** for each browser you paired on the phone. Your Tasks keep running. If you enabled push notifications, remove the phone’s subscriptions separately in **Settings → Notifications**.

## Create and revisit web previews

Ask a Bot or Task to show you a design or compare options on a page you can keep open beside the conversation.

> Make a web preview comparing the lake loop and the ridge trail. Show distance, elevation gain, and hiking time side by side.

![Example web preview comparing a 5.2 km lake loop with 90 m of climbing and a 7.8 km ridge trail with 410 m of climbing.](assets/v0.40.0/trails.webp)

Open the link in the reply. To revise the preview, try “Highlight the route we can finish in under two hours.” Once the edit is ready, refresh the same tab.

- **Reopen a preview** — Choose **Previews** in **Bot details** or **Task details** to open a page or copy its link.
- **Browse all previews** — If you forget which conversation a page came from, open **Settings → Previews**. Pages are grouped by Bot or Task, including archived Tasks.

![Settings groups the route comparison and packing list under the Trail planner Bot and a mobile layout preview under the Task that created it.](assets/v0.40.0/previews.webp)

**Delete a preview** — Choose **Delete** beside the title to remove the page and its files. Deleting a conversation also removes its previews.

## Use Goose with your existing models

You can now use **[Goose](https://goose-docs.ai/)**, an open-source AI agent, in Tasks and Bots. Caffold uses the local and hosted models you’ve configured in Goose, so you don’t have to set up your providers again.

Configure Goose CLI 1.64.0 or later on the host, then choose **Goose** when you start a Task or create a Bot.

In **Settings → Goose → Models**, check the models you want in the picker across this server. Select **Shown** to review the list. Tasks already using a model can keep using it if you hide it.

![Goose model settings show the default model, one checked Ollama model, and a second Ollama model left out of the picker.](assets/v0.40.0/goose.webp)

## Change agent settings between turns

**Save a change without sending a message** — In an idle Task or Bot, choose a different **model**, **reasoning effort**, **speed**, or **permission mode** from the options your agent supports. Caffold saves the setting as soon as the agent confirms it. For example, switching a Bot’s model changes its default for future requests, including scheduled reviews.

**Delegate a settings change** — Ask a Bot to adjust an idle Task or another Bot without starting a new turn there. Try “Set reasoning effort to high for the route cards Task.”

## Review and download files

- **File details in Diff and Visual** — In **Working Tree** and **Branch**, open **File details** while comparing a changed file. You can check the current file’s format, size, and modification time or download it without switching to **Source** or **Preview**.
- **Download from the preview notice** — When Review or Bot Files can’t preview a file such as an APK or a text file over 1 MB, choose **Download** right in the notice. You can skip **File details**.

## Other improvements

- **Confirmation dialogs** — An accidental tap outside a prompt no longer cancels your choice or postpones an update.
- **Keyboard focus** — Form dialogs now open with focus on the dialog itself or a text field, so the first button no longer looks selected.
- **Phone headers** — The startup screen and page headers now match the status bar’s background.
- **iPhone tabs** — The floating tabs sit farther in from the screen’s rounded corners.
- **macOS menu bar** — The shorter menu groups Tailscale controls under **Remote Access** and agent details under **System Status**.
- **Gemini Voice Chat** — The thinking level has changed from low to high for calls and newly generated voice samples.
- **Claude Code** — Fixed a case where a local Bash or Monitor command running in the background could block your next message after a Caffold server restart.
- **Startup** — A progress bar appears if Caffold takes a moment to check your session.
- **Safari** — Fixed a bug that could make a spinner look frozen when a row’s background changed.
- **Installed app** — Fixed a bug that could stall an update when you opened a notification.
- **Update checks** — If GitHub limits requests, **About Caffold** and the macOS menu bar show when you can check again.
