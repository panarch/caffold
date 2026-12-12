import { requestJson } from "./request.js";

export type BrowserReadiness = {
  channel: "chrome" | "chromium";
  state:
    | "unchecked"
    | "ready"
    | "missing"
    | "browserUnavailable"
    | "checkFailed";
  version: string | null;
};

export type BrowserSettings = {
  readiness: BrowserReadiness;
  profiles: { id: string; name: string; purpose: string }[];
  extraRules: string;
};

export async function browserSettings(): Promise<BrowserSettings> {
  return requestJson("/api/browser-use");
}

export async function checkBrowser(): Promise<BrowserReadiness> {
  return requestJson("/api/browser-use/check", {}, { method: "POST" });
}

export async function saveBrowserRules(extraRules: string) {
  return requestJson(
    "/api/browser-use/rules",
    {},
    { method: "PUT", body: { extraRules } },
  );
}

export async function deleteBrowserProfile(id: string) {
  return requestJson(
    `/api/browser-use/profiles/${encodeURIComponent(id)}`,
    {},
    { method: "DELETE" },
  );
}

export type BrowserInputStatus =
  | "pending"
  | "applying"
  | "applied"
  | "failed"
  | "expired"
  | "incomplete";

export interface BrowserInputRequest {
  id: string;
  origin: string;
  status: BrowserInputStatus;
  keypad: boolean;
  delivery:
    | { state: "pending" | "unconfirmed" | "rejected" }
    | { state: "accepted"; turnId: string; messageId: string };
}

export function submitBrowserInput(task: string, id: string, value: string) {
  return requestJson<BrowserInputRequest>(
    `/api/tasks/${encodeURIComponent(task)}/browser/requests/${encodeURIComponent(id)}`,
    {},
    { method: "POST", body: { value } },
  );
}
