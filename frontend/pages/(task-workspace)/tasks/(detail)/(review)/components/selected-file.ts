import { html } from "lit";
import { customElement } from "lit/decorators.js";
import type { ActionHintPull } from "#app/action-hints.js";
import { type GitDiff, type GitDiffVersions, readFile } from "#app/api.js";
import { fileStatusPresentation } from "#app/file-status.js";
import type { ScrollSurfacePull } from "#app/scroll-scope.js";
import { fileNameFromPath, imageTypeLabel } from "#components/dom.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./selected-file.locale.js";
import "#components/file-viewer.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type {
  AdjacentFiles,
  CaffoldReviewFileViewer,
  CodeNameMessage,
  CodeNamePosition,
  CodeNamesState,
  FileViewerChangeChoices,
  FileViewerChangeIntentDetail,
  FileViewerNoticeActionDetail,
  ReadingPosition,
} from "#components/file-viewer.js";
import {
  diffViewerPresentation,
  type FilePlace,
  sourceViewerPresentation,
} from "#components/file-viewer-presentation.js";
import {
  contentFor,
  type ReviewChange,
  type ReviewView,
} from "./selected-file/content.js";

import styles from "./selected-file.css.js";

export interface ReviewRepresentationIntentDetail {
  representation: string;
}

interface ViewPosition {
  reading: ReadingPosition | null;
  line: number | null;
}

@customElement("caffold-review-selected-file")
export class CaffoldReviewSelectedFile extends CaffoldElement {
  static override styles = styles;

  private rootPath = "";
  private worktreeRootPath = "";
  private place: FilePlace | undefined;
  private view: ReviewView | null = null;
  private generation = 0;
  private shownStateKey = "";
  private readonly positions = new Map<string, ViewPosition>();
  private readonly viewerElement = new DrawnRef<CaffoldReviewFileViewer>(this);
  private readonly pendingLines = new Map<string, number>();

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.generation += 1;
  }

  override render() {
    return html`<caffold-review-file-viewer
      ${drawn(this.viewerElement)}
      compact-chrome
      @caffold:file-viewer-change-intent=${this.chooseChange}
      @caffold:file-viewer-notice-action=${this.chooseNoticeRepresentation}
    ></caffold-review-file-viewer>`;
  }

  override firstUpdated() {
    this.viewer.setCloseLabel(copy.backNavigator);
    this.viewer.setCloseMode("back");
  }

  setContext({
    rootPath = "",
    worktreeRootPath = "",
    place,
  }: {
    rootPath?: string;
    worktreeRootPath?: string;
    place?: FilePlace;
  } = {}) {
    this.place = place;
    this.viewer.setPlace(place);
    if (
      rootPath === this.rootPath &&
      worktreeRootPath === this.worktreeRootPath
    ) {
      return;
    }
    this.rootPath = rootPath;
    this.worktreeRootPath = worktreeRootPath;
    this.view = null;
    this.generation += 1;
    this.shownStateKey = "";
    this.viewer.setEmpty();
  }

  // `view` names the selected file in its representation, with what the
  // shown Working Tree or Branch changes say about it. `force` loads it even
  // when the viewer already holds something other than an empty or error state.
  show(view: ReviewView, { force = false }: { force?: boolean } = {}) {
    this.rememberPosition(view, { reread: force });
    this.view = view;
    if (!view.path) {
      this.shownStateKey = "";
      this.viewer.setEmpty();
      return;
    }
    if (force || ["empty", "error"].includes(this.viewer.status)) {
      void this.load();
    }
  }

  // A reread loads the view again in the background only when the viewer
  // already shows it, so a first look still shows loading and the line it
  // last left.
  reload(
    view: ReviewView,
    {
      background = false,
      reread = false,
    }: { background?: boolean; reread?: boolean } = {},
  ) {
    this.view = view;
    void this.load({
      background:
        background || (reread && this.shownStateKey === view.stateKey),
    });
  }

  setAdjacentFiles(files: AdjacentFiles) {
    this.viewer.setAdjacentFiles(files);
  }

  // The representations Review offers, which the file's header draws even
  // before a file is chosen.
  setChangeChoices(snapshot: FileViewerChangeChoices) {
    this.viewer.setChangeChoices(snapshot);
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.viewer.actionHintScope(pull);
  }

  scrollSurfaceScope(pull: ScrollSurfacePull = {}) {
    return this.viewer.scrollSurfaceScope(pull);
  }

  keyboardNavigationContexts(options: { scopeId?: string } = {}) {
    return this.viewer.keyboardNavigationContexts(options);
  }

  setCodeNames(state: CodeNamesState | null) {
    this.viewer.setCodeNames(state);
  }

  showCodeNameMessage(position: CodeNamePosition, message: CodeNameMessage) {
    return this.viewer.showCodeNameMessage(position, message);
  }

  private chooseChange(event: CustomEvent<FileViewerChangeIntentDetail>) {
    this.requestRepresentation(event.detail.representation);
  }

  private chooseNoticeRepresentation(
    event: CustomEvent<FileViewerNoticeActionDetail>,
  ) {
    const { action } = event.detail;
    if (action !== "view-source" && action !== "view-preview") {
      return;
    }
    this.requestRepresentation(
      action === "view-preview" ? "preview" : "source",
    );
  }

  private requestRepresentation(representation: string) {
    this.dispatchEvent(
      new CustomEvent<ReviewRepresentationIntentDetail>(
        "caffold:review-representation-intent",
        { bubbles: true, detail: { representation } },
      ),
    );
  }

  private async load({ background = false }: { background?: boolean } = {}) {
    const view = this.view;
    const viewer = this.viewer;
    if (!view?.path) {
      this.shownStateKey = "";
      viewer.setEmpty();
      return;
    }

    const generation = ++this.generation;
    const { stateKey, logicalPath, line } = view;
    // A background load follows a change the watch reported for the file, a
    // recovered watch, or a reread of Git data while the view is on screen:
    // it keeps the reading position and asks again whether a previewed file
    // changed. Any other load shows the file the viewer already holds.
    if (!background) {
      this.shownStateKey = "";
    }

    const content = contentFor(view);
    if (content.kind === "unchanged") {
      return;
    }
    if (content.kind === "notice") {
      this.shownStateKey = "";
      viewer.setNotice(() => content.message, content.options);
      return;
    }
    if (content.kind === "loading" || content.kind === "error") {
      this.shownStateKey = "";
      const presentation = this.diffPresentation(view, null);
      if (content.kind === "error") {
        viewer.setError(presentation, content.error as Error);
      } else {
        viewer.setLoading(presentation);
      }
      return;
    }

    const saved = this.positions.get(stateKey);
    const source = {
      path: logicalPath,
      change: view.changes.change
        ? reviewDiff(view, view.changes.change, this.worktreeRootPath)
        : undefined,
    };
    if (content.kind === "document") {
      viewer.setDocument(
        {
          kind: content.documentKind,
          ...source,
          name: fileNameFromPath(logicalPath),
        },
        { recheck: background, position: saved?.reading ?? null },
      );
      this.shownStateKey = stateKey;
      return;
    }
    if (content.kind === "image") {
      viewer.setImage(
        {
          ...source,
          name: fileNameFromPath(logicalPath),
          get imageType() {
            return imageTypeLabel(logicalPath);
          },
        },
        { recheck: background },
      );
      this.shownStateKey = stateKey;
      return;
    }
    if (content.kind === "visual") {
      await this.loadVisual(
        view,
        content.change,
        generation,
        background,
        saved?.reading ?? null,
      );
      return;
    }

    const sourceLine = content.kind === "file" ? line : null;
    const presentation =
      content.kind === "diff"
        ? this.diffPresentation(view, content.change)
        : sourceViewerPresentation(source, this.place);
    if (!background) {
      viewer.setLoading(presentation);
    }
    const viewerOptions = background
      ? { preserveScroll: true }
      : sourceLine
        ? { line: sourceLine }
        : { position: saved?.reading ?? null };
    try {
      if (content.kind === "diff") {
        const diff = await view.changes.readDiff?.();
        if (!diff || !this.acceptsLoad(generation, logicalPath)) {
          return;
        }
        viewer.setDiff(diff, {
          ...viewerOptions,
          presentation: this.diffPresentation(view, content.change, diff),
        });
      } else {
        // Source marks the lines the scope changed; a Markdown preview reads
        // the file alone.
        const base =
          content.kind === "file" && view.changes.base
            ? view.changes.base
            : undefined;
        const file = {
          ...(await readFile(logicalPath, { base })),
          change: source.change,
        };
        if (!this.acceptsLoad(generation, logicalPath)) {
          return;
        }
        if (content.kind === "markdown") {
          viewer.setMarkdown(file, {
            ...viewerOptions,
            imageRoot: this.rootPath,
          });
        } else {
          viewer.setFile(file, viewerOptions);
        }
      }

      this.shownStateKey = stateKey;
      if (!background && !sourceLine) {
        this.restorePosition(stateKey, saved);
      }
    } catch (error) {
      if (!this.acceptsLoad(generation, logicalPath)) {
        return;
      }
      this.shownStateKey = "";
      if (content.kind === "diff") {
        viewer.setError(presentation, error as Error);
      } else {
        viewer.setReadFailure(presentation, error);
      }
    }
  }

  // Visual reads which sides the change compares, then the viewer fetches
  // each side. A background load asks again whether the working tree side
  // changed and keeps the place being read.
  private async loadVisual(
    view: ReviewView,
    change: ReviewChange | null,
    generation: number,
    background: boolean,
    position: ReadingPosition | null,
  ) {
    const viewer = this.viewer;
    const presentation = this.diffPresentation(view, change);
    if (!background) {
      viewer.setLoading(presentation);
    }
    try {
      const versions = await view.changes.readVersions?.();
      if (!versions || !this.acceptsLoad(generation, view.logicalPath)) {
        return;
      }
      viewer.setVisual(versions, {
        recheck: background,
        presentation: this.diffPresentation(view, change, versions),
        ...(background ? {} : { position }),
      });
      this.shownStateKey = view.stateKey;
    } catch (error) {
      if (this.acceptsLoad(generation, view.logicalPath)) {
        this.shownStateKey = "";
        viewer.setError(presentation, error as Error);
      }
    }
  }

  private diffPresentation(
    view: ReviewView,
    change: ReviewChange | null,
    diff?: GitDiff | GitDiffVersions,
  ) {
    const currentFile =
      diff &&
      change &&
      !change.deleted &&
      (!("after" in diff) || diff.after?.source === "workingTree")
        ? {
            path: view.logicalPath,
            language: "language" in diff ? diff.language : undefined,
          }
        : undefined;
    return diffViewerPresentation(
      reviewDiff(view, change, this.worktreeRootPath, diff),
      this.place,
      currentFile,
    );
  }

  private acceptsLoad(generation: number, logicalPath: string) {
    return (
      this.isConnected &&
      generation === this.generation &&
      logicalPath === this.view?.logicalPath
    );
  }

  // Leaving a view keeps its position for a later return, and so does reading
  // the shown view again, as Review does when it comes back on screen. Each
  // leaf keeps where it was last read, since a viewer back on the page reads
  // 0; the visible line is read only from a viewer still on screen, when
  // another view follows. Switching only the representation of the same file
  // carries that line to the new one.
  private rememberPosition(
    nextView: ReviewView,
    { reread = false }: { reread?: boolean } = {},
  ) {
    const previous = this.view;
    if (!previous?.path) {
      return;
    }
    if (previous.stateKey === nextView.stateKey) {
      if (reread) {
        this.positions.set(previous.stateKey, {
          reading: this.viewer.readingPosition(),
          line: null,
        });
      }
      return;
    }

    const line = this.viewer.visibleLine();
    this.positions.set(previous.stateKey, {
      reading: this.viewer.readingPosition(),
      line,
    });

    if (
      line &&
      previous.scope === nextView.scope &&
      previous.path === nextView.path &&
      previous.representation !== nextView.representation
    ) {
      this.pendingLines.set(nextView.stateKey, line);
    }
  }

  private restorePosition(stateKey: string, saved: ViewPosition | undefined) {
    const line = saved?.line ?? this.pendingLines.get(stateKey);
    if (!line) {
      return;
    }
    this.pendingLines.delete(stateKey);
    requestAnimationFrame(() => {
      this.viewer.scrollToLine(line);
      window.setTimeout(() => this.viewer.scrollToLine(line), 40);
    });
  }

  // The viewer is drawn the first time it is needed, which can be before the
  // selected file is in the document.
  private get viewer() {
    this.performUpdate();
    return this.viewerElement.value as CaffoldReviewFileViewer;
  }
}

// The change belongs to the selected file in this scope, whichever way
// Review shows it.
function reviewDiff(
  view: ReviewView,
  change: ReviewChange | null,
  rootPath: string,
  diff: GitDiff | GitDiffVersions = {},
) {
  return {
    ...diff,
    repository: diff.repository ?? { rootPath },
    path: view.logicalPath,
    repoRelativePath:
      diff.repoRelativePath ?? change?.file.repoRelativePath ?? view.path,
    kind: view.changes.diffKind,
    status: change ? fileStatusPresentation(change.file.status).code : "",
  };
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-review-selected-file": CaffoldReviewSelectedFile;
  }

  interface HTMLElementEventMap {
    "caffold:review-representation-intent": CustomEvent<ReviewRepresentationIntentDetail>;
  }
}
