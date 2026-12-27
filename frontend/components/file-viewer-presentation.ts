import { directionalValue, message } from "#app/localization.js";
import { fileStatusPresentation } from "../file-status.js";
import {
  fileNameFromPath,
  formatBytes,
  formatModified,
  imageTypeLabel,
  isPreviewableImagePath,
} from "./dom.js";
import { copy } from "./file-viewer-presentation.locale.js";

export interface ViewerLineStats {
  additions: number;
  deletions: number;
}

// What a viewer's header shows for the file it presents, and what its File
// details shows; a presentation without details offers none.
export interface ViewerPresentation {
  title: string;
  subtitle?: string;
  lineStats?: ViewerLineStats | null;
  details?: FileDetails | null;
}

// File details: the file's name and kind, the folder it sits in with the full
// paths behind it, its facts, and the file Download saves, if any.
export interface FileDetails {
  name: string;
  kind: string;
  folder: string;
  paths: FileDetailsPath[];
  facts: FileDetailsFact[];
  downloadPath: string;
}

export interface FileDetailsPath {
  name: "repository" | "path";
  label: string;
  path: string;
}

// An empty Size or Modified is one the read did not supply; File details looks
// it up.
export interface FileDetailsFact {
  field: "format" | "size" | "modified" | "diff";
  label: string;
  value: string;
}

// Where the files a viewer shows sit: the folder their place is read from, the
// name that folder goes by, and how a path on the server reads.
export interface FilePlace {
  rootPath: string;
  rootName: string;
  showPath: (path: string) => string;
}

// A file as it was read: a size or time left out was not read, and a null one
// is one the server could not tell.
export interface ViewerSource {
  path?: string;
  name?: string;
  size?: number | null;
  modifiedMs?: number | null;
  language?: string;
  imageType?: string;
  change?: ViewerDiff;
}

export interface ViewerDiff {
  path?: string;
  repository?: { rootPath?: string } | null;
  repoRelativePath?: string;
  kind?: string;
  status?: string;
  additions?: number;
  deletions?: number;
}

const NO_PLACE: FilePlace = {
  rootPath: "",
  rootName: "",
  showPath: (path) => path,
};

export function sourceViewerPresentation(
  source: ViewerSource = {},
  place: FilePlace = NO_PLACE,
): ViewerPresentation {
  const path = source.path ?? "";
  const title = source.name || fileNameFromPath(path);

  return {
    get title() {
      return title || message(copy.file);
    },
    subtitle: "",
    details: path ? fileDetails(title, place, source, source.change) : null,
  };
}

export function diffViewerPresentation(
  diff: ViewerDiff = {},
  place: FilePlace = NO_PLACE,
  currentFile?: ViewerSource,
): ViewerPresentation {
  const title =
    diff.repoRelativePath ||
    relativePath(diff.path ?? "", diff.repository?.rootPath ?? "");
  return {
    get title() {
      return title || message(copy.file);
    },
    get subtitle() {
      return diffSubtitle(diff);
    },
    lineStats: diffLineStats(diff),
    details: fileDetails(fileNameFromPath(title), place, currentFile, diff),
  };
}

// Review supplies the current file and its change together in every view.
// A commit or comparison can name the same path without a file on disk.
function fileDetails(
  name: string,
  place: FilePlace,
  source?: ViewerSource,
  change?: ViewerDiff,
): FileDetails | null {
  const path = source?.path ?? change?.path ?? "";
  const repositoryPath = change?.repository?.rootPath ?? "";
  const relative =
    change?.repoRelativePath ||
    relativePath(path, repositoryPath || place.rootPath);
  const paths: FileDetailsPath[] = [];
  if (repositoryPath) {
    paths.push({
      name: "repository",
      get label() {
        return message(copy.repository);
      },
      path: place.showPath(repositoryPath),
    });
  }
  if (path) {
    paths.push({
      name: "path",
      get label() {
        return message(copy.path);
      },
      path: place.showPath(path),
    });
  }

  if (!paths.length) return null;

  const facts = source ? fileFacts(source) : [];
  if (source && change) {
    facts.unshift({
      field: "format",
      get label() {
        return message(copy.format);
      },
      get value() {
        return fileFormat(source);
      },
    });
  }
  if (change?.kind) {
    facts.push({
      field: "diff",
      get label() {
        return message(copy.diff);
      },
      get value() {
        return diffKindLabel(change.kind, true);
      },
    });
  }

  return {
    name,
    get kind() {
      return source && !change
        ? fileFormat(source)
        : diffStatusLabel(change?.status);
    },
    folder: placeFolder(relative, place),
    paths,
    facts,
    downloadPath: source?.path ?? "",
  };
}

function fileFormat(source: ViewerSource) {
  const path = source.path ?? "";
  if (source.imageType) return source.imageType;
  if (isPreviewableImagePath(path)) return imageTypeLabel(path);
  if (source.language === "Plain Text") return message(copy.plainText);
  return (
    source.language ||
    fileNameFromPath(path)
      .match(/\.(\w+)$/)?.[1]
      ?.toUpperCase() ||
    message(copy.unknown)
  );
}

function fileFacts(source: ViewerSource): FileDetailsFact[] {
  return [
    {
      field: "size",
      get label() {
        return message(copy.size);
      },
      get value() {
        return formatBytes(source.size);
      },
    },
    {
      field: "modified",
      get label() {
        return message(copy.modified);
      },
      get value() {
        return source.modifiedMs === undefined
          ? ""
          : formatModified(source.modifiedMs) || message(copy.unknown);
      },
    },
  ];
}

// The folder a file sits in below the place's root, or the root's own name for
// a file directly in it.
function placeFolder(relative: string, place: FilePlace) {
  const folder = relative.split("/").slice(0, -1).join("/");
  return folder || place.rootName;
}

function diffLineStats(diff: ViewerDiff): ViewerLineStats | null {
  const { additions, deletions } = diff;
  if (
    additions === undefined ||
    deletions === undefined ||
    !Number.isFinite(additions) ||
    !Number.isFinite(deletions) ||
    additions < 0 ||
    deletions < 0
  ) {
    return null;
  }

  return { additions, deletions };
}

function relativePath(path: string, rootPath: string) {
  const normalizedPath = cleanPath(path);
  const normalizedRoot = cleanPath(rootPath);
  if (!normalizedPath || !normalizedRoot || normalizedPath === normalizedRoot) {
    return normalizedPath;
  }

  const prefix = `${normalizedRoot}/`;
  return normalizedPath.startsWith(prefix)
    ? normalizedPath.slice(prefix.length)
    : normalizedPath;
}

function cleanPath(path: string) {
  return `${path ?? ""}`.split("/").filter(Boolean).join("/");
}

function diffSubtitle(diff: ViewerDiff) {
  return [diffStatusLabel(diff.status), diffKindLabel(diff.kind)]
    .filter(Boolean)
    .join(" · ");
}

function diffKindLabel(kind: string | undefined, fact = false) {
  if (!kind) {
    return "";
  }

  if (kind.startsWith("commit ")) {
    return message(fact ? copy.commitFact : copy.commitSha, {
      sha: kind.slice("commit ".length),
    });
  }
  if (kind.startsWith("vs ")) {
    return message(copy.versusRef, {
      ref: directionalValue(kind.slice("vs ".length), "ltr"),
    });
  }

  return kind;
}

function diffStatusLabel(status: string | undefined) {
  return fileStatusPresentation(status).label;
}
