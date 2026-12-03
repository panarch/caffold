import { fileStatusPresentation } from "../file-status.js";
import { fileNameFromPath, formatBytes, formatModified } from "./dom.js";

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
  field: "size" | "modified" | "diff";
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
  const path = `${source.path ?? ""}`;
  const title = `${source.name || fileNameFromPath(path) || "File"}`;
  const facts: FileDetailsFact[] = [
    { field: "size", label: "Size", value: formatBytes(source.size) },
    {
      field: "modified",
      label: "Modified",
      value:
        source.modifiedMs === undefined
          ? ""
          : formatModified(source.modifiedMs) || "Unknown",
    },
  ];
  const language = Object.hasOwn(source, "language")
    ? `${source.language}`
    : "";

  // Source and Preview show the file on disk, so the same file can be saved.
  return {
    title,
    subtitle: "",
    details: path
      ? {
          name: title,
          kind: source.imageType || language,
          folder: placeFolder(relativePath(path, place.rootPath), place),
          paths: [{ name: "path", label: "Path", path: place.showPath(path) }],
          facts,
          downloadPath: path,
        }
      : null,
  };
}

export function diffViewerPresentation(
  diff: ViewerDiff = {},
  place: FilePlace = NO_PLACE,
): ViewerPresentation {
  const path = `${diff.path ?? ""}`;
  const repositoryPath = `${diff.repository?.rootPath ?? ""}`;
  const repoRelativePath =
    `${diff.repoRelativePath ?? ""}` || relativePath(path, repositoryPath);
  const title = repoRelativePath || fileNameFromPath(path) || "File";
  const paths: FileDetailsPath[] = [];
  if (repositoryPath) {
    paths.push({
      name: "repository",
      label: "Repository",
      path: place.showPath(repositoryPath),
    });
  }
  if (path) {
    paths.push({ name: "path", label: "Path", path: place.showPath(path) });
  }

  return {
    title,
    subtitle: diffSubtitle(diff),
    lineStats: diffLineStats(diff),
    details:
      paths.length > 0
        ? {
            name: fileNameFromPath(title) || title,
            kind: diffStatusLabel(diff.status),
            folder: placeFolder(repoRelativePath, place),
            paths,
            facts: diff.kind
              ? [{ field: "diff", label: "Diff", value: diff.kind }]
              : [],
            downloadPath: "",
          }
        : null,
  };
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

function diffKindLabel(kind: string | undefined) {
  if (!kind) {
    return "";
  }

  if (kind.startsWith("commit ")) {
    return `Commit ${kind.slice("commit ".length)}`;
  }

  return kind;
}

function diffStatusLabel(status: string | undefined) {
  return fileStatusPresentation(status).label;
}
