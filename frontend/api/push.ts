import { requestJson } from "./request.js";

export async function getPushConfig() {
  return requestJson<{ publicKey: string }>("/api/push/config");
}

export async function getPushInstallations(clientId: string) {
  return requestJson<{
    currentState: string;
    installations?: PushInstallation[];
  }>("/api/push/installations", { clientId });
}

export async function upsertPushInstallation(
  clientId: string,
  subscription: PushSubscriptionPayload,
) {
  return requestJson<PushInstallation>(
    `/api/push/installations/${encodeURIComponent(clientId)}`,
    {},
    { method: "PUT", body: subscription },
  );
}

export async function removePushInstallation(clientId: string) {
  return requestJson(
    `/api/push/installations/${encodeURIComponent(clientId)}`,
    {},
    { method: "DELETE", expectJson: false },
  );
}

export interface PushInstallation {
  clientId: string;
  installationLabel: string;
  updatedAtMs?: number;
}

export interface PushSubscriptionPayload {
  installationLabel: string;
  endpoint: string;
  expirationTime: number | null;
  keys: { p256dh: string; auth: string };
}
