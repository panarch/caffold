import { requestJson } from "./request.js";

// Append new agents so existing model defaults keep their priority.
// Model selection and conversation forks use this display order.
const AGENT_NAMES = {
  codex: "Codex",
  claude: "Claude",
  grok: "Grok",
  antigravity: "Antigravity",
  copilot: "GitHub Copilot",
  muse: "Muse Code",
  goose: "Goose",
} as const;

export type AgentProvider = keyof typeof AGENT_NAMES;
export const AGENT_PROVIDERS = Object.keys(AGENT_NAMES) as AgentProvider[];

export function isAgentProvider(provider: string): provider is AgentProvider {
  return Object.hasOwn(AGENT_NAMES, provider);
}

export function agentDisplayName(provider: string) {
  return isAgentProvider(provider) ? AGENT_NAMES[provider] : provider;
}

export async function getAgentModels(provider: string, taskId = "") {
  const response = await requestJson<AgentModelList>(
    "/api/agent/models",
    taskId ? { provider, taskId } : { provider },
  );

  return {
    ...response,
    models: response.models.map(
      ({ efforts, defaultEffort, effortStatus, ...model }) => ({
        ...model,
        reasoning: modelReasoning({ efforts, defaultEffort, effortStatus }),
      }),
    ),
  };
}

export async function getAgentEfforts(
  provider: string,
  model: string,
  taskId: string,
  signal: AbortSignal,
) {
  const response = await requestJson<EffortResponse>(
    "/api/agent/efforts",
    { provider, model, taskId: taskId || undefined },
    { signal },
  );

  if (
    response.effortStatus === "available" ||
    response.effortStatus === "unsupported"
  ) {
    return resolvedReasoning(response, response.effortStatus);
  }
  throw new Error("Expected resolved reasoning levels");
}

// The models one agent offers, or why it could not be asked and whether its
// executable is installed.
export interface AgentModels {
  models: AgentModel[];
  unavailable: string | null;
  installed: boolean;
}

export type ResolvedReasoning =
  | {
      type: "available";
      levels: readonly [string, ...string[]];
      defaultLevel: string | null;
    }
  | { type: "unsupported" };

export type ModelReasoning = ResolvedReasoning | { type: "deferred" };

export interface AgentModel {
  reasoning: ModelReasoning;
  provider: string;
  model: string;
  displayName: string;
  isDefault: boolean;
  // The speeds the model offers beyond `default`, in the agent's own words.
  speeds: AgentSpeed[];
}

export interface AgentSpeed {
  id: string;
  name: string;
  description: string | null;
}

// Older catalogs only carry the array. The selected-model endpoint always
// identifies its answer, and can never complete with another deferral.
interface EffortResponse {
  effortStatus?: ModelReasoning["type"];
  efforts: string[];
  defaultEffort: string | null;
}

type AgentModelList = Omit<AgentModels, "models"> & {
  models: (Omit<AgentModel, "reasoning"> & EffortResponse)[];
};

function modelReasoning(response: EffortResponse): ModelReasoning {
  if (response.effortStatus === "deferred") {
    if (response.efforts.length || response.defaultEffort) {
      throw new Error("Unexpected levels on a deferred model");
    }
    return { type: "deferred" };
  }

  const status =
    response.effortStatus ??
    (response.efforts.length ? "available" : "unsupported");
  return resolvedReasoning(response, status);
}

function resolvedReasoning(
  response: EffortResponse,
  status: ResolvedReasoning["type"],
): ResolvedReasoning {
  const levels = response.efforts.map((value) => value.trim());
  const level = response.defaultEffort?.trim();
  if (status === "unsupported" && !levels.length && !level) {
    return { type: "unsupported" };
  }

  if (status !== "available" || !levels.length || !levels.every(Boolean)) {
    throw new Error("Inconsistent reasoning levels");
  }

  const [first, ...rest] = levels;
  return {
    type: "available",
    levels: [first, ...rest],
    defaultLevel: level && levels.includes(level) ? level : null,
  };
}

export async function getAgentPermissions(
  cwd = "",
  provider = "",
  model = "",
  taskId = "",
) {
  const query: Record<string, string> = {};
  if (taskId) query.taskId = taskId;
  if (cwd) {
    query.cwd = cwd;
  }
  if (provider) {
    query.provider = provider;
  }
  if (model) {
    query.model = model;
  }
  return requestJson<AgentPermissionModes>("/api/agent/permissions", query);
}

// The ways an agent lets a model work in a directory, as the agent offers
// them.
export interface AgentPermissionModes {
  defaultMode: string;
  options: AgentPermissionMode[];
  fixedWhenConversationStarts: boolean;
}

export interface AgentPermissionMode {
  mode: string;
  label: string;
  description: string;
  allowed: boolean;
  unavailableReason?: string;
  dangerous: boolean;
}

export interface RunnerStatus {
  restarting: boolean;
  running: boolean | null;
  pid: number | null;
  version: string | null;
  sessions: number | null;
  idleTimeoutSecs: number | null;
  error: string | null;
}

export async function getCodexStatus() {
  return requestJson<CodexStatus>("/api/codex/status");
}

/** What the server last found about Codex, without a check of its own. */
export async function getCodexReadiness() {
  return requestJson<{ readiness?: CodexReadiness | null }>(
    "/api/codex/readiness",
  );
}

export async function consumeCodexResetCredit({
  creditId = null,
  idempotencyKey,
}: {
  creditId?: string | null;
  idempotencyKey: string;
}) {
  return requestJson<{ outcome: CodexResetCreditOutcome }>(
    "/api/codex/reset-credits/consume",
    {},
    {
      method: "POST",
      body: { creditId, idempotencyKey },
    },
  );
}

export async function getCodexMcpDiagnostics() {
  return requestJson<CodexMcpDiagnostics>(
    "/api/codex/mcp-diagnostics",
    {},
    { timeoutMs: 10_000 },
  );
}

export async function restartCodexRuntime() {
  return requestJson("/api/codex/restart", {}, { method: "POST" });
}

export async function getCodexUpdates() {
  return requestJson<CodexUpdates>(
    "/api/codex/updates",
    {},
    { timeoutMs: 20_000 },
  );
}

/** The backend bounds this at ten minutes: download, drain, and restart. */
export async function updateCodexRuntime() {
  return requestJson<CodexUpdateOutcome>(
    "/api/codex/update",
    {},
    { method: "POST" },
  );
}

export interface CodexStatus {
  readiness?: CodexReadiness | null;
  account?: {
    accountType?: string;
    email?: string | null;
    planType?: string | null;
  } | null;
  rateLimits?: CodexRateLimits | null;
  daemon?: {
    status?: string;
    managedCodexVersion?: string | null;
    cliVersion?: string | null;
    appServerVersion?: string | null;
  } | null;
  diagnostics?: { processConnected?: boolean } | null;
}

export interface CodexReadiness {
  state: string;
  blocksTaskOperations?: boolean;
  reasonCode?: string | null;
  diagnosticMessage?: string | null;
  minimumSupportedVersion?: string | null;
  detectedExecutable?: CodexExecutable | null;
  managedExecutable?: CodexExecutable | null;
  runningAppServerVersion?: string | null;
}

export interface CodexExecutable {
  path?: string | null;
  version?: string | null;
}

// Codex's own report, passed through: the single-bucket view, every limit by
// its id, and the reset credits.
export interface CodexRateLimits {
  rateLimits?: CodexRateLimit | null;
  rateLimitsByLimitId?: Record<string, CodexRateLimit> | null;
  rateLimitResetCredits?: {
    availableCount?: number;
    credits?: CodexResetCredit[] | null;
  } | null;
}

// One limit Codex meters, with up to two windows.
export interface CodexRateLimit {
  limitId?: string;
  limitName?: string;
  primary?: CodexRateWindow | null;
  secondary?: CodexRateWindow | null;
  credits?: { balance?: string | null } | null;
}

export interface CodexRateWindow {
  usedPercent?: number;
  windowDurationMins?: number;
  resetsAt?: number;
}

export interface CodexResetCredit {
  id?: string | null;
  resetType?: string | null;
  title?: string | null;
  grantedAt?: number | null;
  expiresAt?: number | null;
  status?: string;
}

export type CodexResetCreditOutcome =
  | "reset"
  | "alreadyRedeemed"
  | "nothingToReset"
  | "noCredit";

export interface CodexMcpDiagnostics {
  available: boolean;
  processGeneration: number | null;
  appServerVersion: string | null;
  threads: Array<{
    threadId: string;
    available: boolean;
    servers?: Array<{
      name?: string;
      runtimeStatus?: string;
      authStatus?: string;
    }>;
    error?: string | null;
  }>;
  error: string | null;
}

export interface CodexUpdates {
  update: "available" | "upToDate" | "unknown";
  // The daemon package, independently installed from the CLI.
  installedVersion?: string | null;
  runningVersion?: string | null;
  latestVersion?: string | null;
  automaticUpdates?: string | null;
  problems?: {
    latestVersion?: string;
    installation?: string;
    runtime?: string;
  } | null;
}

export interface CodexUpdateOutcome {
  status: "updated" | "noUpdate" | "unsupported";
  installedVersion?: string;
  runningVersion?: string;
  message: string;
}

export async function getClaudeStatus() {
  return requestJson<ClaudeStatus>("/api/claude/status");
}

export async function getClaudeSettings() {
  return requestJson<unknown>("/api/claude/settings");
}

/** An empty `configDir` returns new Tasks to Claude's default. */
export async function updateClaudeSettings(configDir: string) {
  return requestJson<unknown>(
    "/api/claude/settings",
    {},
    { method: "PATCH", body: { configDir } },
  );
}

// Restarts the Claude runner; its conversations resume as their Tasks open.
export async function restartClaudeRuntime() {
  return requestJson("/api/claude/restart", {}, { method: "POST" });
}

export async function getClaudeUpdates() {
  return requestJson<ClaudeUpdates>(
    "/api/claude/updates",
    {},
    { timeoutMs: 20_000 },
  );
}

/**
 * The backend bounds Claude's updater at ten minutes, then restarts the
 * runtime when a session would otherwise keep another version.
 */
export async function updateClaudeCode() {
  return requestJson<ClaudeUpdateOutcome>(
    "/api/claude/update",
    {},
    { method: "POST" },
  );
}

export interface ClaudeUpdates {
  update: "available" | "upToDate" | "unknown";
  installedVersion?: string;
  // Whether the native installer put the `claude` sessions run there, the only
  // installation Caffold updates.
  native: boolean;
  channel?: "latest" | "stable";
  latestVersion?: string;
  sessionsOnOtherVersions?: number;
  problems?: {
    settings?: string;
    installation?: string;
    channel?: string;
    latestVersion?: string;
  };
}

export interface ClaudeUpdateOutcome {
  status: "updated" | "noUpdate";
  previousVersion: string;
  installedVersion: string;
  restarted: boolean;
  // The last line Claude's updater wrote.
  message: string;
}

// Each source answers for itself; one that could not answer names its problem
// under `problems` instead.
export interface ClaudeStatus {
  executable?: { path?: string; version: string };
  auth?: {
    loggedIn: boolean;
    method?: string;
    email?: string;
    subscription?: string;
  };
  usage?: {
    subscriptionType?: string;
    windows: Array<{
      kind: string;
      percent: number;
      resetsAt?: string;
      model?: string;
    }>;
  };
  runner?: {
    running: boolean;
    pid?: number;
    version?: string;
    sessions?: number;
    idleTimeoutSecs?: number;
  };
  problems?: Partial<
    Record<"executable" | "auth" | "usage" | "runner", string>
  >;
}

export async function getGrokStatus() {
  return requestJson<GrokStatus>("/api/grok/status");
}

export interface GrokStatus {
  executable?: { path: string; version: string };
  leader?: {
    socketPath: string;
    running: boolean;
    socketStale: boolean;
    pid?: number;
    version?: string;
  };
  connection: {
    state: string;
    agentVersion?: string;
    authMethods: string[];
    defaultAuthMethod?: string;
  };
  auth: {
    cachedSignIn: boolean;
    verified?: {
      authenticated: boolean;
      mode?: string;
      subscriptionTier?: string;
      email?: string;
    };
  };
  usage?: {
    percent?: number;
    period?: { type?: string; start?: string; end?: string };
    onDemand?: { used?: number; cap?: number };
    prepaid?: { balance: number };
  };
  problems?: Partial<
    Record<"executable" | "auth" | "usage" | "leader" | "connection", string>
  >;
}

export function getCopilotStatus(signal?: AbortSignal) {
  return requestJson<CopilotStatus>(
    "/api/copilot/status",
    {},
    { signal, timeoutMs: 120_000 },
  );
}

export function getCopilotRuntime(signal: AbortSignal) {
  return requestJson<RunnerStatus>("/api/copilot/runtime", {}, { signal });
}

export function restartCopilotRuntime() {
  return requestJson<CopilotStatus>(
    "/api/copilot/restart",
    {},
    { method: "POST", timeoutMs: 180_000 },
  );
}

export interface CopilotStatus {
  runtime: RunnerStatus;
  installation: {
    state: "ready" | "unavailable" | "notInstalled";
    version?: string;
  };
  cliPath: string | null;
  protocolVersion: number | null;
  authenticated: boolean | null;
  login: string | null;
  usage: {
    plan: string | null;
    quotas: CopilotQuota[];
    errors: string[];
  } | null;
  models: Array<{ model: string; displayName: string }>;
  modelsError: string | null;
  error: string | null;
}

export interface CopilotQuota {
  key: string;
  unit: "aiCredits" | "requests" | "tokens" | null;
  unlimited: boolean;
  used: number;
  entitlement: number;
  remainingPercentage: number;
  resetsAt: string | null;
  resetEstimated: boolean;
}

export function getAntigravityStatus({
  signal,
}: {
  signal?: AbortSignal;
} = {}) {
  return requestJson<AntigravityStatus>(
    "/api/antigravity/status",
    {},
    { signal },
  );
}

export function refreshAntigravity() {
  return requestJson<AntigravityStatus>(
    "/api/antigravity/refresh",
    {},
    { method: "POST", timeoutMs: 180_000 },
  );
}

export function restartAntigravityRuntime() {
  return requestJson<AntigravityStatus>(
    "/api/antigravity/restart",
    {},
    { method: "POST", timeoutMs: 180_000 },
  );
}

export interface AntigravityStatus {
  runtime: RunnerStatus;
  installation: {
    ready: boolean;
    version: string | null;
    minimumVersion: string;
    installed: boolean | null;
    executable: string | null;
    error: string | null;
  };
  auth: {
    verified: {
      authenticated: boolean;
      tier: { id: string; name: string } | null;
      verifiedAtMs: number;
    } | null;
  };
  usage: {
    windows: Array<{
      group: string;
      period: "fiveHours" | "weekly";
      percent: number;
      resetsAt: string | null;
    }>;
    error: string | null;
  };
  refreshing: boolean;
  modelsAvailable: boolean;
  modelsError: string | null;
}

export function getMuseStatus(signal: AbortSignal) {
  return requestJson<MuseStatus>(
    "/api/muse/status",
    {},
    { signal, timeoutMs: 120_000 },
  );
}

interface MuseWindow {
  usedPercent: number;
  resetsAtMs: number | null;
  windowDurationMins: number | null;
}

export interface MuseStatus {
  installation: {
    state: "ready" | "unavailable" | "notInstalled";
    version?: string;
  };
  cliPath: string | null;
  daemonVersion: string | null;
  workspaceTrust: boolean | null;
  account: {
    state: string;
    label: string | null;
    credentialRequired: boolean;
  } | null;
  usage: {
    tier: string;
    window: MuseWindow | null;
    weekly: MuseWindow | null;
  } | null;
  models: Array<{ model: string; displayName: string }>;
  error: string | null;
}

export function getGooseStatus({ signal }: { signal?: AbortSignal } = {}) {
  return requestJson<GooseStatus>("/api/goose/status", {}, { signal });
}

export function refreshGoose(force = true) {
  return requestJson<GooseStatus>(
    "/api/goose/refresh",
    { force: String(force) },
    { method: "POST", timeoutMs: 180_000 },
  );
}

export function restartGooseRuntime() {
  return requestJson<GooseStatus>(
    "/api/goose/restart",
    {},
    { method: "POST", timeoutMs: 180_000 },
  );
}

export interface GooseStatus {
  runtime: RunnerStatus;
  installation:
    | { state: "ready"; version: string; executable: string }
    | {
        state: "updateRequired";
        version: string;
        executable: string;
        minimumVersion: string;
      }
    | { state: "notInstalled"; minimumVersion: string }
    | { state: "unavailable"; error: string };
  providers: {
    id: string;
    name: string;
    state:
      | "ready"
      | "stale"
      | "skipped"
      | "failed"
      | "refreshing"
      | "unrefreshed";
    lastUpdatedAt: string | null;
    models: {
      key: string;
      id: string;
      name: string;
      group: string | null;
      visibility: "default" | "shown" | "hidden";
    }[];
  }[];
}

export function setGooseModelVisibility(key: string, visible: boolean) {
  return requestJson<GooseStatus>(
    "/api/goose/visibility",
    {},
    { method: "POST", body: { key, visible } },
  );
}
