import { requestJson, SLOW_LINK_TIMEOUT_MS } from "./request.js";

export function liveUpdatesUrl() {
  const url = new URL("/api/live", window.location.origin);
  return `${url.pathname}${url.search}`;
}

export async function updateLiveSubscriptions(
  connectionId: string,
  subscriptions: unknown,
) {
  return requestJson(
    `/api/live/${encodeURIComponent(connectionId)}/subscriptions`,
    {},
    {
      method: "PUT",
      body: subscriptions,
      expectJson: false,
      timeoutMs: SLOW_LINK_TIMEOUT_MS,
    },
  );
}
