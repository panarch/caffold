import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { message as translate } from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "../scroll-scope.js";
import type { DocumentPreviewFile } from "./dom.js";
import { copy } from "./pdf-viewer.locale.js";
import "./loading-text.js";
import { CaffoldElement } from "../caffold-element.js";
import {
  type PageAnchor,
  readPageAnchor,
  scrollToPageAnchor,
} from "./page-anchor.js";
import {
  canvasPixelRatio,
  readZoomPlace,
  returnToZoomPlace,
  ShownZoom,
  type ViewerZoom,
  type ZoomPlace,
} from "./viewer-zoom.js";

import styles from "./pdf-viewer.css.js";

const PDFJS_VERSION = "6.3.289";
const PDFJS_BASE = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}`;
const PDFJS_IMPORT = `${PDFJS_BASE}/build/pdf.min.mjs`;

const NEARBY_PAGE_MARGIN = "200% 0px";
// A PDF measures its pages in points, 72 to the inch; CSS pixels are 96 to
// the inch, so a page at 100% is the size it prints at.
const CSS_PIXELS_PER_POINT = 96 / 72;

// The parts of pdf.js the viewer uses.
interface PdfViewport {
  width: number;
  height: number;
}

interface PdfRenderTask {
  promise: Promise<void>;
  cancel(): void;
}

interface PdfPage {
  getViewport(options: { scale: number }): PdfViewport;
  render(options: {
    canvasContext: CanvasRenderingContext2D | null;
    viewport: PdfViewport;
  }): PdfRenderTask;
}

interface PdfDocument {
  numPages: number;
  getPage(number: number): Promise<PdfPage>;
}

interface PdfLoadingTask {
  promise: Promise<PdfDocument>;
  destroy(): Promise<void>;
}

interface PdfJs {
  getDocument(options: Record<string, unknown>): PdfLoadingTask;
  GlobalWorkerOptions: { workerSrc: string };
}

interface PageRecord {
  page: PdfPage;
  viewport: PdfViewport;
  element: HTMLElement;
  renderedWidth: number;
  task: PdfRenderTask | null;
}

type RenderState = "empty" | "loading" | "error" | "pdf";

let libraryPromise: Promise<PdfJs> | undefined;

@customElement("caffold-pdf-viewer")
class CaffoldPdfViewer extends CaffoldElement {
  @property({ attribute: false })
  accessor file: DocumentPreviewFile | null = null;
  // Where the next file handed over opens; a newer copy opens where this one
  // was read.
  @property({ attribute: false })
  accessor position: PageAnchor | null = null;
  // The size the pages are drawn at. CSS sizes each page's box from it; while
  // the person holds the zoom slider, a page keeps the picture it has,
  // stretched to its box, and is drawn again once they let go.
  @property({ attribute: false })
  accessor zoom: ViewerZoom = { fit: "width" };
  @property({ attribute: false })
  accessor zoomDragging = false;
  @state()
  private accessor renderState: RenderState = "empty";
  @state()
  private accessor pages: PageRecord[] | null = null;

  static override styles = styles;

  private generation = 0;
  // Where the document was last read while it was drawn. A viewer taken off
  // the page reads 0, so it is kept as the person scrolls.
  private readingAnchor: PageAnchor | null = null;
  // Where it was read before its zoom changed, to return to at the new size.
  private zoomPlace: ZoomPlace | null = null;
  private visiblePages: Set<PageRecord> | null = null;
  private pageObserver: IntersectionObserver | null = null;
  private widthObserver: ResizeObserver | null = null;
  private loadingTask: PdfLoadingTask | null = null;

  private readonly surfaces = new ScrollSurfaces(this);
  private readonly shown = new ShownZoom(this);

  constructor() {
    super();
    this.addEventListener(
      "scroll",
      () => {
        this.recordReading();
        this.reportShownZoom();
      },
      { passive: true },
    );
  }

  protected override get defaultAccessibleName() {
    return translate(copy.pDFPreview);
  }

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute("role", "region");
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.release();
  }

  override render() {
    const message =
      this.renderState === "loading"
        ? html`<caffold-loading-text>${translate(copy.loadingPDF)}</caffold-loading-text>`
        : this.renderState === "error"
          ? translate(copy.pDFCouldNotBeDisplayed)
          : "";
    const content =
      this.renderState === "pdf"
        ? this.pages?.map((record) => record.element)
        : message
          ? html`<p class="pdf-viewer-message">${message}</p>`
          : nothing;
    const zoom = this.zoom;

    return html`<div
      ${this.surfaces.surface({
        id: "scroll",
        axes: ["vertical", "horizontal"],
        scrollport: () => this,
        clipRoots: () => [this],
      })}
      class="pdf-viewer-body"
      data-zoom=${"fit" in zoom ? zoom.fit : "percent"}
      style=${"percent" in zoom ? `--pdf-zoom-scale: ${zoom.percent / 100}` : nothing}
    >${content}</div>`;
  }

  // A file handed over again before it is drawn replaces the one before it.
  override willUpdate(changed: PropertyValues) {
    if (
      changed.has("zoom") &&
      !changed.has("file") &&
      this.renderState === "pdf"
    ) {
      this.zoomPlace = readZoomPlace(this, this.pageElements());
    }

    if (changed.has("file") && this.file) {
      if (!this.file.newerCopy) {
        this.readingAnchor = this.position;
      }
      this.release();
      this.renderState = "loading";
      void this.open(this.generation, this.file.file);
    }
  }

  override updated(changed: PropertyValues) {
    if (changed.has("renderState")) {
      this.dataset.renderState = this.renderState;
    }

    const place = this.zoomPlace;
    if (place) {
      this.zoomPlace = null;
      returnToZoomPlace(this, this.pageElements(), place);
      this.reportShownZoom();
    }

    if (
      (changed.has("zoom") || changed.has("zoomDragging")) &&
      !this.zoomDragging
    ) {
      this.redrawVisiblePages(this.generation);
    }
  }

  scrollSurfaceScope({
    label = translate(copy.pDFPreview),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, label });
  }

  readingPosition() {
    return this.readingAnchor;
  }

  private async open(generation: number, file: Blob | Promise<Blob>) {
    try {
      const [pdfjs, data] = await Promise.all([loadLibrary(), readBytes(file)]);
      if (!this.isCurrent(generation)) {
        return;
      }

      // Each of these defaults to null, and a document that needs one fails
      // rather than degrading: predefined CJK encodings, unembedded standard
      // fonts, JPEG 2000 images, and CMYK colour respectively.
      const task = pdfjs.getDocument({
        data,
        cMapUrl: `${PDFJS_BASE}/cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${PDFJS_BASE}/standard_fonts/`,
        wasmUrl: `${PDFJS_BASE}/wasm/`,
        iccUrl: `${PDFJS_BASE}/iccs/`,
      });

      // Ownership is taken before the first await, so a release during the read
      // tears the task down instead of leaving it attached to a stale viewer.
      if (!this.isCurrent(generation)) {
        destroyLoadingTask(task);
        return;
      }
      this.loadingTask = task;
      await this.mountPages(generation, await task.promise);
    } catch (error) {
      // A fetch let go of is followed by another file or by nothing at all.
      if (
        this.isCurrent(generation) &&
        (error as Error | null)?.name !== "AbortError"
      ) {
        this.renderState = "error";
      }
    }
  }

  private async mountPages(generation: number, document: PdfDocument) {
    const pages = await Promise.all(
      Array.from({ length: document.numPages }, (_, index) =>
        document.getPage(index + 1),
      ),
    );
    if (!this.isCurrent(generation)) {
      return;
    }

    const records: PageRecord[] = pages.map((page, index) => {
      // The page box carries the document's own geometry the way an image
      // carries its intrinsic size; CSS still decides how it is placed and
      // constrained.
      const viewport = page.getViewport({ scale: 1 });
      const element = window.document.createElement("div");
      element.className = "pdf-viewer-page";
      element.dataset.pdfPage = `${index + 1}`;
      element.style.setProperty(
        "--pdf-page-width",
        `${viewport.width * CSS_PIXELS_PER_POINT}px`,
      );
      element.style.setProperty(
        "--pdf-page-aspect",
        `${viewport.width / viewport.height}`,
      );
      element.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
      return { page, viewport, element, renderedWidth: 0, task: null };
    });

    this.pages = records;
    this.renderState = "pdf";
    await this.updateComplete;
    if (!this.isCurrent(generation)) {
      return;
    }

    // Each page's box has its size before it is drawn, so the place it was
    // read can be found at once, and the pages near it are drawn first.
    if (this.readingAnchor) {
      scrollToPageAnchor(this, this.pageElements(), this.readingAnchor);
    }
    this.reportShownZoom();

    this.visiblePages = new Set();
    this.pageObserver = new IntersectionObserver(
      (entries) => this.observePages(generation, entries),
      { root: this, rootMargin: NEARBY_PAGE_MARGIN },
    );
    for (const record of records) {
      this.pageObserver.observe(record.element);
    }

    // A fit follows the room the viewer has.
    this.widthObserver = new ResizeObserver(() => {
      this.redrawVisiblePages(generation);
      this.reportShownZoom();
    });
    this.widthObserver.observe(this);
  }

  private observePages(
    generation: number,
    entries: Array<
      Pick<IntersectionObserverEntry, "target" | "isIntersecting">
    >,
  ) {
    if (!this.isCurrent(generation)) {
      return;
    }
    for (const entry of entries) {
      const record = this.pages?.find((page) => page.element === entry.target);
      if (!record) {
        continue;
      }
      if (entry.isIntersecting) {
        this.visiblePages?.add(record);
        void this.drawPage(generation, record);
      } else {
        this.visiblePages?.delete(record);
      }
    }
  }

  private redrawVisiblePages(generation: number) {
    if (!this.isCurrent(generation)) {
      return;
    }
    for (const record of this.visiblePages ?? []) {
      void this.drawPage(generation, record);
    }
  }

  private async drawPage(generation: number, record: PageRecord) {
    const width = record.element.clientWidth;
    if (this.zoomDragging || !width || record.renderedWidth === width) {
      return;
    }
    record.task?.cancel();
    record.renderedWidth = width;

    const ratio = canvasPixelRatio(
      width,
      (width * record.viewport.height) / record.viewport.width,
      window.devicePixelRatio,
    );
    const viewport = record.page.getViewport({
      scale: (width * ratio) / record.viewport.width,
    });
    const canvas = window.document.createElement("canvas");
    canvas.className = "pdf-viewer-canvas";
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);

    const task = record.page.render({
      canvasContext: canvas.getContext("2d"),
      viewport,
    });
    record.task = task;
    try {
      await task.promise;
    } catch {
      // A cancelled render leaves the page eligible for the next width.
      if (record.task === task) {
        record.renderedWidth = 0;
        record.task = null;
      }
      return;
    }

    if (!this.isCurrent(generation) || record.task !== task) {
      return;
    }
    record.task = null;
    record.element.replaceChildren(canvas);
  }

  private recordReading() {
    if (this.renderState === "pdf" && this.isConnected) {
      this.readingAnchor =
        readPageAnchor(this, this.pageElements()) ?? this.readingAnchor;
    }
  }

  private pageElements() {
    return (this.pages ?? []).map((record) => record.element);
  }

  // The scale of the page at the top, of the size it prints at.
  private reportShownZoom() {
    if (this.renderState !== "pdf" || !this.pages?.length) {
      return;
    }
    const anchor = readPageAnchor(this, this.pageElements());
    const record = this.pages[anchor?.page ?? 0];
    const width = record.element.getBoundingClientRect().width;
    if (width > 0) {
      this.shown.report(width / (record.viewport.width * CSS_PIXELS_PER_POINT));
    }
  }

  private release() {
    this.generation += 1;
    this.shown.forget();
    this.pageObserver?.disconnect();
    this.pageObserver = null;
    this.widthObserver?.disconnect();
    this.widthObserver = null;
    this.visiblePages = null;
    for (const record of this.pages ?? []) {
      record.task?.cancel();
      record.task = null;
    }
    this.pages = null;
    const loadingTask = this.loadingTask;
    this.loadingTask = null;
    destroyLoadingTask(loadingTask);
  }

  private isCurrent(generation: number) {
    return this.isConnected && this.generation === generation;
  }
}

// The loading task owns the worker and the document it produced; the document
// proxy itself exposes no teardown.
function destroyLoadingTask(task: PdfLoadingTask | null) {
  if (!task) {
    return;
  }
  task.destroy().catch(() => {
    // A document torn down mid-render rejects its outstanding work.
  });
}

// pdf.js is handed the bytes rather than the address, so the document arrives
// in cells like every other file a viewer shows.
async function readBytes(file: Blob | Promise<Blob>) {
  return new Uint8Array(await (await file).arrayBuffer());
}

function loadLibrary() {
  libraryPromise ??= import(PDFJS_IMPORT).then((module: PdfJs) => {
    // pdf.js wraps a cross-origin worker source in a blob module itself, so the
    // CDN path can be handed over unchanged.
    module.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE}/build/pdf.worker.min.mjs`;
    return module;
  });
  return libraryPromise;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-pdf-viewer": CaffoldPdfViewer;
  }
}
