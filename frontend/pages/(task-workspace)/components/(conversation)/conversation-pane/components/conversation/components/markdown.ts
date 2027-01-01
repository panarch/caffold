import { html, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  buttonActionHintTarget,
  captureLinkActionHintBinding,
  emptyActionHintScope,
  hasActionHintLayoutBox,
  type LinkActionHintBinding,
  linkActionHintLabel,
  linkActionHintTarget,
  matchesLinkActionHintBinding,
  mergeActionHintScopes,
} from "#app/action-hint-scope.js";
import { ACTION_HINT_ACTION, type ActionHintPull } from "#app/action-hints.js";
import { type ConversationFileLink, readPreviewCatalog } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { directionalValue, message } from "#app/localization.js";
import {
  localizeMarkdownImages,
  MarkdownImageLoader,
  markdownImage,
} from "#app/markdown-images.js";
import { parseLinkRoute } from "#app/navigation-routes.js";
import { requestTaskImagePreview } from "#app/pages/(task-workspace)/components/(conversation)/image-preview-dialog.js";
import {
  openPreview,
  previewListMessage,
} from "#app/pages/(task-workspace)/components/preview-list.js";
import { scopedStyle } from "#app/scoped-style.js";
import {
  emptyScrollSurfaceScope,
  hasScrollLayoutBox,
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  type ScrollSurfaceScope,
} from "#app/scroll-scope.js";
import { setMarkdownDirection } from "#components/dom.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { CaffoldCodeBlock } from "./code-block.js";
import { copy } from "./markdown.locale.js";

import imageSpace from "#app/component-styles/markdown-image-reserved.css.js";
import styles from "./markdown.css.js";

const WORDS_IMPORT =
  "https://cdn.jsdelivr.net/npm/@pierre/words@0.3.0/dist/no-math.js";

type RenderState = "loading" | "plain" | "markdown";

interface LinkRecord {
  control: HTMLAnchorElement;
  ordinal: number;
  binding: LinkActionHintBinding;
}

interface ScrollSurfaceRecord {
  kind: "code" | "table";
  ordinal: number;
  label: string;
  scrollport: HTMLElement;
}

interface CodeBlockSource {
  code: Element;
  label: string;
  complete: boolean;
}

// The part of Words this element uses: a session handed the whole text at each
// change, which answers with the blocks finished since its last answer and the
// end that can still change.
interface Words {
  createHtmlSession(): WordsSession;
}

interface WordsSession {
  render(source: string, options: typeof SESSION_OPTIONS): WordsUpdate;
}

interface WordsUpdate {
  stable: string;
  addition: string;
  pending: string;
  reset: boolean;
  revision: number;
}

// The Markdown on screen: the session revision it shows and the blocks of its
// unfinished end, each with the HTML it was drawn from. Finished blocks never
// change, so only these are compared with the next answer.
interface DrawnMarkdown {
  body: HTMLElement;
  revision: number;
  tail: DrawnBlock[];
}

interface DrawnBlock {
  html: string;
  nodes: ChildNode[];
  // The code block of a fence still open, which takes the fence's further code.
  writing: CaffoldCodeBlock | null;
}

interface ProcessedBlock {
  html: string;
  open: boolean;
  nodes: ChildNode[];
  mounted: {
    block: CaffoldCodeBlock;
    text: string;
    label: string;
    complete: boolean;
  }[];
}

// What a run of nodes shows: text joined across the pieces appended to it, and
// elements as they are.
type Visible = { text: string; nodes: ChildNode[] } | { element: Element };

// The source stays the same while a picture loads, draws or gives way to
// its description. A growing paragraph can keep any of those three states.
const imageSources = new WeakMap<Element, string>();

// The code and name each code block of a processed block is about to draw,
// and whether its fence has closed.
type NextCode = Map<
  Element,
  { text: string; label: string; complete: boolean }
>;

// How long added text takes to fade in: the length of `markdown-arriving` in
// markdown.css, and of the slide that follows it to the bottom.
const ARRIVING_MS = 180;

let wordsPromise: Promise<Words> | null = null;
// Words once loaded, so Markdown draws in the update that changed it.
let words: Words | null = null;

// Messages drawn together share one catalog read. No addresses are cached
// for a later render or a conversation opened again.
let previewBatch: ReturnType<typeof startPreviewBatch> | undefined;

// What an agent wrote, drawn from its Markdown. The Task's file references
// become links into the Task's files, and with `code-block-controls` each
// fenced block gets its name and actions.
@customElement("caffold-markdown")
export class CaffoldMarkdown extends CaffoldElement {
  @property({ attribute: false })
  accessor taskRoot: string | null = null;
  @property({ attribute: false })
  accessor imagesActive = true;
  @property({ attribute: false })
  accessor markdown = "";
  @property({
    attribute: "task-id",
    converter: (value: string | null) => value ?? "",
  })
  accessor taskId = "";
  @property({ attribute: false, hasChanged: changedFileLinks })
  accessor fileLinks: ConversationFileLink[] = [];
  @property({ type: Boolean, attribute: "code-block-controls" })
  accessor codeBlockControls = false;
  @state()
  accessor renderState: RenderState = "loading";

  static override styles = [
    scopedStyle(imageSpace, ".markdown-image-reserved"),
    styles,
  ];

  private loadToken: symbol | null = null;
  // What the next update draws: the text's change, or every block, since each
  // block's links and code blocks follow the other three properties.
  private pendingDraw: "none" | "text" | "all" = "none";
  private session: WordsSession | null = null;
  private drawnMarkdown: DrawnMarkdown | null = null;
  private readonly fenceLabels = new WeakMap<Element, string>();
  // What is still fading in, oldest first. Its mark comes off when the fade
  // ends, so moving or showing the Markdown again does not fade it twice.
  private readonly arriving: { node: Element; until: number }[] = [];
  private arrivingTimer: number | undefined;
  private readonly imageLoader = new MarkdownImageLoader();
  private previewLinks: HTMLAnchorElement[] = [];
  private previewRead?: AbortController;
  private previewButtons: HTMLButtonElement[] = [];
  private actionHintLinks: LinkRecord[] = [];
  private scrollSurfaceRecords: ScrollSurfaceRecord[] = [];
  private scrollCodeBlocks: CaffoldCodeBlock[] = [];
  private readonly bodyElement = new DrawnRef<HTMLElement>(this);

  override connectedCallback() {
    super.connectedCallback();
    this.watchContent();
  }

  protected override updateLocalizedContent() {
    if (this.body) localizeMarkdownImages(this.body);
    for (const button of this.previewButtons) labelPreview(button);
    for (const link of this.previewLinks) {
      const status = link.querySelector<HTMLElement>(".web-preview-status");
      if (status) labelPreviewStatus(status);
    }
  }

  override disconnectedCallback() {
    this.imageLoader.releaseAll();
    this.previewRead?.abort();
    this.previewLinks = [];
    super.disconnectedCallback();
    this.settleArriving(true);
  }

  override willUpdate(changed: PropertyValues<this>) {
    const drawsAll =
      changed.has("taskRoot") ||
      changed.has("taskId") ||
      changed.has("fileLinks") ||
      changed.has("codeBlockControls");
    if (drawsAll || changed.has("markdown")) {
      this.pendingDraw =
        drawsAll || this.pendingDraw === "all" ? "all" : "text";
      if (words) {
        this.renderState = "markdown";
      } else if (this.renderState !== "loading" || !this.loadToken) {
        this.startLoading();
      }
    }
  }

  override render() {
    // `draw` places the Markdown in this body, out of the template's reach.
    if (this.renderState === "markdown") {
      return html`<article
        ${drawn(this.bodyElement)}
        class="markdown-body"
      ></article>`;
    }

    const status =
      this.renderState === "plain"
        ? html`<pre class="markdown-fallback" dir="auto">${this.markdown}</pre>`
        : html`<span
            class="markdown-loading"
            role="status"
          >${message(copy.renderingMarkdown)}</span>`;

    return html`<article
      ${drawn(this.bodyElement)}
      class="markdown-body"
    >${status}</article>`;
  }

  override updated(changed: PropertyValues<this>) {
    if (changed.has("renderState")) {
      this.dataset.renderState = this.renderState;
    }

    const drawing =
      this.renderState === "markdown" && this.pendingDraw !== "none";
    if (drawing) {
      const all = this.pendingDraw === "all";
      this.pendingDraw = "none";
      this.draw(all);
    }
    if (drawing || changed.has("imagesActive")) {
      this.watchContent();
    }
  }

  private watchContent() {
    const body = this.body;
    this.imageLoader.watch(body, this.imagesActive);
    const links =
      body?.isConnected && this.imagesActive
        ? [...body.querySelectorAll<HTMLAnchorElement>("a[data-preview]")]
        : [];
    if (
      links.length === this.previewLinks.length &&
      links.every((link, index) => link === this.previewLinks[index])
    )
      return;

    this.previewRead?.abort();
    this.previewLinks = links;
    if (body && links.length) void this.resolvePreviews(body, links);
  }

  // The click must open the final URL while it still has the user's gesture.
  // A forwarded link can belong to a different Task or Bot.
  private async resolvePreviews(body: HTMLElement, links: HTMLAnchorElement[]) {
    const read = new AbortController();
    this.previewRead = read;
    for (const link of links) {
      link.removeAttribute("href");
      link.removeEventListener("click", openPreview);
      link.querySelector(".web-preview-status")?.remove();
    }

    const urls = await previewUrls(read.signal);
    if (read.signal.aborted) return;
    this.previewRead = undefined;

    for (const link of links) {
      const target = link.dataset.preview ?? "";
      const [id] = target.split(/[/?#]/, 1);
      const base = urls?.get(id);
      const page = target.slice(id.length).replace(/^\//, "");
      const url = base && new URL(base + page);
      if (url && url.pathname.startsWith(`/${id}/`)) {
        link.href = url.href;
        link.addEventListener("click", openPreview);
      } else {
        const status = document.createElement("span");
        status.className = "web-preview-status";
        status.role = "status";
        status.dataset.reason = !urls
          ? "readError"
          : base === undefined
            ? "missing"
            : "unavailable";
        labelPreviewStatus(status);
        link.append(status);
      }
    }
    this.actionHintLinks = collectActionHintLinks(body);
    dispatchRendered(this);
  }

  actionHintScope({ scopeId = "", clipRoots = [] }: ActionHintPull = {}) {
    const body = this.body;
    if (this.renderState !== "markdown" || !body) {
      return emptyActionHintScope();
    }

    const blocks = Array.from(body.querySelectorAll("caffold-code-block"));
    const tableScrollRoots: Element[] = [];
    const linkTargets = this.actionHintLinks.flatMap(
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
        const tableScrollRoot = control.closest(".markdown-table-scroll");
        if (tableScrollRoot && body.contains(tableScrollRoot)) {
          tableScrollRoots.push(tableScrollRoot);
        }
        return [
          linkActionHintTarget({
            invalidationOwner: this,
            id: `${scopeId}:link:${ordinal}`,
            actionId: ACTION_HINT_ACTION.LINK_OPEN,
            label,
            control,
            clipRoots: [this, body, tableScrollRoot, ...clipRoots].filter(
              (root): root is Element => Boolean(root),
            ),
          }),
        ];
      },
    );

    const previewTargets = this.previewButtons.flatMap((control, index) => {
      if (
        control.hidden ||
        !body.contains(control) ||
        !hasActionHintLayoutBox(control)
      )
        return [];
      const table = control.closest(".markdown-table-scroll");
      if (table) tableScrollRoots.push(table);
      return [
        buttonActionHintTarget({
          invalidationOwner: this,
          id: `${scopeId}:image:${index + 1}`,
          actionId: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          label: control.getAttribute("aria-label") ?? "",
          control,
          clipRoots: [this, body, table, ...clipRoots].filter(
            (root): root is Element => Boolean(root),
          ),
        }),
      ];
    });

    return mergeActionHintScopes(
      {
        blocked: false,
        targets: [...linkTargets, ...previewTargets],
        mutationRoots: [this, this.renderRoot],
        scrollRoots: [...new Set(tableScrollRoots)],
      },
      ...blocks.map((block, index) =>
        block.actionHintScope({
          scopeId: `${scopeId}:code-block:${index + 1}`,
          clipRoots: [this, body, ...clipRoots],
        }),
      ),
    );
  }

  scrollSurfaceScope({ scopeId = "", clipRoots = [] }: ScrollSurfacePull = {}) {
    const body = this.body;
    if (this.renderState !== "markdown" || !body) {
      return emptyScrollSurfaceScope();
    }

    const nativeScopes = this.scrollSurfaceRecords.flatMap(
      (record): ScrollSurfaceScope[] =>
        body.contains(record.scrollport) &&
        hasScrollLayoutBox(this) &&
        hasScrollLayoutBox(record.scrollport)
          ? [
              {
                blocked: false,
                surfaces: [
                  {
                    id: `${scopeId}:${record.kind}:${record.ordinal}`,
                    label: record.label,
                    scrollport: record.scrollport,
                    axes: ["horizontal"],
                    clipRoots: [this, body, record.scrollport, ...clipRoots],
                  },
                ],
                mutationRoots: [this, this.renderRoot],
                resizeElements: [this, record.scrollport],
                scrollRoots: [record.scrollport],
              },
            ]
          : [],
    );

    const blockScopes = this.scrollCodeBlocks
      .filter((block) => body.contains(block))
      .map((block, index) =>
        block.scrollSurfaceScope({
          scopeId: `${scopeId}:code-block:${index + 1}`,
          label: message(copy.languageCodeBlockOrdinal, {
            language: block.label || message(copy.plainText),
            ordinal: index + 1,
          }),
          clipRoots: [this, body, ...clipRoots],
        }),
      );

    return mergeScrollSurfaceScopes(...nativeScopes, ...blockScopes);
  }

  // Waits for Words the first time. Until it arrives the Markdown is loading,
  // and if it cannot be loaded the text shows as it is written.
  private startLoading() {
    const loadToken = Symbol("task-markdown");
    this.loadToken = loadToken;
    this.actionHintLinks = [];
    this.scrollSurfaceRecords = [];
    this.scrollCodeBlocks = [];
    this.renderState = "loading";
    loadWords().then(
      () => {
        if (this.loadToken !== loadToken) {
          return;
        }
        this.loadToken = null;
        this.renderState = "markdown";
        this.pendingDraw = "all";
        this.performUpdate();
      },
      () => {
        wordsPromise = null;
        if (this.loadToken !== loadToken) {
          return;
        }
        this.loadToken = null;
        this.renderPlainText();
      },
    );
  }

  // Draws Words' answer for the current text. The blocks it has finished stay
  // as drawn; the end still being written is compared and drawn again.
  private draw(all: boolean) {
    const body = this.body;
    if (!body || !words) {
      return;
    }

    this.session ??= words.createHtmlSession();
    const update = this.session.render(
      this.markdown.replace(/^[\u200B-\u200F\uFEFF]/, ""),
      SESSION_OPTIONS,
    );
    const previous =
      !all && this.drawnMarkdown?.body === body ? this.drawnMarkdown : null;
    if (previous?.revision === update.revision) {
      return;
    }

    const tail =
      previous && !update.reset && update.revision === previous.revision + 1
        ? previous.tail
        : null;
    if (!tail) {
      body.replaceChildren();
    }

    const finished = wordsBlocks(tail ? update.addition : update.stable);
    // Only text arriving in a stream fades in, not Markdown drawn whole.
    const blocks = this.drawBlocks(
      body,
      tail ?? [],
      [...finished, ...wordsBlocks(update.pending)],
      tail !== null,
    );
    this.drawnMarkdown = {
      body,
      revision: update.revision,
      tail: blocks.slice(finished.length),
    };

    this.previewButtons = Array.from(
      body.querySelectorAll<HTMLButtonElement>("button.markdown-image-preview"),
    );
    this.actionHintLinks = collectActionHintLinks(body);
    this.scrollSurfaceRecords = collectNativeScrollSurfaceRecords(
      body,
      this.fenceLabels,
    );
    this.scrollCodeBlocks = [
      ...body.querySelectorAll<CaffoldCodeBlock>("caffold-code-block"),
    ];
    dispatchRendered(this);
  }

  // Matches the next blocks with the drawn end in order. A block whose HTML is
  // unchanged stays; the code block of a fence still open takes the fence's
  // further code; a block that only grew keeps its nodes and takes what it
  // added; any other block is drawn anew in its place. Blocks past the drawn
  // end are added after it.
  private drawBlocks(
    body: HTMLElement,
    tail: DrawnBlock[],
    next: ChildNode[],
    fade: boolean,
  ) {
    const blocks = next.map((raw, at): DrawnBlock => {
      const drawn = tail[at];
      if (!drawn) {
        return this.placeBlock(body, this.processBlock(raw), null, null, fade);
      }
      if (drawn.html === blockHtml(raw)) {
        return drawn;
      }
      const continued = this.continueCodeBlock(drawn, raw);
      if (continued) {
        return continued;
      }
      const processed = this.processBlock(raw);
      const following = tail.slice(at + 1).find(({ nodes }) => nodes.length);
      return (
        (fade && this.growBlock(body, drawn, processed)) ||
        this.placeBlock(
          body,
          processed,
          drawn.nodes[0] ?? following?.nodes[0] ?? null,
          drawn,
          false,
        )
      );
    });

    for (const block of tail.slice(next.length)) {
      for (const node of block.nodes) {
        node.remove();
      }
    }
    return blocks;
  }

  private continueCodeBlock(block: DrawnBlock, raw: ChildNode) {
    const code = raw instanceof HTMLPreElement ? raw.firstElementChild : null;
    if (!block.writing || !code || code.localName !== "code") {
      return null;
    }
    const label = fenceLabel(code);
    if (label !== block.writing.label) {
      return null;
    }
    const open = isOpenFence(raw);
    block.writing.setContent(code.textContent ?? "", {
      label,
      complete: !open,
      preserveLayout: (mutation) => this.mutateLayout(mutation),
    });
    return {
      html: blockHtml(raw),
      nodes: block.nodes,
      writing: open ? block.writing : null,
    };
  }

  // One block of Words HTML, given the Task's file links, sanitized, and with
  // each fenced block a code block when the controls are on, not yet drawn.
  private processBlock(raw: ChildNode): ProcessedBlock {
    const html = blockHtml(raw);
    const open = isOpenFence(raw);
    // Moving a block into the live document (even a detached fragment)
    // can start fetching its original image URLs before sanitization.
    const fragment = document.createElement("template").content;
    fragment.append(raw);

    const codeBlocks = collectCodeBlocks(fragment);
    applyLocalFileLinks(fragment, this.fileLinks);
    sanitizeChildren(fragment, this.taskRoot);
    addImagePreviews(fragment);
    setMarkdownDirection(fragment);
    decorateCodeElements(fragment);
    wrapTables(fragment);

    for (const { code, label } of codeBlocks) {
      if (code.parentElement) {
        this.fenceLabels.set(code.parentElement, label);
      }
    }
    const mounted = mountCodeBlocks(
      fragment,
      this.codeBlockControls ? codeBlocks : [],
    );
    return { html, open, nodes: [...fragment.childNodes], mounted };
  }

  // Draws a processed block before `before`, or after everything without it,
  // in place of the block it replaces.
  private placeBlock(
    body: HTMLElement,
    block: ProcessedBlock,
    before: ChildNode | null,
    replacing: DrawnBlock | null,
    fade: boolean,
  ): DrawnBlock {
    for (const node of block.nodes) {
      body.insertBefore(node, before);
    }
    for (const node of replacing?.nodes ?? []) {
      node.remove();
    }
    this.fillCodeBlocks(block.mounted);
    if (fade) {
      for (const node of block.nodes) {
        if (node instanceof Element && fadesIn(node)) {
          this.markArriving(node);
        }
      }
    }
    return {
      html: block.html,
      nodes: block.nodes,
      writing: block.open ? (block.mounted[0]?.block ?? null) : null,
    };
  }

  // Keeps a drawn block whose next version only grew, and moves what it added
  // into it, fading in the added text and elements. Null when the next
  // version changed something already drawn.
  private growBlock(
    body: HTMLElement,
    drawn: DrawnBlock,
    next: ProcessedBlock,
  ): DrawnBlock | null {
    const code = new Map(
      next.mounted.map(({ block, ...blockCode }) => [block, blockCode]),
    );
    const before = visible(drawn.nodes);
    const after = visible(next.nodes);
    if (!before.length || growthAt(before, after, code) === null) {
      return null;
    }
    const added = this.grow(body, before, after, code, true, null);
    this.fillCodeBlocks(next.mounted.filter(({ block }) => block.isConnected));
    return {
      html: next.html,
      nodes: [...drawn.nodes, ...added],
      writing: null,
    };
  }

  // Moves what `after` adds to `before` into `parent`, returning the nodes it
  // added directly under `parent`. `before` must grow into `after`.
  private grow(
    parent: Node,
    before: Visible[],
    after: Visible[],
    code: NextCode,
    fade: boolean,
    start: ChildNode | null,
  ): ChildNode[] {
    const last = before.at(-1);
    const anchor = last ? lastNode(last).nextSibling : start;
    const at = growthAt(before, after, code);
    if (at !== null && at !== -1) {
      this.growItem(parent, before[at], after[at], code, fade);
    }

    return after.slice(before.length).map((item) => {
      if ("text" in item && isLineBreak(item.text)) {
        return parent.insertBefore(document.createTextNode(item.text), anchor);
      }
      if ("text" in item) {
        return this.addPiece(parent, item.text, anchor, fade);
      }
      parent.insertBefore(item.element, anchor);
      if (fade && fadesIn(item.element)) {
        this.markArriving(item.element);
      }
      return item.element;
    });
  }

  // Grows one drawn item into its next version where it is.
  private growItem(
    parent: Node,
    drawn: Visible,
    next: Visible,
    code: NextCode,
    fade: boolean,
  ) {
    if ("text" in drawn) {
      if ("text" in next) {
        const rest = next.text.slice(drawn.text.length);
        this.addPiece(parent, rest, lastNode(drawn).nextSibling, fade);
      }
      return;
    }
    if ("text" in next) {
      return;
    }
    const element = drawn.element;
    if (element instanceof CaffoldCodeBlock) {
      const nextCode = code.get(next.element);
      if (nextCode) {
        this.fillCodeBlocks([{ block: element, ...nextCode }]);
      }
      return;
    }
    this.grow(
      element,
      visible(element.childNodes),
      visible(next.element.childNodes),
      code,
      fade && element.localName !== "pre",
      element.firstChild,
    );
  }

  // Text added to a drawn block, kept in its own piece so that the text drawn
  // before it, and a selection in it, stay where they are.
  private addPiece(
    parent: Node,
    text: string,
    before: ChildNode | null,
    fade: boolean,
  ) {
    const piece = document.createElement("span");
    piece.dataset.piece = "";
    piece.textContent = text;
    parent.insertBefore(piece, before);
    if (fade) {
      this.markArriving(piece);
    }
    return piece;
  }

  // A code block draws into a shadow root, which it can only make once it is
  // in this document.
  private fillCodeBlocks(
    blocks: {
      block: CaffoldCodeBlock;
      text: string;
      label: string;
      complete: boolean;
    }[],
  ) {
    for (const { block, text, label, complete } of blocks) {
      block.setContent(text, {
        label,
        complete,
        preserveLayout: (mutation) => this.mutateLayout(mutation),
      });
    }
  }

  private markArriving(node: Element) {
    node.setAttribute("data-arriving", "");
    this.arriving.push({ node, until: performance.now() + ARRIVING_MS });
    this.armArriving();
  }

  private armArriving() {
    if (this.arrivingTimer !== undefined || !this.arriving.length) {
      return;
    }
    this.arrivingTimer = window.setTimeout(
      () => {
        this.arrivingTimer = undefined;
        this.settleArriving(false);
      },
      Math.max(0, this.arriving[0].until - performance.now()),
    );
  }

  // Takes the mark off what has finished fading in, or off everything.
  private settleArriving(all: boolean) {
    const now = performance.now();
    while (this.arriving.length && (all || this.arriving[0].until <= now)) {
      this.arriving.shift()?.node.removeAttribute("data-arriving");
    }
    if (all) {
      window.clearTimeout(this.arrivingTimer);
      this.arrivingTimer = undefined;
    } else {
      this.armArriving();
    }
  }

  private renderPlainText() {
    this.actionHintLinks = [];
    this.scrollSurfaceRecords = [];
    this.scrollCodeBlocks = [];
    this.drawnMarkdown = null;
    this.renderState = "plain";
    this.performUpdate();
    dispatchRendered(this);
  }

  private mutateLayout(mutation: () => void) {
    mutation();
    dispatchRendered(this);
  }

  private get body() {
    return this.bodyElement.value;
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

function collectNativeScrollSurfaceRecords(
  root: Element,
  labels: WeakMap<Element, string>,
): ScrollSurfaceRecord[] {
  const ordinals = new Map<string, number>();
  return Array.from(
    root.querySelectorAll<HTMLElement>("pre, .markdown-table-scroll"),
  ).flatMap((scrollport) => {
    const kind = scrollport.localName === "pre" ? "code" : "table";
    const ordinal = (ordinals.get(kind) ?? 0) + 1;
    ordinals.set(kind, ordinal);
    return [
      {
        kind,
        ordinal,
        label:
          kind === "code"
            ? message(copy.value1CodeBlockOrdinal, {
                language: labels.get(scrollport) || message(copy.plainText),
                ordinal,
              })
            : message(copy.markdownTableOrdinal, { ordinal }),
        scrollport,
      },
    ];
  });
}

function loadWords() {
  wordsPromise ??= import(WORDS_IMPORT).then((module: Words) => {
    words = module;
    return module;
  });
  return wordsPromise;
}

// The top-level blocks of HTML Words wrote, leaving out the line breaks
// between them.
function wordsBlocks(wordsHtml: string) {
  const template = document.createElement("template");
  template.innerHTML = wordsHtml;
  return [...template.content.childNodes].filter(
    (node) => node.nodeType !== Node.TEXT_NODE || node.textContent?.trim(),
  );
}

function blockHtml(block: ChildNode) {
  return block instanceof Element ? block.outerHTML : (block.textContent ?? "");
}

function isOpenFence(block: ChildNode) {
  return (
    block instanceof HTMLPreElement &&
    block.hasAttribute("data-markdown-incomplete")
  );
}

// Code shows at once; prose fades in.
function fadesIn(element: Element) {
  return element.localName !== "pre" && !(element instanceof CaffoldCodeBlock);
}

// The line break Words writes after the last block in a container is not
// something it shows, so it does not count as content that changed.
function visible(nodes: Iterable<ChildNode>): Visible[] {
  const items: Visible[] = [];
  for (const node of nodes) {
    if (
      node instanceof HTMLSpanElement &&
      node.classList.contains("web-preview-status")
    )
      continue;
    const piece =
      node instanceof HTMLSpanElement && node.hasAttribute("data-piece");
    if (node.nodeType === Node.TEXT_NODE || piece) {
      const last = items.at(-1);
      if (last && "text" in last) {
        last.text += node.textContent ?? "";
        last.nodes.push(node);
      } else {
        items.push({ text: node.textContent ?? "", nodes: [node] });
      }
    } else if (node instanceof Element) {
      items.push({ element: node });
    }
  }

  const last = items.at(-1);
  if (last && "text" in last && isLineBreak(last.text)) {
    items.pop();
  }
  return items;
}

// The line break Words writes between blocks, which shows nothing.
function isLineBreak(text: string) {
  return !text.trim() && text.includes("\n");
}

function lastNode(item: Visible) {
  return "text" in item ? (item.nodes.at(-1) as ChildNode) : item.element;
}

// Where `after` grows from `before`: -1 when items only follow the drawn
// ones, the index of the one item that grows, or null when `after` changes
// what is drawn. Items may follow a growing item only when it is the last.
// Otherwise every item after it stays the same, as the cells after the one a
// table row is filling do.
function growthAt(
  before: Visible[],
  after: Visible[],
  code: NextCode,
): number | null {
  if (after.length < before.length) {
    return null;
  }
  const at = before.findIndex((item, index) => !same(item, after[index], code));
  if (at === -1) {
    return -1;
  }
  if (!grows(before[at], after[at], code)) {
    return null;
  }
  if (at === before.length - 1) {
    return at;
  }
  return after.length === before.length &&
    before
      .slice(at + 1)
      .every((item, index) => same(item, after[at + 1 + index], code))
    ? at
    : null;
}

function grows(before: Visible, after: Visible, code: NextCode): boolean {
  if ("text" in before || "text" in after) {
    return "text" in before && "text" in after
      ? after.text.startsWith(before.text)
      : false;
  }
  if (!sameShell(before.element, after.element)) {
    return false;
  }
  if (before.element instanceof CaffoldCodeBlock) {
    const next = code.get(after.element);
    return (
      next?.label === before.element.label &&
      next.text.startsWith(before.element.text)
    );
  }
  return (
    growthAt(
      visible(before.element.childNodes),
      visible(after.element.childNodes),
      code,
    ) !== null
  );
}

function same(before: Visible, after: Visible, code: NextCode): boolean {
  if ("text" in before || "text" in after) {
    return "text" in before && "text" in after
      ? before.text === after.text
      : false;
  }
  const source = imageSources.get(before.element);
  if (source !== undefined) return source === imageSources.get(after.element);
  if (!sameShell(before.element, after.element)) {
    return false;
  }
  if (before.element instanceof CaffoldCodeBlock) {
    const next = code.get(after.element);
    return (
      next?.label === before.element.label &&
      next.text === before.element.text &&
      next.complete === before.element.complete
    );
  }
  const drawn = visible(before.element.childNodes);
  const next = visible(after.element.childNodes);
  return (
    drawn.length === next.length &&
    drawn.every((item, index) => same(item, next[index], code))
  );
}

// The same element with the same attributes, apart from the mark of a fade.
// A code block's name, code, and completeness are compared by its caller.
function sameShell(before: Element, after: Element) {
  if (before.localName !== after.localName) {
    return false;
  }
  if (before instanceof CaffoldCodeBlock) {
    return true;
  }
  // A resolved address is not a change to the Markdown being streamed.
  if (before.hasAttribute("data-preview")) {
    return (
      before.getAttribute("data-preview") ===
        after.getAttribute("data-preview") &&
      before.getAttribute("title") === after.getAttribute("title")
    );
  }
  const names = (element: Element) =>
    element.getAttributeNames().filter((name) => name !== "data-arriving");
  const drawn = names(before);
  return (
    drawn.length === names(after).length &&
    drawn.every(
      (name) => before.getAttribute(name) === after.getAttribute(name),
    )
  );
}

function sanitizeChildren(
  parent: Element | DocumentFragment,
  taskRoot: string | null,
) {
  for (const element of [...parent.children]) {
    const tagName = element.localName;
    if (FORBIDDEN_ELEMENTS.has(tagName)) {
      element.remove();
      continue;
    }

    if (tagName === "img") {
      const picture = markdownImage(element, { taskRoot });
      imageSources.set(picture, element.outerHTML);
      element.replaceWith(picture);
      continue;
    }

    sanitizeChildren(element, taskRoot);
    if (!ALLOWED_ELEMENTS.has(tagName)) {
      element.replaceWith(...element.childNodes);
      continue;
    }

    if (tagName === "input" && !sanitizeInput(element)) {
      element.remove();
      continue;
    }

    sanitizeAttributes(element);
    if (tagName === "a") {
      sanitizeLink(element);
    }
  }
}

// After link sanitization an image has one action: follow its enclosing
// link, or open the same preview as a picture attached to a message.
function addImagePreviews(fragment: DocumentFragment) {
  for (const slot of fragment.querySelectorAll<HTMLElement>(
    ".markdown-preview-image",
  )) {
    const image = slot.querySelector("img");
    const src = slot.dataset.imageUrl;
    if (!image || !src) continue;
    const path = new URL(src, window.location.origin).searchParams.get("path");
    const name = image.alt.trim() || path?.split("/").at(-1) || "";
    if (slot.closest("a[href], a[data-preview]")) {
      if (!image.alt.trim()) image.alt = name;
      continue;
    }

    const button = document.createElement("button");
    button.type = "button";
    button.className = "markdown-image-preview";
    button.dataset.name = name;
    button.hidden = true;
    labelPreview(button);
    button.addEventListener("click", () => {
      // The dialog returns to the focused control. WebKit does not focus
      // a button on a pointer click.
      button.focus({ preventScroll: true });
      requestTaskImagePreview(button, { src, name });
    });
    image.replaceWith(button);
    button.append(image);
  }
}

function labelPreview(button: HTMLButtonElement) {
  button.setAttribute(
    "aria-label",
    message(copy.previewName, {
      name: directionalValue(button.dataset.name ?? ""),
    }),
  );
}

function sanitizeInput(element: Element) {
  if (
    !(element instanceof HTMLInputElement) ||
    element.getAttribute("type") !== "checkbox"
  ) {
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
            VALID_INTEGER.test(element.getAttribute("start") ?? "")
          ? new Set(["start"])
          : new Set<string>();

  for (const attribute of [...element.attributes]) {
    if (!allowed.has(attribute.name.toLowerCase())) {
      element.removeAttribute(attribute.name);
    }
  }
}

function sanitizeLink(element: Element) {
  const href = element.getAttribute("href")?.trim() ?? "";
  if (!isSafeUrl(href)) {
    element.removeAttribute("href");
    element.replaceWith(...element.childNodes);
    return;
  }

  if (href.startsWith("/previews/")) {
    element.setAttribute("data-preview", href.slice("/previews/".length));
    element.removeAttribute("href");
  }

  if (!parseLinkRoute(href)) {
    element.setAttribute("target", "_blank");
    element.setAttribute("rel", "noreferrer");
  }
}

function previewUrls(signal: AbortSignal) {
  if (!previewBatch || previewBatch.read.signal.aborted) {
    previewBatch = startPreviewBatch();
  }
  const batch = previewBatch;
  batch.readers++;
  signal.addEventListener(
    "abort",
    () => {
      if (--batch.readers === 0) batch.read.abort();
    },
    { once: true },
  );
  return batch.urls;
}

function startPreviewBatch() {
  queueMicrotask(() => {
    previewBatch = undefined;
  });

  const read = new AbortController();
  const urls = readPreviewCatalog(read.signal)
    .then(({ groups }) => {
      const result = new Map<string, string | null>();
      for (const { items } of groups) {
        for (const item of items) result.set(item.previewId, item.url);
      }
      return result;
    })
    .catch(() => null);

  return { read, urls, readers: 0 };
}

function labelPreviewStatus(status: HTMLElement) {
  const reason = status.dataset.reason;
  const label =
    reason === "readError" || reason === "unavailable"
      ? previewListMessage(reason)
      : message(copy.missingPreview);
  status.textContent = ` (${label})`;
}

function applyLocalFileLinks(
  parent: DocumentFragment,
  resolvedLinks: ConversationFileLink[],
) {
  const links = new Map(
    resolvedLinks.map(({ target, href }) => [target, href]),
  );
  for (const element of parent.querySelectorAll("a[href]")) {
    const target = element.getAttribute("href") ?? "";
    if (!isLocalFileCandidate(target)) continue;
    const href = links.get(target);
    if (href) element.setAttribute("href", href);
    else element.removeAttribute("href");
  }
}

function isLocalFileCandidate(value: string) {
  const target = value.trim();
  if (!target || target.startsWith("#") || isCaffoldApplicationPath(target)) {
    return false;
  }
  try {
    const url = new URL(target);
    if (["http:", "https:", "mailto:"].includes(url.protocol)) {
      return false;
    }
  } catch {
    // Relative filesystem paths are not standalone URLs.
  }
  return true;
}

function isCaffoldApplicationPath(value: string) {
  if (!value.startsWith("/")) {
    return false;
  }
  const path = value.split(/[?#]/, 1)[0];
  return (
    path === "/" ||
    path === "/tasks" ||
    path.startsWith("/tasks/") ||
    path === "/bots" ||
    path.startsWith("/bots/") ||
    path === "/notes" ||
    path.startsWith("/notes/") ||
    path.startsWith("/previews/") ||
    path === "/settings" ||
    path.startsWith("/settings/") ||
    path === "/api" ||
    path.startsWith("/api/") ||
    path === "/assets" ||
    path.startsWith("/assets/") ||
    path === "/service-worker.js"
  );
}

function isSafeUrl(value: string) {
  const trimmed = value.trim();
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return true;
  }

  try {
    const url = new URL(trimmed);
    return ["http:", "https:", "mailto:"].includes(url.protocol);
  } catch {
    return false;
  }
}

function wrapTables(parent: DocumentFragment) {
  for (const table of [...parent.querySelectorAll("table")]) {
    const wrapper = document.createElement("div");
    wrapper.className = "markdown-table-scroll";
    table.parentNode?.insertBefore(wrapper, table);
    wrapper.append(table);
  }
}

function decorateCodeElements(parent: DocumentFragment) {
  for (const pre of parent.querySelectorAll("pre")) {
    pre.classList.add("markdown-pre");
  }
  for (const code of parent.querySelectorAll("code")) {
    code.classList.add(
      code.parentElement?.localName === "pre"
        ? "markdown-block-code"
        : "markdown-inline-code",
    );
  }
}

function collectCodeBlocks(parent: DocumentFragment): CodeBlockSource[] {
  return [...parent.querySelectorAll("pre > code")].map((code) => ({
    code,
    label: fenceLabel(code),
    complete: !code.parentElement?.hasAttribute("data-markdown-incomplete"),
  }));
}

// Words carries the fence label in a language-* class that sanitization removes.
function fenceLabel(code: Element) {
  const fenceClass = [...code.classList].find((value) =>
    value.startsWith("language-"),
  );
  return fenceClass?.slice("language-".length) ?? "";
}

// Each fenced block gets a code block in its `<pre>`'s place, which draws the
// fence's code once it is in the document.
function mountCodeBlocks(
  parent: DocumentFragment,
  candidates: CodeBlockSource[],
) {
  return candidates.flatMap(({ code, label, complete }) => {
    const pre = code.parentElement;
    if (
      code.getRootNode() !== parent ||
      !(pre instanceof HTMLPreElement) ||
      !pre.parentNode
    ) {
      return [];
    }

    const block = new CaffoldCodeBlock();
    pre.replaceWith(block);
    return [{ block, text: code.textContent ?? "", label, complete }];
  });
}

function dispatchRendered(element: Element) {
  element.dispatchEvent(
    new Event("caffold:markdown-rendered", {
      bubbles: true,
      composed: true,
    }),
  );
}

function changedFileLinks(
  next: ConversationFileLink[],
  previous?: ConversationFileLink[],
) {
  return JSON.stringify(next ?? []) !== JSON.stringify(previous ?? []);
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

const VALID_INTEGER = /^-?[0-9]+$/;

// The raw HTML Words keeps for `sanitizeChildren`: the elements it allows, with
// the attributes `sanitizeAttributes` keeps, and elements it unwraps, whose
// text would otherwise go with them.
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
};

// Unfinished emphasis, code, and links at the end still being written draw as
// if closed, and stay so when the text ends before they close.
const SESSION_OPTIONS = {
  cjk: true,
  incomplete: true,
  allowedHtml: RAW_HTML_TO_SANITIZE,
};

declare global {
  interface HTMLElementTagNameMap {
    "caffold-markdown": CaffoldMarkdown;
  }
}
