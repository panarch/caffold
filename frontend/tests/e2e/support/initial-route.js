import { expect } from "@playwright/test";

// Once health answers, the shell applies the initial route, and that closes any
// keyboard mode or shortcut help already open. On a Task's address the route
// also waits for the Task's detail.
export async function waitForInitialRoute(page) {
  await expect.poll(() => page.evaluate(() => {
    const snapshot = document.querySelector("caffold-app-shell")?.foregroundRecoverySnapshot;
    return snapshot?.lastTrigger === "bootstrap" ? snapshot.generation : 0;
  })).toBeGreaterThan(0);
}
