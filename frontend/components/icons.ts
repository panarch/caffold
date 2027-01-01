import { html } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { message } from "#app/localization.js";
import { copy } from "./icons.locale.js";

const LUCIDE_CDN = "https://esm.sh/lucide@1.22.0";

type LucideModule = Record<string, unknown> & {
  createElement?: (
    icon: unknown,
    attributes: Record<string, string>,
  ) => Element;
};

// What an entry's icon is chosen by.
export interface IconEntry {
  name: string;
  path?: string;
  kind?: string;
  isSymlink?: boolean;
  supported?: boolean;
  git?: { isRepoRoot?: boolean } | null;
  expanded?: boolean;
}

let lucideModule: LucideModule | null = null;
let lucidePromise: Promise<LucideModule | null> | null = null;

const CODE_EXTENSIONS = new Set([
  "bash",
  "c",
  "cc",
  "cjs",
  "cpp",
  "css",
  "cxx",
  "go",
  "h",
  "hpp",
  "htm",
  "html",
  "java",
  "js",
  "jsx",
  "kt",
  "kts",
  "mjs",
  "py",
  "rb",
  "rs",
  "sh",
  "tsx",
  "ts",
  "zsh",
]);

const CONFIG_EXTENSIONS = new Set([
  "conf",
  "config",
  "env",
  "ini",
  "toml",
  "yaml",
  "yml",
]);

const IMAGE_EXTENSIONS = new Set([
  "avif",
  "gif",
  "jpg",
  "jpeg",
  "png",
  "svg",
  "webp",
]);

const ARCHIVE_EXTENSIONS = new Set([
  "7z",
  "bz2",
  "gz",
  "tar",
  "tgz",
  "xz",
  "zip",
  "zst",
]);

const FOLDER_ICONS = new Set([
  "Folder",
  "FolderGit2",
  "FolderOpen",
  "FolderSymlink",
]);

// These glyphs describe navigation or the start pane.
const READING_DIRECTION_ICONS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ChevronLeft",
  "ChevronRight",
  "CornerDownRight",
  "PanelLeft",
]);

export function warmIcons() {
  if (lucideModule) {
    return Promise.resolve(lucideModule);
  }

  lucidePromise ??= import(LUCIDE_CDN)
    .then((module: LucideModule) => {
      lucideModule = module;
      window.dispatchEvent(new CustomEvent("caffold:icons-ready"));
      return module;
    })
    .catch(() => null);

  return lucidePromise;
}

// The same icon renders the same markup, so drawing it again leaves its SVG
// in place.
export function entryIcon(entry: IconEntry) {
  const { name, label } = iconForEntry(entry);
  const svg =
    iconSvg(name, "entry-icon-svg") || iconSvg("File", "entry-icon-svg");
  return svg
    ? html`
        <span
          class="entry-kind entry-icon${
            FOLDER_ICONS.has(name) ? " entry-icon-folder" : ""
          }"
          title=${label}
        >
          ${unsafeHTML(svg)}
          <span class="sr-only">${label}</span>
        </span>
      `
    : html`
        <span
          class="entry-kind entry-icon entry-icon-placeholder"
          title=${label}
        >
          <span class="sr-only">${label}</span>
        </span>
      `;
}

export function inlineIcon(
  name: string,
  label: string,
  className = "inline-icon-svg",
) {
  const svg = unsafeHTML(iconSvg(name, className));
  return html`${svg}<span class="sr-only">${label}</span>`;
}

function iconForEntry(entry: IconEntry) {
  if (!entry.supported) {
    return icon("Lock", message(copy.blocked));
  }

  if (entry.kind === "directory") {
    if (entry.expanded) {
      return icon("FolderOpen", message(copy.openDirectory));
    }

    if (entry.git?.isRepoRoot) {
      return icon("FolderGit2", message(copy.gitRepository));
    }

    return entry.isSymlink
      ? icon("FolderSymlink", message(copy.directoryLink))
      : icon("Folder", message(copy.directory));
  }

  if (entry.kind === "symlink") {
    return icon("Link", message(copy.symbolicLink));
  }

  if (entry.kind !== "file") {
    return icon("FileQuestion", message(copy.otherFile));
  }

  if (entry.isSymlink) {
    return icon("Link", message(copy.fileLink));
  }

  const fileName = entry.name.toLowerCase();
  const extension = fileName.includes(".")
    ? (fileName.split(".").pop() ?? "")
    : "";

  if (
    fileName === "makefile" ||
    fileName === "dockerfile" ||
    extension === "lock"
  ) {
    return icon("FileTerminal", message(copy.commandOrLockFile));
  }

  if (
    fileName === "license" ||
    fileName.startsWith("readme") ||
    extension === "md"
  ) {
    return icon("FileText", message(copy.textDocument));
  }

  if (extension === "json") {
    return icon("FileJson", message(copy.jSONFile));
  }

  if (extension === "sql") {
    return icon("Database", message(copy.sQLFile));
  }

  if (CONFIG_EXTENSIONS.has(extension)) {
    return icon("FileCog", message(copy.configurationFile));
  }

  if (IMAGE_EXTENSIONS.has(extension)) {
    return icon("FileImage", message(copy.imageFile));
  }

  if (ARCHIVE_EXTENSIONS.has(extension)) {
    return icon("FileArchive", message(copy.archiveFile));
  }

  if (CODE_EXTENSIONS.has(extension)) {
    return icon("FileCode", message(copy.sourceFile));
  }

  return icon("File", message(copy.file));
}

function iconSvg(name: string, className: string) {
  const iconNode = lucideModule?.[name];
  if (!iconNode || !lucideModule?.createElement) {
    return "";
  }

  return lucideModule.createElement(iconNode, {
    class: className,
    "aria-hidden": "true",
    width: "18",
    height: "18",
    ...(READING_DIRECTION_ICONS.has(name) && {
      style: "scale: var(--interface-direction-sign, 1) 1;",
    }),
  }).outerHTML;
}

function icon(name: string, label: string) {
  return { name, label };
}
