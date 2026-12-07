import { requestJson } from "./request.js";

export async function getVoiceStatus(signal?: AbortSignal) {
  return requestJson<VoiceStatus>("/api/voice/status", {}, { signal });
}

// What the Composer needs to offer voice input.
export interface VoiceStatus {
  provider: string;
  ready: boolean;
  maxRecordingSeconds: number;
}

export async function transcribeVoice(recording: Blob, signal?: AbortSignal) {
  return requestJson<VoiceTranscript>(
    "/api/voice/transcribe",
    {},
    {
      method: "POST",
      rawBody: recording,
      contentType: "audio/wav",
      signal,
    },
  );
}

// What a recording said, and which provider heard it.
export interface VoiceTranscript {
  text: string;
  provider: string;
}

export async function getVoiceSettings() {
  return requestJson("/api/voice/settings");
}

export async function selectVoiceProvider(provider: string) {
  return requestJson(
    "/api/voice/provider",
    {},
    {
      method: "PUT",
      body: { provider },
    },
  );
}

export async function startVoiceModelDownload() {
  return requestJson("/api/voice/model/install", {}, { method: "POST" });
}

export async function removeVoiceModel() {
  return requestJson("/api/voice/model", {}, { method: "DELETE" });
}

export async function storeVoiceKey(provider: string, key: string) {
  return requestJson(
    `/api/voice/keys/${encodeURIComponent(provider)}`,
    {},
    {
      method: "PUT",
      body: { key },
    },
  );
}

export async function removeVoiceKey(provider: string) {
  return requestJson(
    `/api/voice/keys/${encodeURIComponent(provider)}`,
    {},
    {
      method: "DELETE",
    },
  );
}

export async function saveVoiceKeywords(keywords: string[]) {
  return requestJson(
    "/api/voice/keywords",
    {},
    {
      method: "PUT",
      body: { keywords },
    },
  );
}
