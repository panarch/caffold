import type { ReactiveControllerHost } from "lit";
import { requestJson } from "#app/api/request.js";
import type { SentByAgent } from "#app/api/task-detail.js";
import { displayLocale, forDisplayLocale, message } from "#app/localization.js";
import { formatDuration } from "../task-format.js";
import { copy } from "./model.locale.js";

export interface Service {
  provider: string;
  models: string[];
  defaultVoice: string;
  inputRate: number;
  languages: string[];
  configured: boolean;
}

export interface Config {
  visible: boolean;
  providers: Service[];
  previewHashes: Record<string, string>;
}

export interface Choice {
  provider: string;
  model: string;
  voice: string;
}

export interface Voice {
  id: string;
  name?: string;
  gender?: string;
  description?: string;
  language?: string;
}

export interface Call {
  callId: string;
  botId: string;
  createdAt: number;
  connectedAt: number | null;
  endedAt: number | null;
  voiceProvider: string;
  voiceModel: string;
  voiceName: string;
  summary: string | null;
  result: "completed" | "canceled" | "failed" | null;
  reason: string | null;
}

export interface Active {
  callId: string;
  botId: string;
  connectedAt: number | null;
  status: "connecting" | "live" | "paused" | "reconnecting";
  progress: "preparing" | "connecting" | "waiting" | null;
  muted: boolean;
  paused: boolean;
}

export interface Line {
  speaker: "user" | "bot";
  offsetMs: number;
  text: string;
}

export interface Detail {
  call: Call;
  lines: Line[];
}

export type Update =
  | { type: "settings" }
  | { type: "history" }
  | { type: "line"; callId: string; line: Line & { index: number } }
  | { type: "snapshot"; active: Active | null; callId?: string; lines?: Line[] }
  | {
      type: "state";
      active: Active | null;
      ended?: string;
      result?: Call["result"];
    };

const providerLabels: Record<string, string> = {
  openai: "OpenAI",
  google: "Google",
  meta: "Meta",
};

export function label(provider: string) {
  return providerLabels[provider] ?? provider;
}

export function serviceFailure(reason: string) {
  const known = [
    copy.serviceFailed,
    copy.authenticationFailed,
    copy.accessDenied,
    copy.responsesAccess,
    copy.limitReached,
    copy.noPreview,
  ].find((item) => reason === item.en || reason.startsWith(`${item.en} (`));
  return known ? message(known) + reason.slice(known.en.length) : null;
}

export function settings() {
  return requestJson<Config>("/api/voice-chat/settings");
}

export function historyPage(cursor?: string) {
  return requestJson<{ calls: Call[]; nextCursor: string | null }>(
    "/api/calls",
    { cursor },
  );
}

export function callDetail(id: string) {
  return requestJson<Detail>(`/api/calls/${encodeURIComponent(id)}`);
}

export function event(
  host: HTMLElement,
  kind: "detail" | "dial",
  id: string,
  opener: EventTarget | null | undefined,
) {
  host.dispatchEvent(
    new CustomEvent("caffold:voice-request", {
      bubbles: true,
      composed: true,
      detail: {
        kind,
        id,
        opener: opener instanceof HTMLElement ? opener : null,
      },
    }),
  );
}

export function configure(host: HTMLElement) {
  host.dispatchEvent(
    new CustomEvent("caffold:open-settings", {
      bubbles: true,
      composed: true,
      detail: { section: "voice-chat" },
    }),
  );
}

let visible = true;
const visibility = new EventTarget();

export function showVoiceEntry(show: boolean) {
  if (visible !== show) {
    visible = show;
    visibility.dispatchEvent(new Event("change"));
  }
}

export class VoiceEntry {
  constructor(host: ReactiveControllerHost) {
    const update = () => host.requestUpdate();
    host.addController({
      hostConnected: () => visibility.addEventListener("change", update),
      hostDisconnected: () => visibility.removeEventListener("change", update),
    });
  }

  get visible() {
    return visible;
  }
}

export function elapsed(ms: number) {
  const n = Math.max(0, Math.floor(ms / 1000));
  const parts = [Math.floor(n / 60) % 60, n % 60];
  if (n >= 3600) parts.unshift(Math.floor(n / 3600));
  return parts.map((n) => String(n).padStart(2, "0")).join(":");
}

const callClock = forDisplayLocale(
  (locale) =>
    new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }),
);

export function dateLabel(ms: number, detail = false) {
  if (!detail) return callClock().format(ms);
  return new Intl.DateTimeFormat(displayLocale(), {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(ms);
}

export function dayLabel(ms: number, now = new Date()) {
  const date = new Date(ms);
  const locale = displayLocale();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  for (const [day, offset] of [
    [now, 0],
    [yesterday, -1],
  ] as const) {
    if (day.toDateString() === date.toDateString()) {
      return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
        offset,
        "day",
      );
    }
  }
  return new Intl.DateTimeFormat(locale, {
    year: date.getFullYear() !== now.getFullYear() ? "numeric" : undefined,
    month: "short",
    day: "numeric",
    weekday: "short",
  }).format(date);
}

export function callDay(ms: number) {
  const day = new Date(ms);
  const from = day.setHours(0, 0, 0, 0);
  const to = day.setDate(day.getDate() + 1);
  return { from, to };
}

export function callsByDay(rows: Call[]) {
  const days = new Map<number, Call[]>();
  for (const row of rows) {
    const { from } = callDay(row.createdAt);
    const day = days.get(from);
    if (day) day.push(row);
    else days.set(from, [row]);
  }
  return Array.from(days, ([from, calls]) => ({ from, calls }));
}

export function finishedCalls(from: number) {
  return requestJson<string[]>("/api/calls/day", callDay(from));
}

export function removeDay(from: number, ids: string[]) {
  return requestJson("/api/calls/day", callDay(from), {
    method: "DELETE",
    body: ids,
  });
}

export function resultLabel(row: Call, detail = false) {
  if (!row.result) return message(copy.live);
  if (row.result === "canceled") return message(copy.canceled);
  const duration =
    row.endedAt != null && row.connectedAt != null
      ? formatDuration(row.endedAt - row.connectedAt)
      : "";
  if (row.result !== "failed") return duration;
  const failed = message(
    row.connectedAt != null
      ? copy.disconnected
      : detail
        ? copy.failed
        : copy.failure,
  );
  return detail ? [failed, duration].filter(Boolean).join(" · ") : failed;
}

export function voiceInfo(v: Voice, languages: Intl.DisplayNames) {
  const gender = v.gender?.toLowerCase();
  const type =
    gender === "m" || gender === "male"
      ? message(copy.male)
      : gender === "f" || gender === "female"
        ? message(copy.female)
        : v.gender;
  let language = v.language;
  if (language) {
    try {
      language = languages.of(language) ?? language;
    } catch {
      // Some providers return a display label instead of a locale tag.
    }
  }
  return [language, type].filter(Boolean).join(" · ");
}

export function prioritize(voices: Voice[], lang: string) {
  const first: Voice[] = [];
  const rest: Voice[] = [];
  for (const voice of voices) {
    const language = voice.language?.toLowerCase().split("-")[0];
    if (language === lang) first.push(voice);
    else rest.push(voice);
  }
  return first.concat(rest);
}

declare global {
  interface HTMLElementEventMap {
    "caffold:voice-request": CustomEvent<{
      id: string;
      kind: "detail" | "dial";
      opener: HTMLElement | null;
    }>;
  }
}

export function callTitle() {
  return message(copy.title);
}

export function dialLabel() {
  return message(copy.call);
}

export function callInput(
  kind: Extract<SentByAgent, { type: "voice-call" }>["kind"],
) {
  return message(copy[kind === "end" ? "ended" : kind]);
}
