import type {
  GitChangedFile,
  GitCompareFile,
  GitDiff,
  GitDiffVersions,
} from "#app/api.js";
import { message as translate } from "#app/localization.js";
import {
  changeRepresentations,
  type DocumentPreviewKind,
  fileNameFromPath,
  fileRepresentationCapabilities,
} from "#components/dom.js";
import type { FileViewerNoticeAction } from "#components/file-viewer.js";
import type { ReviewViewer } from "../../representations.js";
import { copy } from "./content.locale.js";

// What the shown Working Tree or Branch changes say about one file.
export interface ReviewChange {
  file: GitChangedFile | GitCompareFile;
  deleted: boolean;
}

export interface ReviewChanges {
  ready: boolean;
  outdated: boolean;
  failed: boolean;
  error: Error | null;
  change: ReviewChange | null;
  // The ref the scope compares the working tree with, and how its diffs name
  // it.
  base: string;
  diffKind: string;
  readDiff: (() => Promise<GitDiff>) | null;
  readVersions: (() => Promise<GitDiffVersions>) | null;
}

// The selected file in its representation, with what the shown changes say
// about it.
export interface ReviewView {
  stateKey: string;
  scope: string;
  path: string;
  logicalPath: string;
  representation: ReviewViewer;
  line: number | null;
  changes: ReviewChanges;
}

interface NoticeOptions {
  actionLabel?: string;
  action?: FileViewerNoticeAction;
  title?: string;
}

export type ReviewContent =
  | { kind: "unchanged" }
  | { kind: "loading" }
  | { kind: "error"; error: Error | null }
  | {
      kind: "notice";
      message: string;
      options: NoticeOptions;
    }
  | { kind: "document"; documentKind: DocumentPreviewKind }
  | { kind: "image" }
  | { kind: "markdown" }
  | { kind: "file" }
  | { kind: "diff"; change: ReviewChange | null }
  | { kind: "visual"; change: ReviewChange | null };

// What the viewer shows for the selected file in its representation, from what
// the shown Working Tree or Branch changes say about that file. "unchanged"
// keeps whatever the viewer holds until the changes are read.
export function contentFor({
  logicalPath,
  representation,
  changes,
}: Pick<
  ReviewView,
  "logicalPath" | "representation" | "changes"
>): ReviewContent {
  const sourceMode = representation === "source";
  const previewMode = representation === "preview";
  const fileMode = sourceMode || previewMode;
  if (!fileMode && !changes.ready) {
    return { kind: "unchanged" };
  }

  const title = fileNameFromPath(logicalPath);
  const change = changes.change;
  if (fileMode && change?.deleted) {
    return notice(
      () =>
        translate(copy.fileWasDeletedInSelectedScopeViews, {
          views: remainingChangeViews(logicalPath),
        }),
      { title },
    );
  }

  const representations = fileRepresentationCapabilities(logicalPath);
  if (previewMode && representations.previewKind === "document") {
    return { kind: "document", documentKind: representations.documentKind };
  }
  if (previewMode && representations.previewKind === "image") {
    return { kind: "image" };
  }
  if (sourceMode && !representations.source) {
    return notice(() => translate(copy.sourceUnavailableForFile), {
      get actionLabel() {
        return translate(copy.viewPreview);
      },
      action: "view-preview",
      title,
    });
  }
  if (previewMode && !representations.previewKind) {
    return notice(() => translate(copy.previewUnavailableForFile), {
      get actionLabel() {
        return translate(copy.viewSource);
      },
      action: "view-source",
      title,
    });
  }

  if (!fileMode && !change) {
    if (changes.outdated) {
      return changes.failed
        ? { kind: "error", error: changes.error }
        : { kind: "loading" };
    }
    return notice(() => translate(copy.noChangesInScope), {
      get actionLabel() {
        return translate(copy.viewSource);
      },
      action: "view-source",
      title,
    });
  }

  if (previewMode) {
    return { kind: "markdown" };
  }
  if (sourceMode) {
    return { kind: "file" };
  }
  return representation === "visual"
    ? { kind: "visual", change }
    : { kind: "diff", change };
}

// Names the ways a deleted file's change can still be shown.
function remainingChangeViews(path: string) {
  const { diff, visual } = changeRepresentations(path);
  if (diff && visual) {
    return translate(copy.diffAndVisualRemainAvailable);
  }
  return visual
    ? translate(copy.visualRemainsAvailable)
    : translate(copy.diffRemainsAvailable);
}

function notice(message: () => string, options: NoticeOptions): ReviewContent {
  return {
    kind: "notice",
    get message() {
      return message();
    },
    options,
  };
}
