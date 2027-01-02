import type { DisplayLocale } from "../localization.js";
import { requestJson, SLOW_LINK_TIMEOUT_MS } from "./request.js";

export async function getHealth() {
  return requestJson<Health>("/api/server/bootstrap");
}

// What the server says about itself: its name and icon, the directories it
// serves, where New Task starts, and the build it runs.
export interface Health {
  serverName?: string | null;
  serverIcon?: string | null;
  root?: string | null;
  homePath?: string | null;
  initialPath?: string | null;
  buildId?: string | null;
  buildLabel?: string | null;
  version?: string | null;
}

export interface HostSettings {
  name: string;
  icon: string;
  icons: { id: string; label: string }[];
  displayLocale: DisplayLocale | null;
  /** The external port where the person's own HTTPS proxy serves web previews. */
  previewProxyPort: number | null;
}

export async function getServerSettings() {
  return requestJson<HostSettings>("/api/server/settings");
}

/** Changes the fields given; the server keeps the rest. Null clears the port. */
export async function updateServerSettings(changes: {
  name?: string;
  icon?: string;
  displayLocale?: DisplayLocale;
  initialDisplayLocale?: DisplayLocale;
  previewProxyPort?: number | null;
}) {
  return requestJson<HostSettings>(
    "/api/server/settings",
    {},
    { method: "PATCH", body: changes },
  );
}

/** The server may ask GitHub first, which it bounds at eight seconds. */
export async function getCaffoldUpdate() {
  return requestJson<CaffoldUpdateStatus>(
    "/api/caffold/update",
    {},
    { timeoutMs: 20_000 },
  );
}

/** Bypasses the server cache unless GitHub has limited checks. */
export async function checkCaffoldUpdate() {
  return requestJson<CaffoldUpdateStatus>(
    "/api/caffold/update/check",
    {},
    {
      method: "POST",
      timeoutMs: 20_000,
    },
  );
}

// What the server reports about Caffold releases and the update Task.
export interface CaffoldUpdateStatus {
  version?: string | null;
  updateAvailable?: boolean;
  latestRelease?: { version: string; url: string } | null;
  releaseError?: string | null;
  /** ISO timestamp while GitHub limits automatic and manual checks. */
  releaseRetryAt?: string | null;
  runningAttempt?: { toVersion?: string | null } | null;
  lastAttempt?: CaffoldUpdateAttempt | null;
  updateTask?: { cwd: string; command: string } | null;
}

// How a Caffold update ended: rolled back, not restored, or done.
export interface CaffoldUpdateAttempt {
  id: string;
  outcome: string;
  fromVersion?: string;
  toVersion?: string | null;
  reason?: string;
  finishedAt?: string | null;
}

export async function getTaskStoreStatus() {
  return requestJson<TaskStoreReadiness>(
    "/api/task-store/status",
    {},
    {
      timeoutMs: SLOW_LINK_TIMEOUT_MS,
    },
  );
}

export async function retryTaskStoreMigration() {
  return requestJson(
    "/api/task-store/migration/retry",
    {},
    {
      method: "POST",
    },
  );
}

// What the Task store said about whether it can take Task operations.
export interface TaskStoreReadiness {
  state: string;
  blocksTaskOperations: boolean;
  diagnosticMessage: string;
}

// The Tailscale settings lifecycle checks the response it requested.
export async function getTailscaleStatus() {
  return requestJson("/api/tailscale/status");
}

export async function setTailscaleServe(enabled: boolean) {
  return requestJson(
    "/api/tailscale/serve",
    {},
    {
      method: "PUT",
      body: { enabled },
    },
  );
}

/** Hands the server foreground recovery diagnostics, for its log. */
export async function sendForegroundRecoveryDiagnostics(records: unknown[]) {
  return requestJson(
    "/api/diagnostics/foreground-recovery",
    {},
    {
      method: "POST",
      body: { records },
    },
  );
}
