import {
  type CSSResultGroup,
  html,
  LitElement,
  nothing,
  type PropertyValues,
} from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  type ActionHintScope,
  emptyActionHintScope,
  hasActionHintLayoutBox,
  linkActionHintLabel,
  linkActionHintTarget,
} from "#app/action-hint-scope.js";
import type { ActionHintPull } from "#app/action-hints.js";
import { directionalValue, message as translate } from "#app/localization.js";
import type { DocumentPreviewFile } from "../../dom.js";
import { copy } from "./document.locale.js";
import "../../loading-text.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { ViewerZoom, ZoomSize } from "../../viewer-zoom.js";

import styles from "./document.css.js";

const PPTX_RENDERER_VERSION = "1.3.0";
const PPTX_RENDERER_IMPORT =
  `https://cdn.jsdelivr.net/npm/@aiden0z/pptx-renderer@${PPTX_RENDERER_VERSION}` +
  "/dist/aiden0z-pptx-renderer.browser.es.js";

const MEDIA_NOTICE = copy.mediaNotPlayedInPreview;
const DEFAULT_SLIDE_TOOLTIP = /^Go to slide (\d+)$/;
const AUTHORED_TOOLTIP_PREFIX = "caffold:authored-tooltip:";

// The parts of the PowerPoint renderer the viewer uses.
interface PptxViewer {
  load(presentation: unknown): void;
  renderList(options: { windowed: boolean }): Promise<void>;
  destroy(): void;
}

interface PptxRenderer {
  RECOMMENDED_ZIP_LIMITS: unknown;
  parseZipLazyMedia(bytes: ArrayBuffer, limits: unknown): Promise<PptxFiles>;
  buildPresentation(
    files: unknown,
    options: { lazySlides: boolean },
  ): { width: number; height: number };
  PptxViewer: new (
    container: HTMLElement,
    options: {
      fitMode: string;
      scrollContainer: HTMLElement;
      pdfjs: boolean;
    },
  ) => PptxViewer;
}

interface PptxFiles {
  slides: Map<string, string>;
  slideLayouts: Map<string, string>;
  slideMasters: Map<string, string>;
  diagramDrawings: Map<string, string>;
}

type DocumentRenderState = "empty" | "loading" | "error" | "pptx";

let libraryPromise: Promise<PptxRenderer> | undefined;

@customElement("caffold-pptx-document")
class CaffoldPptxDocument extends CaffoldElement {
  @property({ attribute: false })
  accessor file: DocumentPreviewFile | null = null;
  @property({ attribute: false })
  accessor scrollContainer: HTMLElement | null = null;
  // The size the slides are drawn at, in the room the viewer gives them.
  @property({ attribute: false })
  accessor zoom: ViewerZoom = { fit: "width" };
  @property({ attribute: false })
  accessor room: ZoomSize | null = null;
  @state()
  private accessor renderState: DocumentRenderState = "empty";
  @state()
  private accessor container: HTMLElement | null = null;

  static override styles = styles;

  // Office documents keep their own CSS defaults. Register this root through
  // CaffoldElement, but do not apply the app's control and box-sizing resets.
  protected static override finalizeStyles(styles?: CSSResultGroup) {
    return LitElement.finalizeStyles(styles ?? []);
  }

  private generation = 0;
  private slideObserver: MutationObserver | null = null;
  private viewer: PptxViewer | null = null;
  // Every slide of a deck has its size.
  private slideSize: ZoomSize | null = null;

  override connectedCallback() {
    super.connectedCallback();
    if (this.hasUpdated) {
      this.requestUpdate("file", null);
    }
  }

  protected override updateLocalizedContent() {
    if (!this.container) return;
    for (const notice of this.container.querySelectorAll(
      ".pptx-viewer-media-notice",
    )) {
      notice.textContent = translate(MEDIA_NOTICE);
    }

    for (const link of this.container.querySelectorAll<HTMLElement>(
      "[data-caffold-slide-target]",
    )) {
      link.title = translate(copy.goToSlide, {
        slide: link.dataset.caffoldSlideTarget,
      });
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.release();
  }

  // The deck is drawn into its mount while it still says it is loading.
  override render() {
    const message =
      this.renderState === "loading"
        ? html`<caffold-loading-text>${translate(copy.loadingDocument)}</caffold-loading-text>`
        : this.renderState === "error"
          ? translate(copy.documentCouldNotBeDisplayed)
          : "";
    const content = this.container
      ? this.container
      : message
        ? html`<p class="pptx-viewer-message">${message}</p>`
        : nothing;
    return content;
  }

  // A file handed over again before it is drawn replaces the one before it.
  override willUpdate(changed: PropertyValues) {
    if (changed.has("file")) {
      this.release();
      if (this.file && this.isConnected) {
        this.renderState = "loading";
        void this.open(this.generation, this.file.file);
      }
    }
  }

  override updated(changed: PropertyValues) {
    if (changed.has("zoom") || changed.has("room")) {
      this.zoomSlides();
    }

    if (changed.has("renderState")) {
      this.dataset.renderState = this.renderState;
      this.dispatchEvent(
        new CustomEvent<DocumentRenderState>("caffold:pptx-document-state", {
          detail: this.renderState,
        }),
      );
    }
  }

  // The scale the slides are drawn at, once the deck is drawn.
  slideScale() {
    const width = this.container?.getBoundingClientRect().width ?? 0;
    return this.slideSize && width > 0 ? width / this.slideSize.width : null;
  }

  // The deck's slides in order. The renderer lays out each slide's place at
  // its size before it draws the slide.
  pages() {
    return [
      ...(this.container?.querySelectorAll<HTMLElement>(
        ":scope > [data-slide-index]",
      ) ?? []),
    ];
  }

  // The links of the slides drawn now: anchors out of the deck, and the links
  // the renderer draws without an href, to another slide or on a whole shape.
  // They do what the owner's `link` action names.
  actionHintScope(pull: ActionHintPull = {}): ActionHintScope {
    const root = this.renderRoot;
    const actionId = pull.actions?.link;
    if (!actionId || !root || this.renderState !== "pptx") {
      return emptyActionHintScope();
    }

    const targets = [];
    for (const slide of root.querySelectorAll<HTMLElement>(
      "[data-slide-index]",
    )) {
      const links = slide.querySelectorAll<HTMLElement>(
        'a[href], [role="link"]',
      );
      for (const [ordinal, control] of [...links].entries()) {
        const label =
          control.localName === "a"
            ? linkActionHintLabel(control)
            : scriptedLinkLabel(control);
        if (!label || !hasActionHintLayoutBox(control)) {
          continue;
        }
        targets.push(
          linkActionHintTarget({
            invalidationOwner: this,
            id: `${pull.scopeId}:slide:${slide.dataset.slideIndex}:link:${ordinal}`,
            actionId,
            label,
            control,
            clipRoots: [this, ...(pull.clipRoots ?? [])],
          }),
        );
      }
    }

    return {
      blocked: false,
      targets,
      mutationRoots: [this, root],
      scrollRoots: this.scrollContainer ? [this.scrollContainer] : [],
    };
  }

  private async open(generation: number, file: Blob | Promise<Blob>) {
    try {
      const [library, bytes] = await Promise.all([
        loadLibrary(),
        readBytes(file),
      ]);
      if (!this.isCurrent(generation)) {
        return;
      }

      // Media and slide contents are unpacked when a slide is drawn.
      const files = await library.parseZipLazyMedia(
        bytes,
        library.RECOMMENDED_ZIP_LIMITS,
      );
      if (!this.isCurrent(generation)) {
        return;
      }

      markAuthoredTooltips(files);
      const presentation = library.buildPresentation(files, {
        lazySlides: true,
      });
      const container = this.mountDocument();
      await this.updateComplete;
      if (!this.isCurrent(generation)) {
        return;
      }

      this.slideSize = {
        width: presentation.width,
        height: presentation.height,
      };
      this.zoomSlides();

      const viewer = new library.PptxViewer(container, {
        fitMode: "contain",
        // The viewer is the scrollport, so slides near it are the ones drawn.
        scrollContainer: this.scrollContainer ?? this,
        pdfjs: false,
      });
      this.viewer = viewer;
      viewer.load(presentation);
      await viewer.renderList({ windowed: true });
      if (!this.isCurrent(generation)) {
        return;
      }
      this.renderState = "pptx";
    } catch (error) {
      // A fetch let go of is followed by another file or by nothing at all.
      if (
        this.isCurrent(generation) &&
        (error as Error | null)?.name !== "AbortError"
      ) {
        this.release();
        this.renderState = "error";
      }
    }
  }

  // The deck's slides live in a shadow root of their own. Media and links on
  // whole shapes are prepared as the renderer adds them, which can be after a
  // slide is drawn, and before the page paints.
  private mountDocument() {
    const container = window.document.createElement("div");
    container.className = "pptx-viewer-slides";

    const authoredTooltips = new WeakSet<Element>();
    this.slideObserver = new MutationObserver(() => {
      releaseSlideChrome(container);
      withholdMedia(container);
      exposeShapeLinks(container);

      for (const link of container.querySelectorAll<HTMLElement>(
        `[title^="${AUTHORED_TOOLTIP_PREFIX}"]`,
      )) {
        if (authoredTooltips.has(link)) continue;
        authoredTooltips.add(link);
        link.title = link.title.slice(AUTHORED_TOOLTIP_PREFIX.length);
      }

      for (const link of container.querySelectorAll<HTMLElement>(
        '[role="link"][title^="Go to slide "]:not([data-caffold-slide-target])',
      )) {
        if (authoredTooltips.has(link)) continue;
        const slide = link.title.match(DEFAULT_SLIDE_TOOLTIP)?.[1];
        if (!slide) continue;
        link.dataset.caffoldSlideTarget = slide;
        link.title = translate(copy.goToSlide, { slide });
      }
    });

    this.slideObserver.observe(container, { childList: true, subtree: true });
    this.container = container;
    return container;
  }

  // `contain` scales a slide to its container's width, and refits it when
  // that width changes, so the container's width is the slides' zoom. A fit
  // never makes the container wider than the slide, so a wide panel does not
  // enlarge it; Fit page also keeps a slide within the room's height.
  private zoomSlides() {
    const container = this.container;
    const size = this.slideSize;
    if (!container || !size) {
      return;
    }
    const zoom = this.zoom;
    if ("percent" in zoom) {
      container.style.width = `${(size.width * zoom.percent) / 100}px`;
      container.style.maxWidth = "none";
      return;
    }
    const byHeight =
      zoom.fit === "page" && this.room
        ? Math.min(1, this.room.height / size.height)
        : 1;
    container.style.width = "";
    container.style.maxWidth = `${size.width * byHeight}px`;
  }

  private release() {
    this.generation += 1;
    this.renderState = "empty";
    this.slideObserver?.disconnect();
    this.slideObserver = null;
    this.viewer?.destroy();
    this.viewer = null;
    this.container = null;
    this.slideSize = null;
  }

  private isCurrent(generation: number) {
    return this.isConnected && this.generation === generation;
  }
}

// pptx-renderer 1.3.0 gives every list item an inline bottom margin and its
// immediate frame an inline shadow. Release just those two declarations as
// items are created, including unmounted placeholders and rebuilt lists.
function releaseSlideChrome(container: HTMLElement) {
  for (const slide of container.querySelectorAll<HTMLElement>(
    ":scope > [data-slide-index]",
  )) {
    slide.style.removeProperty("margin-bottom");
    const frame = slide.firstElementChild;
    if (frame instanceof HTMLElement) {
      frame.style.removeProperty("box-shadow");
    }
  }
}

// The renderer exposes only the resulting title, so two links to the same
// slide can look identical. Mark ambiguous authored tooltips in the in-memory
// XML and restore them on their individual DOM nodes before the first paint.
function markAuthoredTooltips(files: PptxFiles) {
  for (const parts of [
    files.slides,
    files.slideLayouts,
    files.slideMasters,
    files.diagramDrawings,
  ]) {
    for (const [name, xml] of parts) {
      if (!xml.includes("tooltip")) continue;
      if (
        !xml.includes("Go to slide ") &&
        !xml.includes(AUTHORED_TOOLTIP_PREFIX) &&
        !xml.includes("&#")
      )
        continue;

      const part = new DOMParser().parseFromString(xml, "application/xml");
      let marked = false;
      for (const link of part.querySelectorAll("[tooltip]")) {
        const title = link.getAttribute("tooltip");
        if (
          title &&
          (DEFAULT_SLIDE_TOOLTIP.test(title) ||
            title.startsWith(AUTHORED_TOOLTIP_PREFIX))
        ) {
          link.setAttribute("tooltip", AUTHORED_TOOLTIP_PREFIX + title);
          marked = true;
        }
      }
      if (marked) parts.set(name, new XMLSerializer().serializeToString(part));
    }
  }
}

function scriptedLinkLabel(control: Element) {
  const title = control.getAttribute("title")?.trim() ?? "";
  const text = control.textContent?.replace(/\s+/g, " ").trim() ?? "";
  const slide = control.getAttribute("data-caffold-slide-target");
  if (slide) {
    return text ? translate(copy.goTextSlideSlide, { text, slide }) : title;
  }
  if (/^(?:https?|mailto):/i.test(title)) {
    return translate(copy.openTitle, {
      title: directionalValue(text || title),
    });
  }
  return text ? translate(copy.goText, { text }) : title;
}

// The renderer makes a whole shape or picture a link with a pointer cursor, a
// title, and a click handler, but leaves it out of the keyboard's reach.
function exposeShapeLinks(container: HTMLElement) {
  for (const shape of container.querySelectorAll<HTMLElement>(
    "[title]:not(a, [role])",
  )) {
    if (shape.style.cursor !== "pointer") {
      continue;
    }
    shape.setAttribute("role", "link");
    shape.tabIndex = 0;
    shape.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        shape.click();
      }
    });
  }
}

// A video shows its poster and an audio clip the picture the deck gives it;
// neither plays.
function withholdMedia(container: HTMLElement) {
  for (const media of container.querySelectorAll("video, audio")) {
    const poster =
      media.localName === "video" ? media.getAttribute("poster") : "";
    if (poster) {
      const image = window.document.createElement("img");
      image.className = "pptx-viewer-media-poster";
      image.alt = "";
      image.src = poster;
      media.replaceWith(image);
    } else if (media.parentElement?.querySelector(":scope > img")) {
      media.remove();
    } else {
      const notice = window.document.createElement("p");
      notice.className = "pptx-viewer-media-notice";
      notice.textContent = translate(MEDIA_NOTICE);
      media.replaceWith(notice);
    }
  }
}

async function readBytes(file: Blob | Promise<Blob>) {
  return (await file).arrayBuffer();
}

function loadLibrary() {
  libraryPromise ??= import(PPTX_RENDERER_IMPORT);
  return libraryPromise;
}

declare global {
  interface HTMLElementEventMap {
    "caffold:pptx-document-state": CustomEvent<DocumentRenderState>;
  }

  interface HTMLElementTagNameMap {
    "caffold-pptx-document": CaffoldPptxDocument;
  }
}
