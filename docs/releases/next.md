# Caffold v0.37.0

Play audio and video without leaving Caffold. On your Bot’s board, arrows connect whole stages of a project, and tighter card spacing makes parallel work easier to spot.

> **Board connections** — The upgrade removes labels from connections but keeps the connections and all issue labels. Record any connection labels you need before updating.

> **If you might return to v0.36.0**, stop Caffold and back up its data directory before updating. The older app can’t open the upgraded Task store.

## Play audio and video in Preview

Open a file from **Task Files**, **Bot Files**, or a conversation link and press **Play**. Videos stream, so you can skip to a scene before the whole file downloads. Switching files or leaving Review stops playback.

- **Audio** — WAV, M4A, MP3, AAC, and FLAC
- **Video** — MP4, M4V, MOV, and WebM

If your browser can’t play the file, choose **Download** in the file details.

## Connect lists, boxes, and issues

- **Nested boxes** — Ask your Bot to group lists and smaller boxes inside a larger box.
- **Arrows between stages** — Connect a list to a box or an issue. The arrow stays with the list as cards move or close.
- **Tighter card spacing** — If a box holds a single unbroken row or column of cards with no arrows between them, the cards sit closer together. Connect any two and the whole group spreads out to make room for arrows.

Try asking your Bot to organize a demo review.

> Put the Review list, the Playback checks box, and the “Publish the demo” issue inside a Lumen demo box. Connect them in that order.

![The Review list points to Playback checks, where two cards sit close together in one column. An arrow leads from that box to Publish the demo.](assets/lumen-demo-workflow.webp)

In **Playback checks**, the compact column shows two checks you can do in either order. Listen for clipping in the audio and check the timing of the captions.

To follow a connection back, open **Publish the demo** and select **Playback checks** under **Incoming connections**.

## Ask a Bot to create another Bot

Give the new Bot its first assignment in the same request.

> Create a Bot for release checks and ask it to find the Tasks testing video playback.

If you leave out the assignment, the new Bot waits for your first message.

## Other improvements

- Caffold can **reopen faster in Chrome** and other Chromium-based browsers when its files are cached.
- **Track update progress** after choosing **Reload to update**. If it takes more than five seconds, you can choose **Try again**.
- **Update Claude Code** directly from **Settings → Claude** if you used Claude’s native installer.
- **Review earlier versions of a scheduled prompt** in **Automation**, even before the first run. Open a schedule and choose **Previous version**. Older schedules without a recorded link won’t show this option.
- **Stop or restart an external server** from the macOS menu bar. Caffold shows **External** only when it verifies your account, the app’s server executable, and matching launch settings, including the address, port, and data directory. Restart puts the new server under the app’s control. Quitting leaves an external server running.

### Fixes

- **Reopen a conversation** once the connection recovers or another Codex session releases the thread. Choose **Retry** or open the Task again.
- **Earlier messages** load correctly even when status or approval updates arrive.
- **Task status** shows running work or pending approvals even if you haven’t read the previous result.
- **Board arrows** avoid box titles.
- The **minimap** appears on the same side as its button in right-to-left layouts.
- **Escape** returns keyboard focus to the workspace from the Bot composer.
- **Action Hints** skip board items hidden behind the floating conversation.
- In WebKit, the list and viewer headers in **Bot Files** line up.
- **GitHub PR Files** uses the same header height as Git.
- **Notification settings** no longer claim that alerts exclude generated content. Completion notifications can show the start of a reply.
- We corrected **notification translations** in ten languages.

## MCP compatibility

These changes affect automations that call Caffold’s MCP tools directly.

- **Board connections** — In `update_board`, replace `sourceIssueId` with `sourceNodeId` and `targetIssueId` with `targetNodeId` in both `setEdges` and `removeEdges`. Omit `labelId` from `setEdges`.
- **Scheduled prompts** — `list_schedules` and `list_schedule_runs` no longer return `prompt`. Pass the value of `schedules[].scheduleId` or `runs[].schedule.scheduleId` as `scheduleId` to `read_schedule`.
