# Mobile and PWA Testing

Start an [isolated development server](../../CONTRIBUTING.md#run-a-development-server)
on `127.0.0.1:5177`. Use the test data directory for both the server and
the pairing command. Keep the HTTP listener private.

## Device registration through an HTTPS proxy

You can test this path entirely on the host. Point a test HTTPS hostname
at a local [reverse proxy](../architecture/security-and-approvals.md#trust-boundary)
that forwards to the development server. Open the same HTTPS address in
two browser profiles with separate cookie stores.

1. Register the first profile with the key from the development server.
   From **Settings → Devices**, issue a key for the second profile.
2. In the second profile, check that a same-origin GET to
   `/api/server/bootstrap` returns 401 before registration and 200 after
   entering the key. Open a terminal in a test Section.
3. Revoke the second profile from the first. Check that the second profile's
   live updates and terminal connection close and the same GET returns 401.
   The first profile should still open **Devices → Auth log** and show
   the registration and revocation.

To check web previews there, forward a second port of the same hostname to the
preview listener on `127.0.0.1:5180`. Save that port in **Settings → Web
Previews** and open a registered preview. The same page on
`http://localhost:5177` should keep the local preview address.

## Phone and preview access through Tailscale Serve

On a dedicated test host, check `tailscale serve status` first. Use only
free ports. Remote Access in local Settings selects a free preview port
starting at 8443 and reuses an existing preview mapping. For manual testing,
substitute the free preview port in both the setup and cleanup commands.

```sh
tailscale serve --bg --yes --https=443 http://127.0.0.1:5177
tailscale serve --bg --yes --https=8443 http://127.0.0.1:5180
```

Open the HTTPS MagicDNS address from a device on the same tailnet:

```text
https://<machine-name>.<tailnet-name>.ts.net/
```

Register the browser with a key from the test server. If the installed
PWA uses a separate cookie store, register that instance with a fresh
key. Check that an unregistered profile receives the entry screen
without the app scripts or fonts.

Open a Bot or Task preview on the phone. Its link uses the same host with
the selected preview port. Edit an asset and refresh the preview. Check
`tailscale serve status` again before removing only the mappings created
for this test.

```sh
tailscale serve --yes --https=8443 off
tailscale serve --yes --https=443 off
```

Important boundaries:

- This test uses tailnet-only Tailscale Serve. Keep the test fixture private.
- Caffold stays bound to `127.0.0.1`; the browser receives a secure HTTPS origin
  through Tailscale.
- Tailscale HTTPS requires MagicDNS and HTTPS certificates for the tailnet.
- The service is not public, but the `machine.tailnet.ts.net` certificate name
  can appear in Certificate Transparency logs. Avoid sensitive machine names.
- Use isolated development data. Do not point a test server at the installed
  application's Redb directory.

## Android installed-PWA foreground recovery smoke tests

Use an installed Android PWA connected to the isolated HTTPS origin. Keep a
second browser client available so Task state can change while the installed
PWA is backgrounded.

### Ordinary foreground return

1. Open a managed Task detail in the installed PWA. Leave a recognizable
   Composer draft, scroll the conversation away from its initial position, and
   select a review file when the Task has review content.
2. Switch to another Android application without closing Caffold. From the
   second client, rename or reorder the managed Task and advance its active
   turn so both the Caffold navigator ledger and the selected agent's runtime
   projection change.
3. Return through the Android recent-apps screen. Without tapping Retry or any
   Caffold control, verify that readiness is current, the renamed/reordered list
   appears, and the Task status, final response, list transport, and detail
   transport reconcile.
4. Verify that the selected route, Composer draft, conversation scroll, and
   selected review state remain useful. A transient reconnecting notice must
   not clear the loaded list or detail.
5. Read the return's `foreground recovery from` line in the server log. Its
   `notice` steps show how long any reconnecting notice stayed, and its
   `connections` show whether a fresh live connection answered at once. A
   record whose `end` is `settled` goes out as it ends unless its delivery
   fails or another delivery is under way. When it went out at once, the
   return began at the line's time minus its `endedMs`, and the
   `live connection` lines from the same browser after that moment show when
   each of its live connections reached the server. A
   `/api/live/<connectionId>/subscriptions` path in its `requests` names the
   line of a connection that answered.

### Offline and online

1. Keep the loaded Task visible and enable Android airplane mode.
2. Verify that one viewport-level **No network connection** notice appears
   without a spinner or Retry and that the loaded list, detail, and Composer
   draft remain useful. The browser may report definite offline state
   immediately or after one canonical request confirms the network failure.
3. Disable airplane mode. Without tapping Retry or another Caffold control,
   verify that one automatic recovery reconciles status, list, and detail and
   then removes the notice.

### Notification activation

1. Background an existing Task client and complete its active turn from the
   second client.
2. Tap the system notification for that same Task.
3. Verify that Android focuses the existing client, keeps the matching Task
   route, and reconciles status, list, and the final response without another
   click or duplicate navigation.
4. Leave that client backgrounded on the same Task, complete the active turn of
   a different managed Task from the second client, and tap its notification.
5. Verify that the focused client moves to the notified Task without a
   bootstrap pass, and that the Android Back gesture returns to the Task the
   client showed before the notification.

### Fresh document reconstruction

When Android discards the PWA process, reopen the previous Task route and
verify that normal bootstrap reconstructs readiness, list, selected detail, and
transports. A discarded document has no callback and must not depend on the
foreground recovery state retained by the previous page.

## Android installed-PWA update handoff smoke test

1. Keep installed Caffold build A open, replace the server with build B, and
   wait for **Update ready** with **Prepared update: Ready** in About Caffold.
2. Tap **Reload to update** in the dialog. Confirm that the window reloads
   once, the dialog is gone and About Caffold reports UI build B.
3. Repeat from build A while interrupting the first navigation. Check for
   **Applying update**, then **Try again** after five seconds. Close the
   dialog, confirm that About Caffold still offers **Try again**, and tap
   it. Verify that the window reaches build B.
4. Repeat once more, terminate the installed PWA after the failed navigation,
   and reopen it. If build A is restored, verify that update readiness is
   reconstructed and that tapping **Reload to update** reaches build B.
5. If any step stalls, copy About diagnostics during the stall or after recovery
   in the same tab. Include the Android and Chrome versions with the report.

## Web Push smoke test

Use the HTTPS PWA origin above because remote browsers require a secure context
for Service Worker and Push APIs. Confirm that the host can make outbound HTTPS
requests and that notifications are enabled for the browser in the device's
system settings.

1. Use a fresh browser installation, or explicitly Disable a previous
   subscription. Open **Settings → Notifications** and verify the disabled
   state. On iOS, add Caffold to the Home Screen before continuing.
2. Select **Enable** and accept the browser permission prompt if permission has
   not already been granted. Verify that the page shows **Subscribed**, marks the
   row as **This browser**, and displays a stable short installation ID.
3. Complete, fail, or interrupt a managed Task turn. Verify that the
   notification names the Task. For a completion with a final answer identified
   in the live stream, verify that the body shows the answer preview. Verify
   that a notice without a preview shows the terminal status. Exercise one Task
   per installed agent and repeat while Caffold is foregrounded.
4. Ask a Task for work the agent must request approval for, and close the PWA
   while the request is pending. Verify that one `Approval required`
   notification names the Task and nothing of the request, and that tapping it
   opens the Task with the request still waiting. Answer it from another
   browser, then reopen the Task from the notification and verify that it shows
   the answered request rather than a pending one.
5. Start another managed turn, close the PWA before the turn finishes, and keep
   the backend running. Verify that the notification still arrives and clicking
   it opens the matching `/tasks/<conversation-id>` route.
6. Restart the Caffold backend, reopen Notifications, and verify that the same
   installation and subscription remain active.
7. Subscribe another browser, remove it from the first browser's installation
   list, then open Notifications on the removed browser. It should reconcile to
   Disabled and unsubscribe locally rather than silently registering again.
8. Select **Disable** on the current browser and verify that its active row is
   removed. Reopening Notifications must remain Disabled until another explicit
   Enable action.

Provider delivery is best-effort. A turn completed or a question asked while the
backend is stopped is intentionally not caught up after restart.
