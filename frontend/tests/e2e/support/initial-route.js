import { expect } from "@playwright/test";

// Once health answers, the shell applies the initial route, and that closes any
// keyboard mode, shortcut help or list menu already open and folds the New Task
// directory. On a Task's address the route also waits for the Task's detail.
export async function waitForInitialRoute(page) {
  await expect.poll(() => page.evaluate(() =>
    document.querySelector("caffold-app-shell")?.foregroundRecoverySnapshot?.generation ?? 0
  )).toBeGreaterThan(0);
}
