import { requestJson, SLOW_LINK_TIMEOUT_MS } from "./request.js";

export interface Preview {
  previewId: string;
  title: string;
  description: string;
  url: string | null;
}

export function previewPath(kind: "bots" | "tasks", id: string) {
  return `/api/${kind}/${encodeURIComponent(id)}/previews`;
}

export async function listPreviews(path: string, signal: AbortSignal) {
  const rows = await requestJson<Preview[]>(
    path,
    {},
    { signal, timeoutMs: SLOW_LINK_TIMEOUT_MS },
  );
  if (!Array.isArray(rows) || !rows.every(valid))
    throw new TypeError("Invalid preview list");
  return rows;
}

function valid(row: Preview) {
  if (
    typeof row?.previewId !== "string" ||
    typeof row.title !== "string" ||
    typeof row.description !== "string"
  )
    return false;
  if (row.url === null) return true;
  if (typeof row.url !== "string" || !URL.canParse(row.url)) return false;
  const url = new URL(row.url);
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.pathname === `/${row.previewId}/`
  );
}

export function deletePreview(path: string, id: string) {
  return requestJson<{ filesRemoved: boolean }>(
    `${path}/${encodeURIComponent(id)}`,
    {},
    { method: "DELETE", timeoutMs: SLOW_LINK_TIMEOUT_MS },
  );
}
