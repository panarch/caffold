import { forDisplayLocale, message } from "#app/localization.js";
import { copy } from "./dom.locale.js";

export function setMarkdownDirection(content: ParentNode) {
  for (const code of content.querySelectorAll("pre, code, kbd, samp")) {
    code.setAttribute("dir", "ltr");
  }

  const lists = "ol, ul, dl";
  // Blocks in list items contribute to the list direction so its content,
  // markers, and gutter agree.
  for (const block of content.querySelectorAll(
    "p, h1, h2, h3, h4, h5, h6, blockquote, table, th, td, summary",
  )) {
    if (!block.closest(lists)) {
      block.setAttribute("dir", "auto");
      if (block.localName === "blockquote") {
        // Resolve the quote's border edge before its child blocks get their own
        // direction. HTML skips children with a dir attribute during auto detection.
        block.setAttribute("dir", block.matches(":dir(rtl)") ? "rtl" : "ltr");
      }
    }
  }
  for (const list of content.querySelectorAll(lists)) {
    list.setAttribute("dir", "auto");
  }
}

const IMAGE_TYPES: Readonly<Record<string, (typeof copy)["image"]>> = {
  avif: copy.avifImage,
  gif: copy.gifImage,
  jpeg: copy.jpegImage,
  jpg: copy.jpegImage,
  png: copy.pngImage,
  svg: copy.svgImage,
  webp: copy.webpImage,
};

export type DocumentPreviewKind =
  | "audio"
  | "docx"
  | "hwp"
  | "pdf"
  | "pptx"
  | "video"
  | "xlsx";

// The file a document viewer opens: the fetched file, or the promise of one
// that fails when the fetch does. A newer copy replaces the file shown.
export interface DocumentPreviewFile {
  file: Blob | Promise<Blob>;
  newerCopy: boolean;
}

// The address a video plays from, or the promise of one that fails when the
// file cannot be read. A newer copy replaces the video shown.
export interface VideoPreviewSource {
  address: string | Promise<string>;
  newerCopy: boolean;
}

// The files a viewer of their own shows, by extension: documents a library
// draws, and audio and video the browser plays.
const DOCUMENT_KINDS = new Map<string, DocumentPreviewKind>([
  ["aac", "audio"],
  ["docx", "docx"],
  ["flac", "audio"],
  ["hwp", "hwp"],
  ["hwpx", "hwp"],
  ["m4a", "audio"],
  ["m4v", "video"],
  ["mov", "video"],
  ["mp3", "audio"],
  ["mp4", "video"],
  ["pdf", "pdf"],
  ["pptx", "pptx"],
  ["wav", "audio"],
  ["webm", "video"],
  ["xlsm", "xlsx"],
  ["xlsx", "xlsx"],
]);

const integers = forDisplayLocale(
  (language) => new Intl.NumberFormat(language),
);
const fileSize = forDisplayLocale(
  (language) =>
    new Intl.NumberFormat(language, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
      useGrouping: false,
    }),
);
const modifiedDate = forDisplayLocale(
  (language) =>
    new Intl.DateTimeFormat(language, {
      dateStyle: "medium",
      timeStyle: "short",
    }),
);

export function formatBytes(size: number | null | undefined) {
  if (size === null || size === undefined) {
    return "";
  }

  if (size < 1024) {
    return `${size} B`;
  }

  if (size < 1024 * 1024) {
    return `${fileSize().format(size / 1024)} KB`;
  }

  return `${fileSize().format(size / (1024 * 1024))} MB`;
}

export function formatModified(modifiedMs: number | null | undefined) {
  if (!modifiedMs) {
    return "";
  }

  const date = new Date(modifiedMs);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  return modifiedDate().format(date);
}

// Added and deleted line counts as a header shows them, or null unless both
// are known.
export function formatLineStats(
  stats: { additions?: number; deletions?: number } | null | undefined,
) {
  if (
    stats?.additions === undefined ||
    stats.deletions === undefined ||
    !Number.isFinite(stats.additions) ||
    !Number.isFinite(stats.deletions)
  ) {
    return null;
  }
  const additions = integers().format(stats.additions);
  const deletions = integers().format(stats.deletions);
  return {
    label: message(copy.lineStats, { additions, deletions }),
    additions: `+${additions}`,
    deletions: `-${deletions}`,
  };
}

export function fileRepresentationCapabilities(path: string) {
  const documentKind = documentPreviewKind(path);
  if (documentKind) {
    return { source: false, previewKind: "document", documentKind } as const;
  }
  const imagePreview = isPreviewableImagePath(path);
  return {
    source: !imagePreview || isSvgPath(path),
    previewKind: imagePreview
      ? "image"
      : isPreviewableMarkdownPath(path)
        ? "markdown"
        : null,
  } as const;
}

function isPreviewableMarkdownPath(path: string) {
  return /\.(?:md|markdown)$/i.test(`${path ?? ""}`);
}

function isSvgPath(path: string) {
  return /\.svg$/i.test(`${path ?? ""}`);
}

export function isPreviewableImagePath(path: string) {
  return Boolean(imageExtension(path));
}

// How a file's change can be shown: Diff as text, Visual as the pictures on
// each side. A picture other than SVG has no text worth a diff.
export function changeRepresentations(path: string) {
  const extension = imageExtension(path);
  return {
    diff: !extension || extension === "svg",
    visual: Boolean(extension),
  };
}

export type ChangeRepresentation = "diff" | "visual";

// The representation a file's change opens in: the one shown last when the
// file has it, else the other.
export function changeRepresentationFor(
  path: string,
  shown: ChangeRepresentation,
): ChangeRepresentation {
  if (changeRepresentations(path)[shown]) {
    return shown;
  }
  return shown === "diff" ? "visual" : "diff";
}

// The change representations a viewer offers to choose between: both when
// the file has both, none when there is nothing to choose.
export function changeRepresentationChoices(
  path: string,
  selected: ChangeRepresentation,
) {
  const { diff, visual } = changeRepresentations(path);
  return {
    choices:
      diff && visual
        ? [
            {
              value: "diff",
              get label() {
                return message(copy.diff);
              },
              icon: "FileDiff",
            },
            {
              value: "visual",
              get label() {
                return message(copy.visual);
              },
              icon: "Images",
            },
          ]
        : [],
    selected,
  };
}

// The kind of file a viewer of its own shows, or null for any other file.
export function documentPreviewKind(path: string) {
  const extension = fileNameFromPath(path)
    .toLowerCase()
    .match(/\.([^.]+)$/)?.[1];
  return extension ? (DOCUMENT_KINDS.get(extension) ?? null) : null;
}

export function imageTypeLabel(path: string) {
  const extension = imageExtension(path);
  return message(extension ? IMAGE_TYPES[extension] : copy.image);
}

export function fileNameFromPath(path: string) {
  const parts = String(path).split("/").filter(Boolean);
  return parts.at(-1) ?? path;
}

export function entryKindLabel(entry: {
  kind?: string;
  isSymlink?: boolean;
  supported?: boolean;
}) {
  if (!entry.supported) {
    return message(copy.blocked);
  }

  if (entry.kind === "directory") {
    return message(entry.isSymlink ? copy.dirLink : copy.dir);
  }

  if (entry.kind === "file") {
    return message(entry.isSymlink ? copy.fileLink : copy.file);
  }

  if (entry.kind === "symlink") {
    return message(copy.link);
  }

  return message(copy.other);
}

function imageExtension(path: string) {
  const fileName = fileNameFromPath(path).toLowerCase();
  if (!fileName.includes(".")) {
    return null;
  }

  const extension = fileName.split(".").pop() ?? "";
  return IMAGE_TYPES[extension] ? extension : null;
}
