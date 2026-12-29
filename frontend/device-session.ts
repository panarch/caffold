// Only the server decides if this browser still has a session. An interrupted
// stream or an offline tab is not evidence that a device was removed.
let confirmation: Promise<void> | undefined;
const usageInterval = 10 * 60 * 1000;

export function observeDeviceSession() {
  const headers = new Headers({ "x-caffold": "1" });
  if (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) {
    headers.set("x-caffold-ipad", "1");
  }

  let lastUse: number | undefined;
  void recordUse();

  for (const event of ["pointerdown", "keydown", "wheel", "touchstart"]) {
    window.addEventListener(event, recordUse, {
      passive: true,
      capture: true,
    });
  }

  // An answer from before suspension cannot reveal a restored workspace.
  // Keep it mounted so drafts survive an offline wake.
  const shell = document.querySelector("caffold-app-shell");
  const suspend = () => {
    confirmation = undefined;
    shell?.setAttribute("data-session-pending", "hidden");
  };

  const resume = () => {
    if (document.hidden) return;

    // Start the visual delay on return, excluding time spent in the background.
    if (shell?.getAttribute("data-session-pending") === "hidden") {
      shell.setAttribute("data-session-pending", "checking");
    }

    void confirmSession();
  };

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return suspend();

    resume();
    void recordUse();
  });

  window.addEventListener("online", () => void confirmSession());
  window.addEventListener("pagehide", suspend);

  window.addEventListener("pageshow", (event) => {
    if (event.persisted) resume();
  });

  async function recordUse() {
    if (document.visibilityState !== "visible") return;

    const time = Date.now();
    if (lastUse !== undefined && time - lastUse < usageInterval) return;
    lastUse = time;

    try {
      const response = await deviceFetch("/api/auth/activity", {
        method: "POST",
        headers,
        cache: "no-store",
      });

      // Chromium reports the request as aborted if we drop the empty response.
      await response.text();
    } catch {
      if (lastUse === time) lastUse = undefined;
    }
  }
}

export function confirmSession() {
  if (typeof window === "undefined" || !window.location?.origin) return;
  if (confirmation) return confirmation;

  const request = fetch("/api/auth/session", {
    method: "HEAD",
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  })
    .then((response) => {
      if (confirmation !== request) return;

      if (response.ok && !document.hidden) {
        document
          .querySelector("caffold-app-shell")
          ?.removeAttribute("data-session-pending");
      }

      if (response.status === 401) {
        document.body.replaceChildren();
        location.reload();
      }
    })
    .catch(() => {
      // Foreground recovery owns network errors and retries.
    })
    .finally(() => {
      if (confirmation === request) confirmation = undefined;
    });

  confirmation = request;
  return request;
}

export async function deviceFetch(url: string | URL, init?: RequestInit) {
  const response = await fetch(url, init);

  if (
    response.status === 401 &&
    new URL(url, location.origin).origin === location.origin
  ) {
    void confirmSession();
  } else if (
    response.ok &&
    typeof document !== "undefined" &&
    !document.hidden &&
    document.querySelector?.("caffold-app-shell[data-session-pending]")
  ) {
    // A successful request after an offline wake can retry the pending check.
    void confirmSession();
  }

  return response;
}
