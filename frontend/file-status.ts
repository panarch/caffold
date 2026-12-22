import { message } from "#app/localization.js";
import { copy } from "./file-status.locale.js";

export type FileStatusTone =
  | "none"
  | "unknown"
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "copied"
  | "type-changed"
  | "unmerged";

export interface FileStatusPresentation {
  code: string;
  label: string;
  tone: FileStatusTone;
}

const EMPTY_PRESENTATION: FileStatusPresentation = Object.freeze({
  code: "",
  label: "",
  tone: "none",
});

const UNKNOWN_PRESENTATION: FileStatusPresentation = Object.freeze({
  code: "?",
  get label() {
    return message(copy.unknown);
  },
  tone: "unknown",
});

const PRESENTATIONS: Readonly<Record<string, FileStatusPresentation>> =
  Object.freeze({
    A: Object.freeze({
      code: "A",
      get label() {
        return message(copy.added);
      },
      tone: "added",
    }),
    M: Object.freeze({
      code: "M",
      get label() {
        return message(copy.modified);
      },
      tone: "modified",
    }),
    D: Object.freeze({
      code: "D",
      get label() {
        return message(copy.deleted);
      },
      tone: "deleted",
    }),
    R: Object.freeze({
      code: "R",
      get label() {
        return message(copy.renamed);
      },
      tone: "renamed",
    }),
    C: Object.freeze({
      code: "C",
      get label() {
        return message(copy.copied);
      },
      tone: "copied",
    }),
    T: Object.freeze({
      code: "T",
      get label() {
        return message(copy.typeChanged);
      },
      tone: "type-changed",
    }),
    U: Object.freeze({
      code: "U",
      get label() {
        return message(copy.unmerged);
      },
      tone: "unmerged",
    }),
  });

const PROVIDER_CODES: Readonly<Record<string, string>> = Object.freeze({
  added: "A",
  changed: "M",
  copied: "C",
  deleted: "D",
  modified: "M",
  removed: "D",
  renamed: "R",
  "type-changed": "T",
  type_changed: "T",
  unmerged: "U",
});

// A status is one of git's change letters, or a word a provider such as
// GitHub uses for it.
export function fileStatusPresentation(
  status: string | null | undefined,
): FileStatusPresentation {
  const code = normalizeFileStatusCode(status);
  if (!code) {
    return EMPTY_PRESENTATION;
  }
  return PRESENTATIONS[code] ?? UNKNOWN_PRESENTATION;
}

// A directory's status letter for the changes it holds: theirs when they all
// share one, Unmerged when one of them is, and Modified for any other mix.
export function directoryFileStatus(
  statuses: Iterable<string | null | undefined>,
) {
  const codes = new Set<string>();
  for (const status of statuses) {
    const { code } = fileStatusPresentation(status);
    if (code) {
      codes.add(code);
    }
  }
  if (codes.size <= 1) {
    return [...codes][0] ?? "";
  }
  return codes.has("U") ? "U" : "M";
}

function normalizeFileStatusCode(status: string | null | undefined) {
  if (status === null || status === undefined || status === "") {
    return "";
  }

  const raw = String(status);
  const providerCode = PROVIDER_CODES[raw.trim().toLowerCase()];
  if (providerCode) {
    return providerCode;
  }

  const characters = Array.from(raw.toUpperCase());
  return characters.length === 1 ? knownCode(characters[0]) : "?";
}

function knownCode(code: string | undefined) {
  return code && PRESENTATIONS[code] ? code : "?";
}
