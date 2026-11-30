import { requestJson } from "./request.js";

export async function getNotes(directoryId: string, signal?: AbortSignal) {
  return requestJson<NotesLevel>(
    "/api/notes",
    { directoryId: directoryId || undefined },
    { signal },
  );
}

// What one directory, or the top of the Notes tree, directly holds.
export interface NotesLevel {
  directories: NoteDirectorySummary[];
  notes: NoteSummary[];
}

export interface NoteDirectorySummary {
  id: string;
  name: string;
  updatedAtMs: number;
  directoryCount: number;
  noteCount: number;
}

export interface NoteSummary {
  id: string;
  name: string;
  updatedAtMs: number;
}

export async function getNote(noteId: string, signal?: AbortSignal) {
  return requestJson<Note>(
    `/api/notes/${encodeURIComponent(noteId)}`,
    {},
    { signal },
  );
}

export interface Note {
  id: string;
  name: string;
  content: string;
  // The directories that hold the Note, from the top of the tree.
  location: Array<{ id: string; name: string }>;
  createdAtMs: number;
  updatedAtMs: number;
  createdBy: NoteTask;
  updatedBy: NoteTask;
}

// The Task that wrote a Note. A Task deleted since then keeps only its id.
export type NoteTask =
  | { threadId: string; state: "active" | "archived"; displayName: string }
  | { threadId: string; state: "deleted" };

export function noteDownloadUrl(noteId: string) {
  return `/api/notes/${encodeURIComponent(noteId)}/download`;
}
