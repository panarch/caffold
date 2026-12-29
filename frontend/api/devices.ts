import { requestJson } from "./request.js";

export interface RegisteredDevice {
  id: string;
  alias: string;
  browser: string;
  ipad: boolean;
  registeredAt: number;
  lastUsedAt: number;
  issuer: string;
  isCurrent: boolean;
}

export interface DeviceHistory {
  lines: string[];
  before: number | null;
}

export function registeredDevices(signal: AbortSignal) {
  return requestJson<RegisteredDevice[]>("/api/auth/devices", {}, { signal });
}

export function deviceHistory(signal: AbortSignal, before?: number) {
  return requestJson<DeviceHistory>("/api/auth/events", { before }, { signal });
}

export function issuePairingKey() {
  return requestJson<{ key: string; expiresAt: number; now: number }>(
    "/api/auth/pairing-keys",
    {},
    { method: "POST" },
  );
}

export function renameDevice(id: string, alias: string) {
  return requestJson<void>(
    `/api/auth/devices/${encodeURIComponent(id)}`,
    {},
    { method: "PATCH", body: { alias }, expectJson: false },
  );
}

export function revokeDevice(id: string) {
  return requestJson<void>(
    `/api/auth/devices/${encodeURIComponent(id)}`,
    {},
    { method: "DELETE", expectJson: false },
  );
}
