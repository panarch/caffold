# Caffold v0.39.0

**Voice Chat** lets you call a Bot from your phone or computer. Your Bot can use its usual tools while you talk, so you can manage Tasks, update your board, and make decisions by voice.

## Call a Bot

Choose an idle Bot in **Bots → Voice Chat → Contacts**, or select **Call** in **Bot details**. Your Bot can pick up where you left off in recent chats and calls.

- **Manage Tasks** — Start a Task, check its progress, or give it new instructions while it runs. Try “Tell the rewards Task to check older save files too.”
- **Update your board and schedule follow-ups** — “Link the rewards Task to the duplicate payout issue and check on it tomorrow at 9 a.m.”
- **Edit notes** — “Add this rule to the design note. A cast in the moon’s reflection earns the third star.”
- **Delegate to another Bot** — “Ask QA to open the night chest and reconnect twice. Check for a second payout.” Keep talking while QA works. If you hang up, you can read the reply in chat or ask about it on your next call.
- **Review approvals** — Ask “What needs my approval?” Your Bot can read out requests from other Bots and Tasks across workspaces. Pick one of the available options by voice or leave the request pending.

![Game planner has sent a reconnect test to QA. The caller asks about pending approvals and allows QA to run the test once.](assets/v0.39.0/voice-call.webp)

## Set up Voice Chat and choose a voice

In **Settings → Voice Chat**, add an OpenAI, Google, or Meta API key, even if you already use Voice Input. OpenAI keys need write access to Live and Responses.

In the **Call** dialog, choose a **Voice model** and **Preview language**. Compare samples with the play buttons, select a voice, then tap **Start call**. Each Caffold server supports one call at a time.

![The Call dialog for Game planner shows a voice model, English previews, Marin selected, and a play button beside each voice.](assets/v0.39.0/choose-voice.webp)

Once you connect, Caffold remembers your choice for that Bot. Your provider may charge for calls and new samples. You can replay saved samples across devices.

## Keep working during a call

**Call bar** — Close the call details to use chat or switch Tasks without hanging up. Select the Bot’s name in the call bar to reopen the live transcript.

![The call bar stays above Game planner’s chat while you read QA’s test steps and type a save file name.](assets/v0.39.0/call-bar.webp)

- **Chat during a call** — Ask for test steps in writing or paste a log. If you dictate a message, Caffold stops sending your microphone audio to the call and lowers the Bot’s volume until you finish.
- **Audio controls** — Mute your microphone to keep listening, or pause both sides of the call. Use **Call device** to switch microphones when your browser offers more than one.
- **Picture-in-Picture** — On supported browsers, select **PiP** to keep the call visible over other windows. The bars follow the Bot’s voice. The microphone icon shows your input level.

![Picture-in-Picture shows Game planner, the elapsed call time, incoming speech levels, and microphone status.](assets/v0.39.0/picture-in-picture.webp)

## Revisit a call

Open **Voice Chat → Recent calls** to browse calls by day. Select a call to read its summary and transcript, or use the phone icon to call the Bot again. In chat, select **Voice call ended** to jump straight to the transcript.

![Recent calls groups conversations by date, with a summary and a call button for each Bot and a trash button for each day.](assets/v0.39.0/recent-calls.webp)

**Delete calls** — Open a finished call and choose **Delete**, or use the trash icon beside a date to remove that day’s finished calls across Bots. Chat messages stay in place.

**Call privacy** — Caffold stores text transcripts and discards call audio. Your voice service receives microphone audio, background from the Bot, and excerpts from recent chats and call transcripts with that Bot, even if you switch providers.

## Workspace redesign

Caffold has a new look in both light and dark mode. Subtle changes in color and shadow separate the sidebar, conversation, and floating panels. Buttons now use soft fills with fewer outlines.

![In dark mode, the Bots sidebar and the floating message box stand out from Game planner’s conversation. The toolbar buttons have soft gray backgrounds.](assets/v0.39.0/workspace.webp)

On phones, the navigation tabs float over the list as you scroll. At the end of the list, the last row sits just above the tabs.

![In light mode on a phone, a navigation bar floats over the Bot list. Bots is selected alongside Tasks, Notes, and Settings.](assets/v0.39.0/mobile-tabs.webp)

## Other improvements

- **Keyboard focus** — A single ring highlights the focused control. Press `Esc` to clear focus when there’s nothing left to close.
- **Bot and Task names** — The start of a long name stays visible even when the text and interface run in opposite directions. Voice Chat aligns names with the call status, and Picture-in-Picture keeps leading emoji in place.
- **Task Sections** — Archiving the last active Task keeps the Section and its **New Task** button in place.
- **Boards** — Cards and lists line up across nested boxes. A tall card elsewhere no longer pushes rows apart inside a box.
- **Model picker** — Reasoning levels and speeds line up on narrow screens and adapt to larger text.
- **Calendar** — In Korean, the Bot filter now uses the same name for Calendar as the Bots list.
- **Claude Code** — This update automatically restarts the Claude Code runtime once. To avoid interruptions, answer pending questions and approval requests, then let Claude Code finish its work, including background tasks, before updating. On later server restarts, Caffold can recover missed output and pending requests from sessions that stay active.
