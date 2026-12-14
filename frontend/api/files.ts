import { requestJson } from "./request.js";

export async function listDirectory(path = "", signal?: AbortSignal) {
  return requestJson<DirectoryListing>(
    "/api/list",
    { path },
    { signal, timeoutMs: 7000 },
  );
}

export interface DirectoryListing {
  path: string;
  entries: DirectoryEntry[];
  git?: { rootPath: string; branch?: string | null; dirty?: boolean } | null;
}

export interface DirectoryEntry {
  name: string;
  path: string;
  kind: string;
  isSymlink?: boolean;
  supported: boolean;
  gitIgnored?: boolean;
  size?: number | null;
  modifiedMs?: number | null;
  git?: { isRepoRoot?: boolean } | null;
}

// A text file. With `base`, `HEAD` or a ref, it also says where its lines
// differ from that base, as Review's Source marks them.
export async function readFile(
  path: string,
  { signal, base }: { signal?: AbortSignal; base?: string } = {},
) {
  return requestJson<FileContent>("/api/file", { path, base }, { signal });
}

export interface FileContent {
  path: string;
  name: string;
  size: number;
  modifiedMs: number | null;
  language: string;
  content: string;
  syntaxSpans: Array<SyntaxSpan[] | null> | null;
  lineChanges?: LineChanges | null;
}

// Where a file differs from the base it was read against: the first and last
// line of each added run, and each place lines were removed, as the line they
// followed (0 before the first line).
export interface LineChanges {
  added: Array<[number, number]>;
  removedAfter: number[];
}

// The server colors source text and sends each line's spans as
// `[start, length, color]` in UTF-16 units. The color numbers follow
// `SyntaxColor` in caffold/src/fs/syntax.rs.
export type SyntaxSpan = [start: number, length: number, color: number];

export function imageUrl(path: string) {
  const url = new URL("/api/image", window.location.origin);
  url.searchParams.set("path", path);
  return url.toString();
}

export function taskImageUrl(path: string) {
  return `/api/task-image?${new URLSearchParams({ path })}`;
}

export function documentUrl(path: string) {
  const url = new URL("/api/document", window.location.origin);
  url.searchParams.set("path", path);
  return url.toString();
}

export function downloadUrl(path: string) {
  const url = new URL("/api/download", window.location.origin);
  url.searchParams.set("path", path);
  return url.toString();
}

// The download advertises the size and when the file last changed even when
// a viewer cannot read the file. Each is null when the server does not say.
export async function readFileFacts(path: string, signal: AbortSignal) {
  const response = await fetch(downloadUrl(path), { method: "HEAD", signal });
  const length = response.headers.get("Content-Length");
  const modified = Date.parse(response.headers.get("Last-Modified") ?? "");
  return {
    size:
      response.ok && length !== null && /^\d+$/.test(length)
        ? Number(length)
        : null,
    modifiedMs: response.ok && Number.isFinite(modified) ? modified : null,
  };
}
