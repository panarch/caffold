# Caffold v0.40.1

This patch fixes misleading approval badges and web preview links that could break when you switched devices. It also adds a month picker to Calendar.

## Improvements

- **Automatic approvals** — In **Caffold decides** mode, approvals linked to a command have moved from separate chat entries to that command’s output. If an agent retries a command, choose **View output** to see which attempt the model approved and when.
- **API keys** — **Voice Input**, **Voice Chat**, and **Approval Model** now group each provider’s key status and controls on one row. Caffold asks before removing a key.
- **New Task** — Three example requests replace the two-step worktree guide. They cover fixing a bug in a separate worktree, planning a change, and comparing designs in a web preview.
- **Button icons** — More buttons have icons, including **Cancel** and **Save** when you edit a device alias.
- **Month picker** — Select the month and year above the calendar to jump directly to another month. The arrows inside the picker change the year. **Today** is at the bottom.

![Calendar’s month picker shows all twelve months of 2027, with April selected and Today at the bottom.](assets/v0.40.1/calendar.webp)

## Bug fixes

- **Approval badges** — The yellow badge no longer flashes during automatic review. It appears only when a Task or Bot needs your approval.
- **Web preview links** — When you use [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) for remote previews, new links in Bot and Task replies open correctly on both your computer and your phone. If an older link points to your computer’s local address, choose the preview in **Settings → Web Previews** (formerly **Previews**).
- **[Goose](https://goose-docs.ai/) models** — A slow response from this coding agent could hide available reasoning levels. Caffold now checks the selected model separately. If the check fails, choose **Retry** in the model menu.
- **Images in Review** — Reopening an image no longer flashes a broken image icon while the file loads.
- **Calendar on phones** — On narrow screens, the Bot filter moves below the title so it no longer covers **Switch conversation** when you enlarge the text.
