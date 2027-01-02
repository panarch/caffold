import { html, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  directionalValue,
  type LocalizedText,
  localizedError,
  message as translate,
} from "#app/localization.js";
import type { ActionHintScope } from "../action-hint-scope.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "../action-hints.js";
import {
  documentUrl,
  downloadUrl,
  type GitDiffVersions,
  type GitFileVersion,
  gitBlobUrl,
  imageUrl,
  type TaskResponseError,
} from "../api.js";
import {
  KeyboardContexts,
  mergeKeyboardNavigationContexts,
} from "../keyboard-navigation.js";
import { copy } from "./file-viewer.locale.js";
import "../keyboard-navigation/components/presentation.js";
import {
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  type ScrollSurfaceScope,
  ScrollSurfaces,
} from "../scroll-scope.js";
import "./docx-viewer.js";
import "./hwp-viewer.js";
import {
  type DocumentPreviewFile,
  type DocumentPreviewKind,
  formatBytes,
  formatLineStats,
  type VideoPreviewSource,
} from "./dom.js";
import "./file-viewer/components/audio-viewer.js";
import "./file-viewer/components/details.js";
import "./file-viewer/components/video-viewer.js";
import type {
  CodeNameMessage,
  CodeNamePosition,
  CodeNamesState,
} from "./file-viewer/code-names.js";
import type { CaffoldFileDetails } from "./file-viewer/components/details.js";
import "./file-viewer/components/code-viewer.js";
import type {
  CaffoldCodeViewer,
  CodeFile,
  CodeFitDetail,
  CodePosition,
  ViewerPosition,
  ViewerPositionOptions,
} from "./file-viewer/components/code-viewer.js";
import "./file-viewer/components/diff-viewer.js";
import type {
  CaffoldDiffViewer,
  FileDiff,
} from "./file-viewer/components/diff-viewer.js";
import "./file-viewer/components/visual-diff.js";
import type {
  CaffoldVisualDiff,
  VisualMode,
  VisualModeIntentDetail,
} from "./file-viewer/components/visual-diff.js";
import "./file-viewer/components/zoom-control.js";
import type {
  CaffoldZoomControl,
  ZoomControlIntentDetail,
} from "./file-viewer/components/zoom-control.js";
import {
  PreviewFiles,
  type PreviewSlot,
  VISUAL_SLOTS,
} from "./file-viewer/preview-files.js";
import {
  diffViewerPresentation,
  type FilePlace,
  sourceViewerPresentation,
  type ViewerDiff,
  type ViewerPresentation,
  type ViewerSource,
} from "./file-viewer-presentation.js";
import { inlineIcon } from "./icons.js";
import "./loading-text.js";
import "./markdown-preview.js";
import type {
  CaffoldMarkdownPreview,
  ScrollPosition,
} from "./markdown-preview.js";
import type { PageAnchor } from "./page-anchor.js";
import "./pdf-viewer.js";
import "./pptx-viewer.js";
import "./segmented-control.js";
import type {
  CaffoldSegmentedControl,
  SegmentedControlIntentDetail,
} from "./segmented-control.js";
import {
  readZoomPlace,
  returnToZoomPlace,
  type ViewerZoom,
  type ViewerZoomShownDetail,
  type ZoomPlace,
} from "./viewer-zoom.js";
import "./xlsx-viewer.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import { CaffoldElement } from "../caffold-element.js";
import { DrawnRef, drawn } from "./drawn-refs.js";
import type { WorkbookPosition } from "./xlsx-viewer.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./file-viewer.css.js";

// How long switching to another file keeps showing the previous one as it was.
// Past it, file content stays and fades while the next one loads; anything
// else gives way to the loading state.
const RETAINED_CONTENT_MS = 180;

// Where a view was last read, in the terms of the leaf that drew it: the row
// at the top for source or a diff, a scroll position for Markdown, the page at
// the top for a paged document or Visual, and the sheets of a workbook. Its
// owner keeps one for each view and hands it back when it shows the view
// again.
export type ReadingPosition =
  | CodePosition
  | ScrollPosition
  | PageAnchor
  | WorkbookPosition;

// Whether source and diffs wrap their long lines, and whether source shows its
// minimap, are the device's choices: each is kept in the browser, and every
// file viewer on the page follows a change.
const WRAP_STORAGE_KEY = "caffold:file-viewer-wrap";
const WRAP_CHANGE_EVENT = "caffold:file-viewer-wrap-change";

const MINIMAP_STORAGE_KEY = "caffold:file-viewer-minimap";
const MINIMAP_CHANGE_EVENT = "caffold:file-viewer-minimap-change";

// A document preview hands its file to the viewer of its kind, or its address
// to a video's, with where the file opens to each kind but audio and video and
// the size it is drawn at to each kind but a workbook, audio, or video.
interface DocumentViewerBinding {
  file: DocumentPreviewFile | null;
  video: VideoPreviewSource | null;
  position: ReadingPosition | null;
  viewer: DrawnRef<DocumentViewer>;
  zoom: ViewerZoom;
  zoomDragging: boolean;
  zoomShown: (event: CustomEvent<ViewerZoomShownDetail>) => void;
  // Whether the document stays on view, out of reach, while the next file
  // loads.
  waiting: boolean;
}

const DOCUMENT_VIEWERS: Record<
  DocumentPreviewKind,
  (binding: DocumentViewerBinding) => TemplateResult
> = {
  audio: (binding) =>
    html`<caffold-audio-viewer
      ${drawn(binding.viewer)}
      ?inert=${binding.waiting}
      .file=${binding.file}
      .waiting=${binding.waiting}
    ></caffold-audio-viewer>`,
  video: (binding) =>
    html`<caffold-video-viewer
      ${drawn(binding.viewer)}
      ?inert=${binding.waiting}
      .source=${binding.video}
      .waiting=${binding.waiting}
    ></caffold-video-viewer>`,
  pdf: (binding) =>
    html`<caffold-pdf-viewer
      ${drawn(binding.viewer)}
      ?inert=${binding.waiting}
      .file=${binding.file}
      .position=${pageAnchorIn(binding.position)}
      .zoom=${binding.zoom}
      .zoomDragging=${binding.zoomDragging}
      @caffold:viewer-zoom-shown=${binding.zoomShown}
    ></caffold-pdf-viewer>`,
  docx: (binding) =>
    html`<caffold-docx-viewer
      ${drawn(binding.viewer)}
      ?inert=${binding.waiting}
      .file=${binding.file}
      .position=${pageAnchorIn(binding.position)}
      .zoom=${binding.zoom}
      @caffold:viewer-zoom-shown=${binding.zoomShown}
    ></caffold-docx-viewer>`,
  hwp: (binding) =>
    html`<caffold-hwp-viewer
      ${drawn(binding.viewer)}
      ?inert=${binding.waiting}
      .file=${binding.file}
      .position=${pageAnchorIn(binding.position)}
      .zoom=${binding.zoom}
      .zoomDragging=${binding.zoomDragging}
      @caffold:viewer-zoom-shown=${binding.zoomShown}
    ></caffold-hwp-viewer>`,
  pptx: (binding) =>
    html`<caffold-pptx-viewer
      ${drawn(binding.viewer)}
      ?inert=${binding.waiting}
      .file=${binding.file}
      .position=${pageAnchorIn(binding.position)}
      .zoom=${binding.zoom}
      @caffold:viewer-zoom-shown=${binding.zoomShown}
    ></caffold-pptx-viewer>`,
  xlsx: (binding) =>
    html`<caffold-xlsx-viewer
      ${drawn(binding.viewer)}
      ?inert=${binding.waiting}
      .file=${binding.file}
      .position=${workbookIn(binding.position)}
    ></caffold-xlsx-viewer>`,
};

// Each image or document opens fitted to the width.
const FIT_WIDTH: ViewerZoom = Object.freeze({ fit: "width" });

interface PreviewImage extends ViewerSource {
  path: string;
  name: string;
  imageType: string;
}

interface PreviewDocument extends ViewerSource {
  kind: DocumentPreviewKind;
  path: string;
}

// What the viewer of every document kind offers.
interface DocumentViewer extends HTMLElement {
  scrollSurfaceScope(pull: ScrollSurfacePull): ScrollSurfaceScope;
  actionHintScope?(pull: ActionHintPull): ActionHintScope;
  readingPosition(): PageAnchor | WorkbookPosition | null;
}

// Where a newly shown file, diff, or Markdown preview opens. Besides what the
// leaf itself is asked for, its owner may hand back where the view was last
// read.
type OpenOptions = ViewerPositionOptions & {
  position?: ReadingPosition | null;
};

export type {
  CodeNameIntentDetail,
  CodeNameMessage,
  CodeNamePosition,
  CodeNamesState,
} from "./file-viewer/code-names.js";

// The action a notice offers, which its owner carries out.
export type FileViewerNoticeAction = "view-preview" | "view-source";

export interface FileViewerNoticeActionDetail {
  action: FileViewerNoticeAction;
}

// A file before or after the open one in its owner's list of changes: its
// path as the owner opens it, and its name and folder as the card shows them.
export interface AdjacentFile {
  path: string;
  name: string;
  folder: string;
}

export interface AdjacentFiles {
  previous: AdjacentFile | null;
  next: AdjacentFile | null;
}

// The adjacent file the person chose, which its owner opens.
export interface FileViewerOpenAdjacentDetail {
  path: string;
}

const NOTICE_ACTION_ICONS: Record<FileViewerNoticeAction, string> = {
  "view-preview": "Eye",
  "view-source": "CodeXml",
};

type ViewerState =
  | { status: "empty" }
  | {
      status: "loading";
      presentation: ViewerPresentation | null;
      waited: boolean;
    }
  | { status: "error"; presentation: ViewerPresentation | null; error: Error }
  | {
      status: "notice";
      message: string;
      actionLabel: string;
      action: FileViewerNoticeAction | null;
      presentation: ViewerPresentation;
    }
  | {
      status: "file";
      presentation: ViewerPresentation;
      file: CodeFile;
      position: ViewerPosition;
    }
  | { status: "markdown"; presentation: ViewerPresentation }
  | { status: "image"; image: PreviewImage; presentation: ViewerPresentation }
  | {
      status: "document";
      document: PreviewDocument;
      presentation: ViewerPresentation;
    }
  | {
      status: "diff";
      presentation: ViewerPresentation;
      diff: FileDiff;
      position: ViewerPosition;
    }
  | { status: "visual"; presentation: ViewerPresentation };

// The change representations an owner without its own control offers in the
// viewer's header, as Commit and Compare do for a file with both.
export interface FileViewerChangeChoices {
  choices: Array<{ value: string; label: string; icon: string }>;
  selected: string;
}

export interface FileViewerChangeIntentDetail {
  representation: string;
}

interface RetainedContent {
  presentation: ViewerPresentation | null;
  timer: number;
  // Past RETAINED_CONTENT_MS with file content shown: the header names the
  // file asked for and the content fades until the next state arrives.
  waiting: boolean;
}

let viewerInstanceId = 0;

@customElement("caffold-review-file-viewer")
export class CaffoldReviewFileViewer extends CaffoldElement {
  @state()
  private accessor state: ViewerState = { status: "empty" };
  @state()
  private accessor closeLabel: LocalizedText = copy.backFiles;
  @state()
  private accessor closeMode: "back" | "close" = "close";
  // Until the picture is drawn, its place says it is loading rather than
  // showing an empty image the browser would draw as broken.
  @state()
  private accessor imageDrawn = false;
  // The drawn picture's own width, which a zoom percent takes a share of.
  @state()
  private accessor imageNaturalWidth = 0;
  // Where the next document file handed to its viewer opens.
  @state()
  private accessor documentPosition: ReadingPosition | null = null;
  // How Visual compares the two sides; it stays while files change.
  @state()
  private accessor visualMode: VisualMode = "side";
  @state()
  private accessor changeChoices: FileViewerChangeChoices = {
    choices: [],
    selected: "",
  };
  @state()
  private accessor wrap = false;
  @state()
  private accessor minimap = false;

  // Whether the source shown is in view whole, as its viewer says.
  @state()
  private accessor sourceFits = false;

  // The size an image or a document is drawn at, as chosen in Zoom. Showing
  // another file starts it again fitted to the width; reading the same file
  // again keeps it.
  @state()
  private accessor zoom: ViewerZoom = FIT_WIDTH;
  // Whether the person holds Zoom's slider.
  @state()
  private accessor zoomDragging = false;
  // The percent of its own size the image or the document's page at the top
  // is drawn at, as measured or as its viewer says; null until it is drawn.
  @state()
  private accessor shownPercent: number | null = null;
  // Whether names in Source and the new side of a diff can be pressed; only
  // an owner that shows the working tree hands this over.
  @state()
  private accessor codeNames: CodeNamesState | null = null;
  @state()
  private accessor adjacentFiles: AdjacentFiles = {
    previous: null,
    next: null,
  };

  static override styles = [
    scopedStyle(actionIcon, ".task-action-icon"),
    scopedStyle(compactIconButton, ".viewer-wrap-button"),
    scopedStyle(compactIconButton, ".viewer-minimap-button"),
    scopedStyle(compactIconButton, ".viewer-zoom-button"),
    scopedStyle(compactIconButton, ".viewer-close-button"),
    scopedStyle(buttonStyle, ".task-secondary-button"),
    styles,
  ];

  private readonly zoomPopoverId: string;
  // Where the files the owner shows sit, for File details.
  private filePlace: FilePlace | undefined;
  private readonly previewFiles = new PreviewFiles((slot) =>
    this.previewChanged(slot),
  );
  private retainedContent: RetainedContent | null = null;
  // Where the image stage was read before the person changed its zoom, to
  // return to once the picture has its new size.
  private imagePlace: ZoomPlace | null = null;
  private imageResize: ResizeObserver | null = null;
  private observedImage: HTMLImageElement | null = null;

  private readonly followWrap = (event: CustomEvent<{ wrap: boolean }>) => {
    this.wrap = event.detail.wrap;
  };

  private readonly followMinimap = (
    event: CustomEvent<{ minimap: boolean }>,
  ) => {
    this.minimap = event.detail.minimap;
  };

  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly details = new DrawnRef<CaffoldFileDetails>(this);
  private readonly zoomControl = new DrawnRef<CaffoldZoomControl>(this);
  private readonly imageStage = new DrawnRef<HTMLDivElement>(this);
  private readonly imagePreview = new DrawnRef<HTMLImageElement>(this);
  private readonly noticeContent = new DrawnRef<HTMLDivElement>(this);
  private readonly codeViewer = new DrawnRef<CaffoldCodeViewer>(this);
  private readonly diffViewer = new DrawnRef<CaffoldDiffViewer>(this);
  private readonly visualDiff = new DrawnRef<CaffoldVisualDiff>(this);
  private readonly changeControl = new DrawnRef<CaffoldSegmentedControl>(this);
  private readonly preview = new DrawnRef<CaffoldMarkdownPreview>(this);
  private readonly documentViewer = new DrawnRef<DocumentViewer>(this);

  constructor() {
    super();
    viewerInstanceId += 1;
    this.zoomPopoverId = `caffold-viewer-zoom-${viewerInstanceId}`;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.wrap = readPreference(WRAP_STORAGE_KEY);
    this.minimap = readPreference(MINIMAP_STORAGE_KEY);

    window.addEventListener(WRAP_CHANGE_EVENT, this.followWrap);
    window.addEventListener(MINIMAP_CHANGE_EVENT, this.followMinimap);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
    // Connected again, the viewer watches its picture anew.
    this.imageResize?.disconnect();
    this.imageResize = null;
    this.observedImage = null;

    window.removeEventListener(WRAP_CHANGE_EVENT, this.followWrap);
    window.removeEventListener(MINIMAP_CHANGE_EVENT, this.followMinimap);
  }

  override render() {
    const state = this.state;
    const offersChange = this.changeChoices.choices.length > 0;
    // Before a file is chosen, the header stands only for the choices an
    // owner offers ahead of it.
    if (state.status === "empty" && !offersChange) {
      return html`
        <section class="viewer-panel empty-panel">
          <p>${translate(copy.selectFileInspectIt)}</p>
        </section>
      `;
    }

    const presentation = state.status === "empty" ? null : state.presentation;
    // While shown content waits for the next file, the header names that
    // file. File details follows that name. The line counts leave with
    // the content they count.
    const waiting = this.retainedContent?.waiting ? this.retainedContent : null;
    const named = waiting ? waiting.presentation : presentation;
    // A header without a file, or over an untitled notice, holds only the
    // owner's choices.
    const title =
      named?.title ||
      (state.status === "empty" || state.status === "notice"
        ? ""
        : translate(copy.file));
    const subtitle = named?.subtitle ?? "";
    const lineStats = waiting ? null : (presentation?.lineStats ?? null);
    const lineCounts = formatLineStats(lineStats);
    const details = named?.details ?? null;
    const closeLabel = translate(this.closeLabel);
    const closeIcon = this.closeMode === "back" ? "ArrowLeft" : "X";

    // The controls for the content precede File details, with or without
    // a choice of representation.
    const zoomable = isZoomable(state);
    const wrapLabel = this.wrap
      ? translate(copy.stopWrappingCodeLines)
      : translate(copy.wrapCodeLines);
    const wrapButton =
      state.status === "file" || state.status === "diff"
        ? html`<button
            ${this.hints.button({
              id: "wrap",
              label: wrapLabel,
              action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            })}
            type="button"
            class="viewer-wrap-button"
            data-action="wrap-code-lines"
            aria-label=${wrapLabel}
            title=${wrapLabel}
            aria-pressed=${this.wrap}
            @click=${this.toggleWrap}
          >
            ${inlineIcon("WrapText", "", "viewer-wrap-icon")}
          </button>`
        : nothing;

    // A diff has no minimap. Where Source is a choice beside it, the button
    // keeps its place, so those choices do not move as the person switches.
    const offersMinimap =
      state.status === "file" ||
      (state.status === "diff" &&
        this.changeChoices.choices.some(({ value }) => value === "source"));
    const minimapAvailable = state.status === "file" && !this.sourceFits;

    const minimapButton = offersMinimap
      ? html`<button
          ${this.hints.button({
            id: "minimap",
            label: translate(copy.minimap),
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            when: minimapAvailable,
          })}
          type="button"
          class="viewer-minimap-button"
          data-action="minimap"
          aria-label=${translate(copy.minimap)}
          title=${translate(copy.minimap)}
          aria-pressed=${minimapAvailable && this.minimap}
          ?disabled=${!minimapAvailable}
          @click=${this.toggleMinimap}
        >
          ${inlineIcon("PictureInPicture2", "", "viewer-minimap-icon")}
        </button>`
      : nothing;

    const zoomButton = zoomable
      ? html`<button
          ${this.hints.button({
            id: "zoom:open",
            label: translate(copy.zoom),
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          type="button"
          class="viewer-zoom-button"
          data-action="zoom"
          popovertarget=${this.zoomPopoverId}
          aria-label=${translate(copy.zoom)}
          title=${translate(copy.zoom)}
        >
          ${inlineIcon("ZoomIn", "", "viewer-zoom-icon")}
        </button>`
      : nothing;

    const header = html`
      <header class="viewer-header">
        <div class="viewer-title-row">
          <button
            ${this.hints.button({
              id: "close",
              label: closeLabel,
              role: "parent",
            })}
            type="button"
            class="viewer-close-button"
            data-action="close-browser-viewer"
            data-close-mode=${this.closeMode}
            aria-label=${closeLabel}
            title=${closeLabel}
            @click=${this.close}
          >
            ${inlineIcon(closeIcon, closeLabel, "viewer-close-icon")}
          </button>
          <div class="viewer-title-block">
            <h2 title=${title}><bdi>${title}</bdi></h2>
            ${
              subtitle || lineStats
                ? html`<div class="viewer-subtitle-row">
                    ${
                      subtitle
                        ? html`<span class="viewer-subtitle">${subtitle}</span>`
                        : nothing
                    }
                    ${
                      lineCounts
                        ? html`<span
                            class="viewer-line-stats"
                            aria-label=${lineCounts.label}
                          >
                            <span
                              class="is-addition"
                              aria-hidden="true"
                              dir="ltr"
                            >${lineCounts.additions}</span>
                            <span
                              class="is-deletion"
                              aria-hidden="true"
                              dir="ltr"
                            >${lineCounts.deletions}</span>
                          </span>`
                        : nothing
                    }
                  </div>`
                : nothing
            }
          </div>
          <div class="viewer-actions">
            ${
              offersChange
                ? html`<caffold-segmented-control
                      ${drawn(this.changeControl)}
                      class="viewer-change-control"
                      data-choice-count=${this.changeChoices.choices.length}
                      @caffold:segmented-control-intent=${this.chooseChange}
                    ></caffold-segmented-control>`
                : nothing
            }
            ${wrapButton}${minimapButton}${zoomButton}
            ${
              details
                ? html`<caffold-file-details
                    ${drawn(this.details)}
                    .details=${details}
                    .fetchedSize=${waiting ? "" : formatBytes(this.previewFiles.size)}
                  ></caffold-file-details>`
                : nothing
            }
          </div>
        </div>
        ${
          zoomable
            ? html`<caffold-zoom-control
                ${drawn(this.zoomControl)}
                ${this.keyboard.popover({
                  id: "zoom",
                  label: translate(copy.zoom),
                  sessionBound: true,
                })}
                id=${this.zoomPopoverId}
                class="viewer-zoom-popover"
                popover="auto"
                aria-label=${translate(copy.zoom)}
                .snapshot=${{ zoom: this.zoom, percent: this.shownPercent }}
                @beforetoggle=${returnPopoverFocus}
                @caffold:zoom-control-intent=${this.chooseZoom}
                @caffold:keyboard-session-dismiss=${this.closeZoomPopover}
              ><caffold-keyboard-navigation-presentation
                ${this.keyboard.presentation()}
              ></caffold-keyboard-navigation-presentation></caffold-zoom-control>`
            : nothing
        }
      </header>
    `;

    // The files before and after this one end a diff, a file, a Visual
    // comparison, or a notice about a file. A leaf viewer shows the cards
    // after its content; a notice shows them under itself. Source and Diff
    // keep the cards out of their scroll area, so they also take a hidden
    // copy that holds the cards' room at its end.
    const { previous, next } = this.adjacentFiles;
    const adjacentFiles =
      previous || next
        ? html`<nav
            class="viewer-adjacent-files"
            slot="end"
            aria-label=${translate(copy.changedFiles)}
          >${this.adjacentCards(true)}</nav>`
        : nothing;
    const adjacentRoom =
      previous || next
        ? html`<div
            class="viewer-adjacent-files"
            slot="end-room"
            inert
          >${this.adjacentCards(false)}</div>`
        : nothing;

    // The header is written once for every state, so it and the choices in it
    // stay as the file, its representation, or its loading changes.
    let panelClass = "viewer-panel";
    let headerShown = true;
    let body: TemplateResult;
    switch (state.status) {
      case "empty":
        panelClass = "viewer-panel empty-panel";
        body = html`<p class="viewer-empty-message">${translate(copy.selectFileInspectIt)}</p>`;
        break;
      case "loading":
        panelClass = "viewer-panel loading-panel";
        body = html`<caffold-loading-text
          ?immediate=${state.waited}
        >${translate(copy.loadingFile)}</caffold-loading-text>`;
        break;
      case "error":
        panelClass = "viewer-panel error-panel";
        body = html`<p class="surface-message">${state.error.message}</p>`;
        break;
      case "notice": {
        const { title, details } = state.presentation;
        let noticeAction: TemplateResult | typeof nothing = nothing;
        if (details?.downloadPath) {
          noticeAction = html`<a
            ${this.hints.link({
              id: "notice:download",
              label: translate(copy.download),
              action: ACTION_HINT_ACTION.LINK_OPEN,
            })}
            class="task-secondary-button"
            href=${downloadUrl(details.downloadPath)}
            download=${details.name}
          >${inlineIcon("Download", "", "task-action-icon")}${translate(copy.download)}</a>`;
        } else if (state.actionLabel && state.action) {
          noticeAction = html`<button
            ${this.hints.button({
              id: `notice:${state.action}`,
              label: state.actionLabel,
              role: "notice",
              when:
                state.action === "view-source" ||
                state.action === "view-preview",
            })}
            type="button"
            class="task-secondary-button"
            data-action=${state.action}
            @click=${this.chooseNoticeAction}
          >${inlineIcon(NOTICE_ACTION_ICONS[state.action], "", "task-action-icon")}${state.actionLabel}</button>`;
        }

        panelClass = title
          ? "viewer-panel notice-panel"
          : "viewer-panel notice-panel empty-panel";
        headerShown = Boolean(title) || offersChange;
        body = html`
          <div
            ${drawn(this.noticeContent)}
            ${this.surfaces.surface({
              id: "notice:scroll",
              label: (name) =>
                translate(copy.titleNotice, {
                  title: directionalValue(title || name),
                }),
              clipRoots: () => [this, this.noticeContent.value],
            })}
            class="viewer-notice-content"
          >
            <p>${state.message}</p>
            ${noticeAction}
          </div>
          ${title ? adjacentFiles : nothing}
        `;
        break;
      }
      case "diff":
        panelClass = "viewer-panel file-panel diff-panel";
        body = html`<caffold-diff-viewer
          ${drawn(this.diffViewer)}
          ?inert=${waiting !== null}
          .diff=${state.diff}
          .position=${state.position}
          .wrap=${this.wrap}
          .names=${this.codeNames}
        >${adjacentFiles}${adjacentRoom}</caffold-diff-viewer>`;
        break;
      case "visual":
        panelClass = "viewer-panel file-panel visual-panel";
        body = html`<caffold-visual-diff
          ${drawn(this.visualDiff)}
          ?inert=${waiting !== null}
          @caffold:visual-diff-mode-intent=${this.chooseVisualMode}
        >${adjacentFiles}</caffold-visual-diff>`;
        break;
      case "image": {
        const imageLoading = this.imageDrawn
          ? nothing
          : html`<caffold-loading-text>${translate(copy.loadingImage)}</caffold-loading-text>`;
        // CSS fits the picture; a percent is drawn as that share of its own
        // width.
        const zoom = this.zoom;
        const zoomWidth =
          "percent" in zoom && this.imageNaturalWidth
            ? `--image-zoom-width: ${(this.imageNaturalWidth * zoom.percent) / 100}px`
            : nothing;

        panelClass = "viewer-panel image-panel";
        body = html`
          <div
            ${drawn(this.imageStage)}
            ${this.surfaces.surface({
              id: "image:scroll",
              label: (name) =>
                translate(copy.nameImage, {
                  name: directionalValue(state.image.name || name),
                }),
              axes: ["vertical", "horizontal"],
              clipRoots: () => [this, this.imageStage.value],
              when: waiting === null,
            })}
            class="image-stage"
            ?inert=${waiting !== null}
            data-zoom=${"fit" in zoom ? zoom.fit : "percent"}
          >
            <img
              ${drawn(this.imagePreview)}
              class="image-preview"
              style=${zoomWidth}
              src=${this.imageSource || nothing}
              alt=${state.image.name}
              ?hidden=${!this.imageDrawn}
              @load=${this.showDrawnImage}
              @error=${this.showImageFailure}
            >
            ${imageLoading}
          </div>
        `;
        break;
      }
      case "document":
        panelClass = "viewer-panel file-panel document-panel";
        body = DOCUMENT_VIEWERS[state.document.kind]({
          file: this.previewFiles.document,
          video: this.previewFiles.video,
          position: this.documentPosition,
          viewer: this.documentViewer,
          zoom: this.zoom,
          zoomDragging: this.zoomDragging,
          zoomShown: this.showZoomShown,
          waiting: waiting !== null,
        });
        break;
      case "markdown":
        panelClass = "viewer-panel file-panel markdown-panel";
        body = html`<caffold-markdown-preview
          ${drawn(this.preview)}
          ?inert=${waiting !== null}
        ></caffold-markdown-preview>`;
        break;
      case "file":
        panelClass = "viewer-panel file-panel";
        body = html`<caffold-code-viewer
          ${drawn(this.codeViewer)}
          ?inert=${waiting !== null}
          .file=${state.file}
          .position=${state.position}
          .wrap=${this.wrap}
          .minimap=${this.minimap}
          .names=${this.codeNames}
          @caffold:code-fit=${this.showSourceFit}
        >${adjacentFiles}${adjacentRoom}</caffold-code-viewer>`;
        break;
    }

    return html`
      <section
        class=${panelClass}
        ?data-waiting=${waiting !== null}
        aria-busy=${state.status === "loading" || waiting ? "true" : nothing}
      >${headerShown ? header : nothing}${body}${
        waiting
          ? html`<caffold-loading-text
              class="viewer-waiting-text"
            >${translate(copy.loadingFile)}</caffold-loading-text>`
          : nothing
      }</section>
    `;
  }

  override updated() {
    this.changeControl.value?.setSnapshot({
      label: translate(copy.changeView),
      actionVerb: translate(copy.show),
      selected: this.changeChoices.selected,
      choices: this.changeChoices.choices,
    });

    this.observeImageSize();
    const place = this.imagePlace;
    const stage = this.imageStage.value;
    if (place && stage) {
      this.imagePlace = null;
      returnToZoomPlace(stage, [], place);
    }
  }

  get status() {
    return this.state.status;
  }

  deactivate() {
    this.cancelRetainedContent();
    this.details.value?.deactivate();
    this.closeZoomPopover();
    this.previewFiles.retain([]);
    this.imageDrawn = false;
    this.requestUpdate();
  }

  setEmpty() {
    this.cancelRetainedContent();
    this.state = { status: "empty" };
    this.show();
  }

  // Shown content stays until the next state arrives. A wait that outlasts
  // RETAINED_CONTENT_MS names the file asked for and fades file content, or
  // turns anything else into the loading state. Requests made while already
  // waiting keep that wait and its original deadline.
  setLoading(presentation: ViewerPresentation | null = null) {
    if (this.retainedContent) {
      this.retainedContent.presentation = presentation;
      if (this.retainedContent.waiting) {
        this.details.value?.deactivate();
        this.requestUpdate();
      }
      return;
    }
    if (this.state.status === "loading") {
      this.state = { ...this.state, presentation };
      this.show();
      return;
    }
    if (this.state.status !== "empty") {
      const retained: RetainedContent = {
        presentation,
        timer: 0,
        waiting: false,
      };
      retained.timer = window.setTimeout(
        () => this.finishRetainedContent(retained),
        RETAINED_CONTENT_MS,
      );
      this.retainedContent = retained;
      return;
    }
    this.state = { status: "loading", presentation, waited: false };
    this.show();
  }

  setFile(file: CodeFile & ViewerSource, options: OpenOptions = {}) {
    this.cancelRetainedContent();
    this.state = {
      status: "file",
      presentation: sourceViewerPresentation(file, this.filePlace),
      file,
      position: this.nextPosition(options),
    };
    this.show(options.preserveScroll);
  }

  // `imageRoot` is the Task root that an image address starting with "/"
  // is read from.
  setMarkdown(
    file: ViewerSource & { content: string },
    {
      imageRoot = "",
      preserveScroll,
      position,
    }: OpenOptions & { imageRoot?: string } = {},
  ) {
    this.cancelRetainedContent();
    this.state = {
      status: "markdown",
      presentation: sourceViewerPresentation(file, this.filePlace),
    };
    this.show(preserveScroll);
    this.markdownPreview?.setMarkdown(file.content, {
      preserveScroll,
      scroll: scrollIn(position),
      images: {
        folder: `${file.path ?? ""}`.split("/").slice(0, -1).join("/"),
        root: imageRoot,
      },
    });
  }

  // `recheck` says the file may have changed since it was fetched.
  setImage(
    image: PreviewImage,
    { recheck = false }: { recheck?: boolean } = {},
  ) {
    this.cancelRetainedContent();
    const sameImage =
      this.state.status === "image" && this.state.image.path === image.path;
    if (!sameImage) {
      this.imageDrawn = false;
      this.imageNaturalWidth = 0;
      this.startZoom();
    }
    this.state = {
      status: "image",
      image,
      presentation: sourceViewerPresentation(image, this.filePlace),
    };
    this.show(recheck && sameImage);
    this.previewFiles.showImage("file", imageUrl(image.path), recheck);
  }

  // `recheck` says the file may have changed since it was fetched.
  // `position` is where the document opens when its viewer is handed the
  // file; a newer copy opens where the one before it was read.
  setDocument(
    previewDocument: PreviewDocument,
    {
      recheck = false,
      position = null,
    }: { recheck?: boolean; position?: ReadingPosition | null } = {},
  ) {
    this.cancelRetainedContent();
    const previous = this.state;
    const sameDocument =
      previous.status === "document" &&
      previous.document.path === previewDocument.path;
    if (!sameDocument) {
      this.startZoom();
    }
    this.documentPosition = position;
    this.state = {
      status: "document",
      document: previewDocument,
      presentation: sourceViewerPresentation(previewDocument, this.filePlace),
    };
    this.show(recheck && sameDocument);

    if (
      previous.status !== "document" ||
      previous.document.kind !== previewDocument.kind
    ) {
      // A new viewer holds nothing yet, so the file is fetched for it.
      this.previewFiles.release("file");
    }
    const url = documentUrl(previewDocument.path);
    if (previewDocument.kind === "video") {
      this.previewFiles.showVideo(url, recheck);
    } else {
      this.previewFiles.showDocument(url, recheck);
    }
  }

  // Shows the two sides of a change as pictures. A side git keeps is fetched
  // once for its blob id; the working tree side is asked for again on
  // `recheck`, as a preview is, since the file may have changed. `position`,
  // when given, is where the change opens once its pictures are drawn.
  setVisual(
    versions: GitDiffVersions,
    {
      recheck = false,
      presentation,
      position,
    }: {
      recheck?: boolean;
      presentation: ViewerPresentation;
      position?: ReadingPosition | null;
    },
  ) {
    this.cancelRetainedContent();
    this.state = { status: "visual", presentation };
    this.show();

    for (const slot of VISUAL_SLOTS) {
      const version = versions[slot];
      if (!version) {
        this.previewFiles.release(slot);
        continue;
      }
      this.previewFiles.showImage(
        slot,
        visualVersionUrl(versions, version),
        recheck && version.source === "workingTree",
      );
    }
    this.drawVisualSides(
      position === undefined ? {} : { position: pageAnchorIn(position) },
    );
  }

  // An owner without its own representation control names the change
  // representations the shown file offers; none hides the control.
  setChangeChoices(snapshot: FileViewerChangeChoices) {
    this.changeChoices = {
      choices: [...snapshot.choices],
      selected: snapshot.selected,
    };
  }

  setDiff(
    diff: FileDiff & ViewerDiff,
    options: OpenOptions & { presentation?: ViewerPresentation } = {},
  ) {
    this.cancelRetainedContent();
    const {
      presentation = diffViewerPresentation(diff, this.filePlace),
      ...viewerOptions
    } = options;
    this.state = {
      status: "diff",
      presentation,
      diff,
      position: this.nextPosition(viewerOptions),
    };
    this.show();
  }

  // A notice about a file gives its name as `title`, or its `presentation` to
  // keep File details and offer Download.
  setNotice(
    message: string | (() => string),
    options: {
      actionLabel?: string;
      action?: FileViewerNoticeAction;
      title?: string;
      presentation?: ViewerPresentation;
    } = {},
  ) {
    this.cancelRetainedContent();
    this.state = {
      status: "notice",
      get message() {
        return typeof message === "function" ? message() : message;
      },
      get actionLabel() {
        return options.actionLabel ?? "";
      },
      action: options.action ?? null,
      presentation: options.presentation ?? { title: options.title ?? "" },
    };
    this.show();
  }

  // Shows why a text read failed. Nothing is wrong with a file that is not text
  // or is too large, so it gets a notice; a file that is missing or could not be
  // read gets an error.
  setReadFailure(presentation: ViewerPresentation, error: unknown) {
    switch ((error as TaskResponseError | null)?.code) {
      case "binary_file":
      case "invalid_utf8":
        this.setNotice(() => translate(copy.fileCannotBePreviewed), {
          presentation,
        });
        return;
      case "file_too_large":
        this.setNotice(() => translate(copy.largeTextCannotBePreviewed), {
          presentation,
        });
        return;
      case "not_found":
        this.setError(presentation, localizedError(copy.fileNotFound));
        return;
      default:
        this.setError(presentation, localizedError(copy.cannotOpenFile));
    }
  }

  setError(presentation: ViewerPresentation | null, error: Error) {
    this.cancelRetainedContent();
    this.state = { status: "error", presentation, error };
    this.show();
  }

  // Markdown keeps its own place when it is drawn again, so this is where
  // source or a diff is read.
  captureContentScroll(): CodePosition | null {
    const viewer = this.codeViewer.value ?? this.diffViewer.value;
    return viewer?.getScrollState() ?? null;
  }

  // Where the content shown was last read while it was on screen, which
  // `captureContentScroll` cannot tell once the viewer has left the page.
  readingPosition(): ReadingPosition | null {
    switch (this.state.status) {
      case "file":
        return this.codeViewer.value?.readingPosition() ?? null;
      case "diff":
        return this.diffViewer.value?.readingPosition() ?? null;
      case "markdown":
        return this.preview.value?.readingPosition() ?? null;
      case "document":
        return this.documentViewer.value?.readingPosition() ?? null;
      case "visual":
        return this.visualDiff.value?.readingPosition() ?? null;
      default:
        return null;
    }
  }

  visibleLine() {
    const viewer = this.codeViewer.value ?? this.diffViewer.value;
    return viewer?.visibleLine() ?? null;
  }

  scrollToLine(line: number | string | null | undefined) {
    const viewer = this.codeViewer.value ?? this.diffViewer.value;
    return viewer?.scrollToLine(line) ?? false;
  }

  setPlace(place: FilePlace | undefined) {
    this.filePlace = place;
  }

  setCloseLabel(label: LocalizedText) {
    this.closeLabel = label;
  }

  setCloseMode(mode: string) {
    this.closeMode = mode === "back" ? "back" : "close";
  }

  // The files before and after the open one in the owner's list of changes.
  setAdjacentFiles({ previous, next }: AdjacentFiles) {
    this.adjacentFiles = { previous: previous ?? null, next: next ?? null };
  }

  // `actions` names what each control does: Back or close (`parent`) and a
  // `notice` button here, File details' button (`details`), and a preview's
  // `link` and `button`. Only the child the state draws has a ref.
  actionHintScope(pull: ActionHintPull = {}) {
    const own = this.hints.scope(pull);
    const clipRoots = [this, ...(pull.clipRoots ?? [])];
    return mergeActionHintScopes(
      own,
      this.details.value?.actionHintScope({ ...pull, clipRoots }),
      this.changeControl.value?.actionHintScope({
        scopeId: `${pull.scopeId}:change`,
        actionId: pull.actions?.axis,
        clipRoots,
      }),
      // Content waiting for the next file takes no input.
      ...(this.retainedContent?.waiting
        ? []
        : [
            this.visualDiff.value?.actionHintScope({
              ...pull,
              scopeId: `${pull.scopeId}:visual`,
              clipRoots,
            }),
            this.codeViewer.value?.actionHintScope({
              scopeId: `${pull.scopeId}:source`,
              clipRoots,
            }),
            this.diffViewer.value?.actionHintScope({
              scopeId: `${pull.scopeId}:diff`,
              clipRoots,
            }),
            this.documentViewer.value?.actionHintScope?.({
              ...pull,
              scopeId: `${pull.scopeId}:document`,
              clipRoots,
            }),
            this.preview.value?.actionHintScope({
              ...pull,
              scopeId: `${pull.scopeId}:preview`,
              clipRoots,
            }),
          ]),
    );
  }

  scrollSurfaceScope({
    label = translate(copy.file),
    ...pull
  }: ScrollSurfacePull = {}) {
    const own = this.surfaces.scope({ ...pull, label });
    const state = this.state;
    const title =
      ("presentation" in state && state.presentation?.title) || label;
    const child = (kind: string, childLabel: string) => ({
      ...pull,
      scopeId: `${pull.scopeId}:${kind}`,
      label: childLabel,
      clipRoots: [this, ...(pull.clipRoots ?? [])],
    });

    // Content waiting for the next file takes no input.
    if (this.retainedContent?.waiting) {
      return own;
    }
    return mergeScrollSurfaceScopes(
      own,
      this.codeViewer.value?.scrollSurfaceScope(
        child(
          "source",
          translate(copy.titleSource, { title: directionalValue(title) }),
        ),
      ),
      this.diffViewer.value?.scrollSurfaceScope(
        child(
          "diff",
          translate(copy.titleDiff, { title: directionalValue(title) }),
        ),
      ),
      this.visualDiff.value?.scrollSurfaceScope(
        child(
          "visual",
          translate(copy.titleVisual, { title: directionalValue(title) }),
        ),
      ),
      this.preview.value?.scrollSurfaceScope(
        child(
          "preview",
          translate(copy.titlePreview, { title: directionalValue(title) }),
        ),
      ),
      state.status === "document"
        ? this.documentViewer.value?.scrollSurfaceScope(
            child(
              state.document.kind,
              translate(copy.titlePreview, { title: directionalValue(title) }),
            ),
          )
        : null,
    );
  }

  keyboardNavigationContexts({ scopeId = "" }: { scopeId?: string } = {}) {
    // Each open popover reads the targets inside it: File details its own,
    // and Zoom the controls it draws.
    return mergeKeyboardNavigationContexts(
      this.keyboard.contexts({
        scopeId,
        actionHints: (pull) =>
          mergeActionHintScopes(
            this.hints.scope(pull),
            this.zoomControl.value?.actionHintScope(pull),
          ),
      }),
      this.details.value?.keyboardNavigationContexts({ scopeId }),
      this.codeViewer.value?.keyboardNavigationContexts({
        scopeId: `${scopeId}:source`,
      }),
      this.diffViewer.value?.keyboardNavigationContexts({
        scopeId: `${scopeId}:diff`,
      }),
    );
  }

  setCodeNames(state: CodeNamesState | null) {
    this.codeNames = state;
  }

  // Shows `message` at the pressed name in Source or the diff, when the
  // definition asked for leads nowhere.
  showCodeNameMessage(position: CodeNamePosition, message: CodeNameMessage) {
    const viewer =
      this.state.status === "diff"
        ? this.diffViewer.value
        : this.codeViewer.value;
    return viewer?.showNameMessage(position, message) ?? false;
  }

  // Keep File details open while rechecking the file being read. Only a
  // preview or Visual keeps the files it fetched.
  private show(continuing = false) {
    if (!continuing) this.details.value?.deactivate();
    const status = this.state.status;
    this.previewFiles.retain(
      status === "image" || status === "document"
        ? ["file"]
        : status === "visual"
          ? VISUAL_SLOTS
          : [],
    );
  }

  // A file kept in place keeps where it is read; any other opens where its
  // owner says it was last read, or else at its line or its top.
  private nextPosition(options: OpenOptions): ViewerPosition {
    return {
      scroll: options.preserveScroll
        ? this.captureContentScroll()
        : codePositionIn(options.position),
      line: options.line,
    };
  }

  private finishRetainedContent(retained: RetainedContent) {
    if (this.retainedContent !== retained) {
      return;
    }
    if (showsFileContent(this.state)) {
      this.details.value?.deactivate();
      retained.waiting = true;
      this.requestUpdate();
      return;
    }
    this.retainedContent = null;
    this.state = {
      status: "loading",
      presentation: retained.presentation,
      waited: true,
    };
    this.show();
  }

  private cancelRetainedContent() {
    if (!this.retainedContent) {
      return;
    }
    window.clearTimeout(this.retainedContent.timer);
    this.retainedContent = null;
  }

  private closeZoomPopover() {
    hideOpenPopover(this.zoomControl.value);
  }

  // Another file's preview starts fitted to the width, with Zoom closed.
  private startZoom() {
    this.closeZoomPopover();
    this.zoom = FIT_WIDTH;
    this.zoomDragging = false;
    this.shownPercent = null;
    this.imagePlace = null;
  }

  // The image keeps the point in the middle of what shows where it is.
  private chooseZoom(event: CustomEvent<ZoomControlIntentDetail>) {
    const stage = this.state.status === "image" ? this.imageStage.value : null;
    if (stage) {
      this.imagePlace ??= readZoomPlace(stage, []);
    }
    this.zoom = event.detail.zoom;
    this.zoomDragging = event.detail.dragging;
  }

  private showZoomShown(event: CustomEvent<ViewerZoomShownDetail>) {
    this.shownPercent = event.detail.percent;
  }

  // The picture changes size as it is drawn, zoomed, or given other room, and
  // each change is measured as the percent it shows.
  private observeImageSize() {
    const image = this.imagePreview.value ?? null;
    if (image === this.observedImage) {
      return;
    }
    this.imageResize?.disconnect();
    this.observedImage = image;
    if (image) {
      this.imageResize ??= new ResizeObserver(() => this.measureImage());
      this.imageResize.observe(image);
    }
  }

  private measureImage() {
    const image = this.imagePreview.value;
    if (this.state.status !== "image" || !this.imageDrawn || !image) {
      return;
    }
    if (image.naturalWidth) {
      this.shownPercent =
        (image.getBoundingClientRect().width / image.naturalWidth) * 100;
    }
  }

  private close() {
    this.dispatchEvent(
      new CustomEvent("caffold:close-file-viewer", {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private chooseNoticeAction() {
    if (this.state.status !== "notice" || !this.state.action) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<FileViewerNoticeActionDetail>(
        "caffold:file-viewer-notice-action",
        { detail: { action: this.state.action } },
      ),
    );
  }

  // The Previous and Next cards. The copy that holds their room draws the
  // same cards without their actions.
  private adjacentCards(actionable: boolean) {
    const { previous, next } = this.adjacentFiles;
    return html`
      ${
        previous
          ? html`<button
              ${
                actionable
                  ? this.hints.button({
                      id: "adjacent:previous",
                      when: !this.retainedContent?.waiting,
                      label: translate(copy.previousFileName, {
                        name: directionalValue(previous.name),
                      }),
                      action: ACTION_HINT_ACTION.FILE_OPEN,
                    })
                  : nothing
              }
              type="button"
              class="viewer-adjacent-file viewer-adjacent-previous"
              data-adjacent-path=${previous.path}
              @click=${actionable ? this.openAdjacent : nothing}
            >
              <span class="viewer-adjacent-caption">${inlineIcon(
                "ArrowLeft",
                "",
                "viewer-adjacent-icon",
              )}${translate(copy.previous)}</span>
              <span class="viewer-adjacent-name"><bdi>${previous.name}</bdi></span>
              <span class="viewer-adjacent-folder"
                ><span dir="ltr">${previous.folder}</span></span
              >
            </button>`
          : nothing
      }
      ${
        next
          ? html`<button
              ${
                actionable
                  ? this.hints.button({
                      id: "adjacent:next",
                      when: !this.retainedContent?.waiting,
                      label: translate(copy.nextFileName, {
                        name: directionalValue(next.name),
                      }),
                      action: ACTION_HINT_ACTION.FILE_OPEN,
                    })
                  : nothing
              }
              type="button"
              class="viewer-adjacent-file viewer-adjacent-next"
              data-adjacent-path=${next.path}
              @click=${actionable ? this.openAdjacent : nothing}
            >
              <span class="viewer-adjacent-caption">${translate(copy.next)}${inlineIcon(
                "ArrowRight",
                "",
                "viewer-adjacent-icon",
              )}</span>
              <span class="viewer-adjacent-name"><bdi>${next.name}</bdi></span>
              <span class="viewer-adjacent-folder"
                ><span dir="ltr">${next.folder}</span></span
              >
            </button>`
          : nothing
      }
    `;
  }

  private openAdjacent(event: Event) {
    const path = (event.currentTarget as HTMLElement).dataset.adjacentPath;
    if (!path) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<FileViewerOpenAdjacentDetail>(
        "caffold:file-viewer-open-adjacent",
        { bubbles: true, composed: true, detail: { path } },
      ),
    );
  }

  private chooseVisualMode(event: CustomEvent<VisualModeIntentDetail>) {
    this.visualMode = event.detail.mode;
    this.drawVisualSides();
  }

  // Every file viewer on the page, this one included, follows the change.
  private toggleWrap() {
    const wrap = !this.wrap;
    writePreference(WRAP_STORAGE_KEY, wrap);
    window.dispatchEvent(
      new CustomEvent(WRAP_CHANGE_EVENT, { detail: { wrap } }),
    );
  }

  private toggleMinimap() {
    const minimap = !this.minimap;
    writePreference(MINIMAP_STORAGE_KEY, minimap);
    window.dispatchEvent(
      new CustomEvent(MINIMAP_CHANGE_EVENT, { detail: { minimap } }),
    );
  }

  private showSourceFit(event: CustomEvent<CodeFitDetail>) {
    this.sourceFits = event.detail.fits;
  }

  private chooseChange(event: CustomEvent<SegmentedControlIntentDetail>) {
    // The owner, not a review surface above, carries the choice out.
    event.stopPropagation();
    this.dispatchEvent(
      new CustomEvent<FileViewerChangeIntentDetail>(
        "caffold:file-viewer-change-intent",
        { detail: { representation: `${event.detail?.value ?? ""}` } },
      ),
    );
  }

  // A picture let go of for another file's may still finish loading. A newer
  // copy may have another size and keep its place's, so it is measured once
  // it is drawn as well as when its place changes.
  private showDrawnImage(event: Event) {
    const image = event.currentTarget as HTMLImageElement;
    if (image.src && image.src === this.imageSource) {
      this.imageDrawn = true;
      this.imageNaturalWidth = image.naturalWidth;
      void this.updateComplete.then(() => this.measureImage());
    }
  }

  private showImageFailure() {
    if (this.state.status !== "image") {
      return;
    }
    this.setError(
      sourceViewerPresentation(this.state.image, this.filePlace),
      localizedError(copy.imagePreviewFailedLoad),
    );
  }

  private get imageSource() {
    const picture = this.previewFiles.picture("file");
    return picture?.status === "fetched" ? picture.url : "";
  }

  private previewChanged(slot: PreviewSlot) {
    if (slot !== "file") {
      this.drawVisualSides();
    } else if (this.previewFiles.picture("file")?.status === "failed") {
      this.showImageFailure();
    } else {
      this.requestUpdate();
    }
  }

  private drawVisualSides({ position }: { position?: PageAnchor | null } = {}) {
    if (this.state.status !== "visual") {
      return;
    }
    this.visualDiffElement?.setComparison({
      sides: {
        before: this.previewFiles.picture("before"),
        after: this.previewFiles.picture("after"),
      },
      mode: this.visualMode,
      position,
    });
  }

  // The preview is drawn the first time it is needed, which is right after
  // the viewer switches to it.
  private get markdownPreview() {
    this.performUpdate();
    return this.preview.value;
  }

  // Visual is drawn the first time it is needed, which is right after the
  // viewer switches to it.
  private get visualDiffElement() {
    this.performUpdate();
    return this.visualDiff.value;
  }
}

// A notice, an error, or nothing at all gives way to the loading state, so it
// never stands for the file being read.
function showsFileContent(state: ViewerState) {
  return (
    state.status === "file" ||
    state.status === "diff" ||
    state.status === "visual" ||
    state.status === "markdown" ||
    state.status === "image" ||
    state.status === "document"
  );
}

// Zoom serves the preview of an image or of a document, but not of a workbook,
// whose cells scroll both ways at their own size, or of audio or video.
function isZoomable(state: ViewerState) {
  return (
    state.status === "image" ||
    (state.status === "document" &&
      state.document.kind !== "xlsx" &&
      state.document.kind !== "audio" &&
      state.document.kind !== "video")
  );
}

function hideOpenPopover(popover: HTMLElement | undefined) {
  if (!popover?.matches(":popover-open")) {
    return;
  }
  try {
    popover.hidePopover();
  } catch {
    // A parent transition may already have detached the viewer.
  }
}

// A reading position for the leaf of each kind, or none when it was read by
// another kind of leaf.
function codePositionIn(position: ReadingPosition | null | undefined) {
  return position && "anchor" in position ? position : null;
}

function scrollIn(position: ReadingPosition | null | undefined) {
  return position && "top" in position ? position : null;
}

function pageAnchorIn(position: ReadingPosition | null | undefined) {
  return position && "page" in position ? position : null;
}

function workbookIn(position: ReadingPosition | null | undefined) {
  return position && "sheet" in position ? position : null;
}

function readPreference(key: string) {
  try {
    return window.localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

function writePreference(key: string, on: boolean) {
  try {
    window.localStorage.setItem(key, `${on}`);
  } catch {
    // The choice then lasts only for this page.
  }
}

// Where a side of a change is fetched from: its blob, read through the
// repository the change belongs to, or the file on disk.
function visualVersionUrl(versions: GitDiffVersions, version: GitFileVersion) {
  const path = versions.path ?? "";
  return version.source === "blob"
    ? gitBlobUrl(versions.repository?.rootPath ?? "", path, version.oid)
    : imageUrl(path);
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-review-file-viewer": CaffoldReviewFileViewer;
  }

  interface HTMLElementEventMap {
    "caffold:file-viewer-notice-action": CustomEvent<FileViewerNoticeActionDetail>;
    "caffold:file-viewer-change-intent": CustomEvent<FileViewerChangeIntentDetail>;
    "caffold:file-viewer-open-adjacent": CustomEvent<FileViewerOpenAdjacentDetail>;
  }

  interface WindowEventMap {
    "caffold:file-viewer-wrap-change": CustomEvent<{ wrap: boolean }>;
    "caffold:file-viewer-minimap-change": CustomEvent<{ minimap: boolean }>;
  }
}
