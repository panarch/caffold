import { html, nothing, type PropertyValues } from "lit";
import { customElement, state } from "lit/decorators.js";
import { message } from "#app/localization.js";
import {
  type ActionHintScope,
  captureLinkActionHintBinding,
  emptyActionHintScope,
  hasActionHintLayoutBox,
  type LinkActionHintBinding,
  linkActionHintLabel,
  linkActionHintTarget,
  matchesLinkActionHintBinding,
} from "../action-hint-scope.js";
import type { ActionHintPull } from "../action-hints.js";
import { imageUrl } from "../api.js";
import { fetchInChunks } from "../chunked-fetch.js";
import { parseLinkRoute } from "../navigation-routes.js";
import {
  hasScrollLayoutBox,
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  type ScrollSurfaceScope,
  ScrollSurfaces,
} from "../scroll-scope.js";
import { copy } from "./markdown-preview.locale.js";
import "./loading-text.js";
import { CaffoldElement } from "../caffold-element.js";
import { setMarkdownDirection } from "./dom.js";
import { DrawnRef, drawn } from "./drawn-refs.js";

import styles from "./markdown-preview.css.js";

const WORDS_IMPORT =
  "https://cdn.jsdelivr.net/npm/@pierre/words@0.3.0/dist/no-math.js";

// An image starts fetching when it comes this close to view, as a
// conversation thumbnail does. `scrollMargin` is newer than TypeScript's DOM
// types.
const NEARBY_MARGIN = "2500px 0px";
const NEARBY_IMAGES: IntersectionObserverInit & { scrollMargin: string } = {
  rootMargin: NEARBY_MARGIN,
  scrollMargin: NEARBY_MARGIN,
};

// The natural size of each workspace image drawn lately, shared by every
// preview in the page. Drawing the same Markdown again holds each image's
// place at that size before its file arrives, so the restored reading position
// stays put.
const drawnImageSizes = new Map<string, { width: number; height: number }>();
const DRAWN_IMAGE_SIZE_LIMIT = 500;

type RenderState = "loading" | "plain" | "markdown";

// The Markdown file's folder and the Task root, both from the workspace root.
export interface MarkdownImages {
  folder?: string;
  root?: string;
}

export interface ScrollPosition {
  top: number;
  left: number;
}

interface LinkRecord {
  control: HTMLAnchorElement;
  ordinal: number;
  binding: LinkActionHintBinding;
}

interface ScrollSurfaceRecord {
  kind: "code" | "table";
  ordinal: number;
  scrollport: HTMLElement;
}

interface FetchedImage {
  fetching: AbortController;
  objectUrl: string;
}

// The part of Words the preview uses. With `frontmatter` it answers the YAML
// frontmatter's values, which the preview leaves out, and the HTML as bytes in
// Words' memory, read before Words renders again.
interface Words {
  renderToHtml(
    source: string,
    options: typeof RENDER_OPTIONS,
  ): [unknown, Uint8Array];
}

let wordsPromise: Promise<Words> | null = null;

@customElement("caffold-markdown-preview")
export class CaffoldMarkdownPreview extends CaffoldElement {
  @state()
  private accessor renderState: RenderState | null = null;
  @state()
  private accessor markdown: string | undefined;
  @state()
  private accessor renderedContent: DocumentFragment | null = null;

  static override styles = styles;

  private images: MarkdownImages | null = null;
  private pendingScroll: ScrollPosition | null = null;
  // Where the preview was last read while it was drawn. A preview taken off
  // the page reads 0, so it is kept as the person scrolls.
  private readingScroll: ScrollPosition | null = null;
  private renderToken: symbol | null = null;
  private actionHintLinks: LinkRecord[] = [];
  private scrollSurfaceRecords: ScrollSurfaceRecord[] = [];
  private fetchedImages = new Map<HTMLElement, FetchedImage>();
  private imageObserver: IntersectionObserver | null = null;
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly body = new DrawnRef<HTMLElement>(this);

  constructor() {
    super();
    this.addEventListener("scroll", () => this.recordReading(), {
      passive: true,
    });
  }

  protected override get defaultAccessibleName() {
    return message(copy.markdownPreview);
  }

  protected override updateLocalizedContent() {
    const body = this.body.value;
    if (!body) return;
    for (const placeholder of body.querySelectorAll<HTMLElement>(
      ".markdown-preview-image-placeholder",
    )) {
      labelImagePlaceholder(placeholder);
    }
    for (const loading of body.querySelectorAll(
      ".markdown-preview-image > caffold-loading-text",
    )) {
      loading.textContent = message(copy.loadingImage);
    }
  }

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute("role", "region");
    if (this.markdown !== undefined && this.renderState === "loading") {
      this.startRender();
    } else if (this.renderState === "markdown") {
      this.watchImages();
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.renderToken = null;
    this.releaseImages();
  }

  override render() {
    const content =
      this.renderState === "markdown"
        ? this.renderedContent
        : this.renderState === "plain"
          ? html`<pre class="markdown-preview-fallback" dir="auto">${this.markdown}</pre>`
          : this.renderState === "loading"
            ? html`<span
                class="markdown-preview-loading"
                role="status"
              >${message(copy.renderingMarkdown)}</span>`
            : nothing;
    return html`<slot></slot><article
      ${drawn(this.body)}
      ${this.surfaces.surface({
        id: "scroll",
        axes: ["vertical", "horizontal"],
        scrollport: () => this,
        clipRoots: () => [this],
      })}
      class="markdown-preview-body"
    >${content}</article>`;
  }

  override updated(changed: PropertyValues) {
    if (changed.has("renderState") && this.renderState) {
      this.dataset.renderState = this.renderState;
    }
  }

  // `images` names the Markdown file's folder and the Task root, both from
  // the workspace root, for the owner whose Markdown is a file there. Without
  // it every image stays its description.
  setMarkdown(
    markdown: string | null | undefined,
    options: {
      preserveScroll?: boolean;
      scroll?: ScrollPosition | null;
      images?: MarkdownImages | null;
    } = {},
  ) {
    const scroll = options.preserveScroll
      ? this.getScrollState()
      : (options.scroll ?? null);
    this.markdown = `${markdown ?? ""}`;
    this.images = options.images ?? null;
    this.pendingScroll = scroll;
    this.renderPending();
    this.startRender();
  }

  getScrollState() {
    return { top: this.scrollTop, left: this.scrollLeft };
  }

  readingPosition() {
    return this.readingScroll;
  }

  scrollSurfaceScope({
    label = message(copy.markdownPreview),
    ...pull
  }: ScrollSurfacePull = {}) {
    const body = this.body.value;
    return mergeScrollSurfaceScopes(
      this.surfaces.scope({ ...pull, label }),
      ...(this.renderState === "markdown" && body
        ? this.scrollSurfaceRecords
        : []
      ).flatMap((record): ScrollSurfaceScope[] => {
        const nested = record.scrollport;
        if (!body?.contains(nested) || !hasScrollLayoutBox(nested)) {
          return [];
        }
        const content =
          record.kind === "code"
            ? copy.codeBlockOrdinal
            : copy.markdownTableOrdinal;
        return [
          {
            blocked: false,
            surfaces: [
              {
                id: `${pull.scopeId}:${record.kind}:${record.ordinal}`,
                label: `${label} ${message(content, { ordinal: record.ordinal })}`,
                scrollport: nested,
                axes: ["horizontal"],
                clipRoots: [this, body, nested, ...(pull.clipRoots ?? [])],
              },
            ],
            mutationRoots: [this, this.renderRoot],
            resizeElements: [this, nested],
            scrollRoots: [this, nested],
          },
        ];
      }),
    );
  }

  // The links drawn from the Markdown, which do what the owner's `link`
  // action names.
  actionHintScope(pull: ActionHintPull = {}): ActionHintScope {
    const body = this.body.value;
    const actionId = pull.actions?.link;
    if (!actionId || !body || this.renderState !== "markdown") {
      return emptyActionHintScope();
    }
    const tableScrollRoots: Element[] = [];
    const targets = this.actionHintLinks.flatMap(
      ({ binding, control, ordinal }) => {
        const label = linkActionHintLabel(control);
        if (
          !label ||
          !matchesLinkActionHintBinding(control, binding) ||
          !body.contains(control) ||
          !hasActionHintLayoutBox(control)
        ) {
          return [];
        }
        const tableScrollRoot = control.closest(
          ".markdown-preview-table-scroll",
        );
        if (tableScrollRoot && body.contains(tableScrollRoot)) {
          tableScrollRoots.push(tableScrollRoot);
        }
        return [
          linkActionHintTarget({
            invalidationOwner: this,
            id: `${pull.scopeId}:link:${ordinal}`,
            actionId,
            label,
            control,
            clipRoots: [
              this,
              body,
              ...(tableScrollRoot ? [tableScrollRoot] : []),
              ...(pull.clipRoots ?? []),
            ],
          }),
        ];
      },
    );
    return {
      blocked: false,
      targets,
      mutationRoots: [this, this.renderRoot],
      scrollRoots: [this, ...new Set(tableScrollRoots)],
    };
  }

  // A released image loses its copy and goes back to loading, so the preview
  // fetches it again if it is shown again. An owner that hides the preview
  // releases them too.
  releaseImages() {
    this.imageObserver?.disconnect();
    for (const [slot, record] of this.fetchedImages ?? []) {
      record.fetching.abort();
      if (record.objectUrl) {
        URL.revokeObjectURL(record.objectUrl);
      }
      const image = slot.querySelector<HTMLImageElement>(":scope > img");
      image?.removeAttribute("src");
      if (image) {
        image.hidden = true;
      }
      const loading = slot.querySelector<HTMLElement>(
        ":scope > caffold-loading-text",
      );
      if (loading) {
        loading.hidden = false;
      }
    }
    this.fetchedImages?.clear();
  }

  private watchImages() {
    const slots =
      this.body.value?.querySelectorAll<HTMLElement>(
        ".markdown-preview-image",
      ) ?? [];
    if (!slots.length) {
      return;
    }
    this.imageObserver ??= new IntersectionObserver(
      (entries) => this.fetchNearbyImages(entries),
      NEARBY_IMAGES,
    );
    for (const slot of slots) {
      this.imageObserver.observe(slot);
    }
  }

  private fetchNearbyImages(entries: IntersectionObserverEntry[]) {
    for (const { target, isIntersecting } of entries) {
      const slot = target as HTMLElement;
      if (!isIntersecting || this.fetchedImages.has(slot)) {
        continue;
      }
      this.imageObserver?.unobserve(slot);
      const fetching = new AbortController();
      const record: FetchedImage = { fetching, objectUrl: "" };
      this.fetchedImages.set(slot, record);
      const current = () => this.fetchedImages.get(slot) === record;
      const image = slot.querySelector<HTMLImageElement>(":scope > img");
      const path = slot.dataset.imagePath ?? "";
      fetchInChunks(imageUrl(path), { signal: fetching.signal }).then(
        ({ file }) => {
          if (!current() || !image) {
            return;
          }
          record.objectUrl = URL.createObjectURL(file);
          image.addEventListener(
            "load",
            () => {
              if (current()) {
                rememberDrawnSize(path, image);
                image.hidden = false;
                const loading = slot.querySelector<HTMLElement>(
                  ":scope > caffold-loading-text",
                );
                if (loading) {
                  loading.hidden = true;
                }
                delete slot.dataset.reserved;
              }
            },
            { once: true },
          );
          image.addEventListener(
            "error",
            () => {
              if (current()) {
                this.dropImage(slot);
              }
            },
            { once: true },
          );
          image.src = record.objectUrl;
        },
        (error) => {
          if (current() && (error as Error | null)?.name !== "AbortError") {
            this.dropImage(slot);
          }
        },
      );
    }
  }

  // An image Caffold could not read or draw reads as its description, as an
  // image the preview does not fetch does.
  private dropImage(slot: HTMLElement) {
    const record = this.fetchedImages.get(slot);
    if (record?.objectUrl) {
      URL.revokeObjectURL(record.objectUrl);
    }
    this.fetchedImages.delete(slot);
    slot.replaceWith(imagePlaceholder(slot.querySelector(":scope > img")));
  }

  private renderPending() {
    this.releaseImages();
    this.actionHintLinks = [];
    this.scrollSurfaceRecords = [];
    this.renderedContent = null;
    this.renderState = "loading";
    this.performUpdate();
  }

  private renderPlainText(renderToken: symbol, scroll: ScrollPosition | null) {
    if (!this.acceptRender(renderToken)) {
      return;
    }
    this.actionHintLinks = [];
    this.scrollSurfaceRecords = [];
    this.renderState = "plain";
    this.performUpdate();
    this.pendingScroll = null;
    restoreScroll(this, scroll);
    this.recordReading();
  }

  private startRender() {
    const renderToken = Symbol("review-markdown-preview");
    this.renderToken = renderToken;
    void this.renderMarkdown(renderToken, this.pendingScroll);
  }

  private async renderMarkdown(
    renderToken: symbol,
    scroll: ScrollPosition | null,
  ) {
    try {
      const content = await markdownContent(this.markdown, this.images);
      if (!this.acceptRender(renderToken)) {
        return;
      }
      this.renderedContent = content;
      this.renderState = "markdown";
      this.performUpdate();
      const body = this.body.value;
      this.actionHintLinks = body ? collectActionHintLinks(body) : [];
      this.scrollSurfaceRecords = body ? collectScrollSurfaceRecords(body) : [];
      this.pendingScroll = null;
      restoreScroll(this, scroll);
      this.recordReading();
      this.watchImages();
    } catch {
      wordsPromise = null;
      this.renderPlainText(renderToken, scroll);
    }
  }

  // A drawn preview set to where it already was sends no scroll, so it is
  // read once it is drawn as well as when the person scrolls it.
  private recordReading() {
    if (
      (this.renderState === "markdown" || this.renderState === "plain") &&
      this.getClientRects().length
    ) {
      this.readingScroll = this.getScrollState();
    }
  }

  private acceptRender(renderToken: symbol) {
    return (
      this.renderToken === renderToken && Boolean(this.body.value?.isConnected)
    );
  }
}

function collectActionHintLinks(root: Element): LinkRecord[] {
  return Array.from(
    root.querySelectorAll<HTMLAnchorElement>("a[href]"),
  ).flatMap((control, index) => {
    const binding = captureLinkActionHintBinding(control);
    return binding.href &&
      !binding.href.startsWith("#") &&
      linkActionHintLabel(control)
      ? [{ control, ordinal: index + 1, binding }]
      : [];
  });
}

function collectScrollSurfaceRecords(root: Element): ScrollSurfaceRecord[] {
  const ordinals = new Map<string, number>();
  return Array.from(
    root.querySelectorAll<HTMLElement>("pre, .markdown-preview-table-scroll"),
  ).map((scrollport) => {
    const kind = scrollport.localName === "pre" ? "code" : "table";
    const ordinal = (ordinals.get(kind) ?? 0) + 1;
    ordinals.set(kind, ordinal);
    return { kind, ordinal, scrollport };
  });
}

async function markdownContent(
  markdown: string | undefined,
  images: MarkdownImages | null,
) {
  const words = await loadWords();
  const source = `${markdown ?? ""}`.replace(/^[\u200B-\u200F\uFEFF]/, "");
  const [, wordsHtml] = words.renderToHtml(source, RENDER_OPTIONS);
  const template = document.createElement("template");
  template.innerHTML = new TextDecoder().decode(wordsHtml);
  sanitizeChildren(template.content, images);
  setMarkdownDirection(template.content);
  wrapTables(template.content);
  return template.content;
}

function loadWords() {
  wordsPromise ??= import(WORDS_IMPORT);
  return wordsPromise;
}

function sanitizeChildren(
  parent: Element | DocumentFragment,
  images: MarkdownImages | null,
) {
  for (const element of [...parent.children]) {
    const tagName = element.localName;
    if (FORBIDDEN_ELEMENTS.has(tagName)) {
      element.remove();
      continue;
    }
    if (tagName === "img") {
      const path = images
        ? localImagePath(element.getAttribute("src"), images)
        : "";
      element.replaceWith(
        path ? imageSlot(element, path) : imagePlaceholder(element),
      );
      continue;
    }

    sanitizeChildren(element, images);
    if (!ALLOWED_ELEMENTS.has(tagName)) {
      element.replaceWith(...element.childNodes);
      continue;
    }
    if (tagName === "input" && !sanitizeInput(element as HTMLInputElement)) {
      element.remove();
      continue;
    }

    sanitizeAttributes(element);
    if (tagName === "a") {
      sanitizeLink(element as HTMLAnchorElement);
    }
  }
}

function imagePlaceholder(image: Element | null) {
  const placeholder = document.createElement("span");
  placeholder.className = "markdown-preview-image-placeholder";
  placeholder.dataset.imageAlt = (image?.getAttribute("alt") ?? "").trim();
  labelImagePlaceholder(placeholder);
  return placeholder;
}

function labelImagePlaceholder(placeholder: HTMLElement) {
  const alt = placeholder.dataset.imageAlt;
  placeholder.textContent = alt
    ? message(copy.imageAlt, { alt })
    : message(copy.image);
}

// The workspace path an image address names, read as a repository reads its
// Markdown: beside the file, or from the Task root when the address starts
// with "/". An address with a scheme or a host, or one that climbs above the
// workspace root, names no file Caffold serves.
function localImagePath(
  source: string | null,
  { folder = "", root = "" }: MarkdownImages,
) {
  const address = `${source ?? ""}`.trim().split(/[?#]/, 1)[0];
  if (
    !address ||
    address.startsWith("//") ||
    /^[a-z][a-z\d+.-]*:/i.test(address)
  ) {
    return "";
  }
  let path: string;
  try {
    path = decodeURIComponent(address);
  } catch {
    return "";
  }
  const parts: string[] = [];
  for (const part of `${path.startsWith("/") ? root : folder}/${path}`.split(
    "/",
  )) {
    if (part === "..") {
      if (!parts.length) {
        return "";
      }
      parts.pop();
    } else if (part && part !== ".") {
      parts.push(part);
    }
  }
  return parts.join("/");
}

// A fresh picture with only what describes and sizes it, kept hidden behind
// its loading phrase until its file is fetched. A size known before then
// holds the picture's place.
function imageSlot(source: Element, path: string) {
  const slot = document.createElement("span");
  slot.className = "markdown-preview-image";
  slot.dataset.imagePath = path;
  const image = document.createElement("img");
  for (const name of ["alt", "title"]) {
    const value = source.getAttribute(name);
    if (value !== null) {
      image.setAttribute(name, value);
    }
  }
  for (const name of ["width", "height"]) {
    const value = `${source.getAttribute(name) ?? ""}`.trim();
    if (/^\d+$/.test(value) && Number(value) > 0) {
      image.setAttribute(name, value);
    }
  }
  const drawn = drawnImageSizes.get(path);
  const width = Number(image.getAttribute("width")) || drawn?.width;
  const ratio = drawn
    ? `${drawn.width} / ${drawn.height}`
    : image.hasAttribute("height") &&
      `${width} / ${image.getAttribute("height")}`;
  if (width && ratio) {
    slot.dataset.reserved = "";
    slot.style.setProperty("--markdown-image-width", `${width}px`);
    slot.style.setProperty("--markdown-image-ratio", ratio);
  }
  image.hidden = true;
  const loading = document.createElement("caffold-loading-text");
  loading.textContent = message(copy.loadingImage);
  slot.append(image, loading);
  return slot;
}

function rememberDrawnSize(path: string, image: HTMLImageElement) {
  if (!image.naturalWidth || !image.naturalHeight) {
    return;
  }
  drawnImageSizes.delete(path);
  drawnImageSizes.set(path, {
    width: image.naturalWidth,
    height: image.naturalHeight,
  });
  if (drawnImageSizes.size > DRAWN_IMAGE_SIZE_LIMIT) {
    const oldest = drawnImageSizes.keys().next().value;
    if (oldest !== undefined) {
      drawnImageSizes.delete(oldest);
    }
  }
}

function sanitizeInput(element: HTMLInputElement) {
  if (element.getAttribute("type") !== "checkbox") {
    return false;
  }
  element.disabled = true;
  return true;
}

function sanitizeAttributes(element: Element) {
  const allowed =
    element.localName === "a"
      ? new Set(["href", "title"])
      : element.localName === "input"
        ? new Set(["checked", "disabled", "type"])
        : element.localName === "ol" &&
            /^-?[0-9]+$/.test(element.getAttribute("start") ?? "")
          ? new Set(["start"])
          : new Set<string>();

  for (const attribute of [...element.attributes]) {
    if (!allowed.has(attribute.name.toLowerCase())) {
      element.removeAttribute(attribute.name);
    }
  }
}

function sanitizeLink(element: HTMLAnchorElement) {
  const href = `${element.getAttribute("href") ?? ""}`.trim();
  if (parseLinkRoute(href)?.kind === "notes") {
    return;
  }
  if (!isExternalUrl(href)) {
    element.replaceWith(...element.childNodes);
    return;
  }
  element.target = "_blank";
  element.rel = "noreferrer";
}

function isExternalUrl(value: string) {
  try {
    return ["http:", "https:", "mailto:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function wrapTables(parent: DocumentFragment) {
  for (const table of [...parent.querySelectorAll("table")]) {
    const wrapper = document.createElement("div");
    wrapper.className = "markdown-preview-table-scroll";
    table.parentNode?.insertBefore(wrapper, table);
    wrapper.append(table);
  }
}

function restoreScroll(scroller: Element, scroll: ScrollPosition | null) {
  if (!scroll) {
    return;
  }
  scroller.scrollTop = scroll.top;
  scroller.scrollLeft = scroll.left;
}

const ALLOWED_ELEMENTS = new Set([
  "a",
  "blockquote",
  "br",
  "code",
  "del",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "input",
  "li",
  "ol",
  "p",
  "pre",
  "strong",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
]);

const FORBIDDEN_ELEMENTS = new Set([
  "base",
  "button",
  "embed",
  "form",
  "iframe",
  "link",
  "meta",
  "object",
  "script",
  "select",
  "style",
  "textarea",
]);

// The raw HTML Words keeps for `sanitizeChildren`: the elements it allows, with
// the attributes `sanitizeAttributes` keeps, images with what drawing or
// describing them reads, and elements it unwraps, whose text would otherwise go
// with them.
const RAW_HTML_TO_SANITIZE: Readonly<Record<string, readonly string[]>> = {
  ...Object.fromEntries(
    [
      ...ALLOWED_ELEMENTS,
      ..."abbr article b caption center col colgroup dd details div dl dt fieldset figcaption figure i ins kbd label legend mark picture s section small source span sub summary sup tfoot u".split(
        " ",
      ),
    ].map((tag) => [tag, []]),
  ),
  a: ["href", "title"],
  input: ["checked", "disabled", "type"],
  ol: ["start"],
  img: ["src", "alt", "title", "width", "height"],
};

// A document is finished, so unfinished syntax stays as written. Its leading
// YAML frontmatter is left out; Source shows it.
const RENDER_OPTIONS = {
  cjk: true,
  frontmatter: true,
  allowedHtml: RAW_HTML_TO_SANITIZE,
} as const;

declare global {
  interface HTMLElementTagNameMap {
    "caffold-markdown-preview": CaffoldMarkdownPreview;
  }
}
