import { requestJson } from "./request.js";

export async function getFonts() {
  return requestJson("/api/fonts");
}

export async function getFontFaces(id: string) {
  return requestJson(`/api/fonts/${encodeURIComponent(id)}/faces`);
}

export async function downloadFontPreset(id: string) {
  return requestJson(
    `/api/fonts/presets/${encodeURIComponent(id)}/download`,
    {},
    { method: "POST" },
  );
}

export async function removeFontPreset(id: string) {
  return requestJson(
    `/api/fonts/presets/${encodeURIComponent(id)}`,
    {},
    { method: "DELETE" },
  );
}

export async function uploadFont(file: Blob) {
  return requestJson(
    "/api/fonts/uploads",
    {},
    {
      method: "POST",
      rawBody: file,
      contentType: "application/octet-stream",
    },
  );
}

export async function removeUploadedFont(id: string) {
  return requestJson(
    `/api/fonts/uploads/${encodeURIComponent(id)}`,
    {},
    { method: "DELETE" },
  );
}
