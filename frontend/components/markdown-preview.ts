import { html, nothing, type PropertyValues } from "lit";
import { customElement, state } from "lit/decorators.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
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
import { CaffoldElement } from "../caffold-element.js";
import {
  localizeMarkdownImages,
  MarkdownImageLoader,
  type MarkdownImages,
  markdownImage,
} from "../markdown-images.js";
import { parseLinkRoute } from "../navigation-routes.js";
import {
  hasScrollLayoutBox,
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  type ScrollSurfaceScope,
  ScrollSurfaces,
} from "../scroll-scope.js";
import { setMarkdownDirection } from "./dom.js";
import { DrawnRef, drawn } from "./drawn-refs.js";
import { copy } from "./markdown-preview.locale.js";

import imageSpace from "#app/component-styles/markdown-image-reserved.css.js";
import styles from "./markdown-preview.css.js";

const WORDS_IMPORT =
  "https://cdn.jsdelivr.net/npm/@pierre/words@0.3.0/dist/no-math.js";

type RenderState = "loading" | "plain" | "markdown";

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

// The browser loads Words from the CDN. Only the browser tests install it.
interface Words {
  renderToHtml(
    source: string,
    options: {
      cjk: boolean;
      frontmatter: boolean;
      allowedHtml: typeof RAW_HTML_TO_SANITIZE;
    },
  ): Uint8Array | [unknown, Uint8Array];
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

  static override styles = [
    scopedStyle(imageSpace, ".markdown-image-reserved"),
    styles,
  ];

  private images: MarkdownImages | null = null;
  private frontmatter = true;
  private pendingScroll: ScrollPosition | null = null;
  // Where the preview was last read while it was drawn. A preview taken off
  // the page reads 0, so it is kept as the person scrolls.
  private readingScroll: ScrollPosition | null = null;
  private renderToken: symbol | null = null;
  private actionHintLinks: LinkRecord[] = [];
  private scrollSurfaceRecords: ScrollSurfaceRecord[] = [];

  private readonly imageLoader = new MarkdownImageLoader();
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
    localizeMarkdownImages(body);
  }

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute("role", "region");
    if (this.markdown !== undefined && this.renderState === "loading") {
      this.startRender();
    } else if (this.renderState === "markdown") {
      this.imageLoader.watch(this.body.value);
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
      @click=${this.followLink}
    >${content}</article>`;
  }

  // A dialog can outlive a route change within one Task or Bot. Let its
  // owner dismiss it while the browser and App Shell follow the link.
  private followLink(event: MouseEvent) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    // sanitizeLink gives every external link a new browsing context.
    if (
      event.target instanceof Element &&
      event.target.closest("a[href]:not([target])")
    ) {
      this.dispatchEvent(new Event("caffold:markdown-follow-link"));
    }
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
      // Documents leave leading YAML to Source. Keep it in fragments.
      frontmatter?: boolean;
    } = {},
  ) {
    const scroll = options.preserveScroll
      ? this.getScrollState()
      : (options.scroll ?? null);
    this.markdown = `${markdown ?? ""}`;
    this.images = options.images ?? null;
    this.frontmatter = options.frontmatter ?? true;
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

  releaseImages() {
    this.imageLoader.releaseAll();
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
      const content = await markdownContent(
        this.markdown,
        this.images,
        this.frontmatter,
      );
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
      this.imageLoader.watch(this.body.value);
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
  frontmatter: boolean,
) {
  const words = await loadWords();
  const source = `${markdown ?? ""}`.replace(/^[\u200B-\u200F\uFEFF]/, "");
  const result = words.renderToHtml(source, {
    cjk: true,
    frontmatter,
    allowedHtml: RAW_HTML_TO_SANITIZE,
  });
  // Only the document form returns metadata alongside the HTML bytes.
  const wordsHtml = Array.isArray(result) ? result[1] : result;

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
      element.replaceWith(markdownImage(element, images));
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
  if (parseLinkRoute(href)) {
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

declare global {
  interface HTMLElementTagNameMap {
    "caffold-markdown-preview": CaffoldMarkdownPreview;
  }
}
