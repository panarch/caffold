import { html, nothing, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  type ActionHintPull,
  withActionHintOcclusionRoots,
} from "#app/action-hints.js";
import type { LineChanges, SyntaxSpan } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message as translate } from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "../../drawn-refs.js";
import {
  type PageAnchor,
  readPageAnchor,
  scrollToPageAnchor,
} from "../../page-anchor.js";
import {
  type CodeNameMessage,
  type CodeNamePosition,
  CodeNames,
  type CodeNamesState,
} from "../code-names.js";
import { syntaxLine } from "../syntax-spans.js";
import { copy } from "./code-viewer.locale.js";
import "./code-viewer/components/minimap.js";
import type {
  CaffoldCodeMinimap,
  MinimapMoveDetail,
} from "./code-viewer/components/minimap.js";

import styles from "./code-viewer.css.js";

export interface CodeFile {
  content: string;
  syntaxSpans?: Array<SyntaxSpan[] | null | undefined> | null;
  // Where the file differs from the base Review compares it with, marked
  // beside the line numbers.
  lineChanges?: LineChanges | null;
}

// Where a code or diff viewer is read: the row at its top and how far into
// it, since a wrapped row changes height with the width, and how far the lines
// are scrolled sideways.
export interface CodePosition {
  anchor: PageAnchor;
  left: number;
}

// Where a newly shown file or diff opens, as its owner asks: where the viewer
// is now, at a line, or at the top.
export interface ViewerPositionOptions {
  preserveScroll?: boolean;
  line?: number | string | null;
}

// Where a code or diff viewer opens what it is handed.
export interface ViewerPosition {
  scroll: CodePosition | null;
  line?: number | string | null;
}

export interface CodeFitDetail {
  // Whether every line is in view at once, which leaves nothing to scroll to.
  fits: boolean;
}

// The share of the viewer's height the minimap may take.
const MINIMAP_MAX_SHARE = 0.6;

@customElement("caffold-code-viewer")
export class CaffoldCodeViewer extends CaffoldElement {
  @property({ attribute: false })
  accessor file: CodeFile | null = null;

  @property({ attribute: false })
  accessor position: ViewerPosition | null = null;

  // Long lines wrap at the viewer's width instead of scrolling sideways.
  @property({ type: Boolean, reflect: true })
  accessor wrap = false;

  // Whether a file longer than the viewer shows its minimap.
  @property({ type: Boolean })
  accessor minimap = false;

  // Whether names can be pressed to find their definition and references.
  @property({ attribute: false })
  accessor names: CodeNamesState | null = null;

  static override styles = styles;

  private readonly codeNames = new CodeNames(
    this,
    (row) => normalizeLine((row as HTMLElement).dataset.lineNumber),
    () => this.scrollport.value,
  );
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly table = new DrawnRef<HTMLDivElement>(this);
  private readonly map = new DrawnRef<CaffoldCodeMinimap>(this);

  private readonly resizes = new ResizeObserver(() => this.keepReadingPlace());
  // Told apart from `resizes`, since the lines also change height in a viewer
  // that keeps its size.
  private readonly layouts = new ResizeObserver(() => this.measureLines());
  private observedTable: Element | null = null;
  private fits: boolean | null = null;

  // Where the file was last read while it was shown, or the place it was
  // handed off the page. A viewer taken off the page reads 0, so it is kept as
  // the person scrolls.
  private readingScroll: CodePosition | null = null;

  override connectedCallback() {
    super.connectedCallback();
    this.resizes.observe(this);
    this.observeLines();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.resizes.disconnect();
    this.layouts.disconnect();
    this.observedTable = null;
  }

  override render() {
    if (!this.file) {
      return nothing;
    }

    const spans = this.file.syntaxSpans;
    const lines = codeLines(this.file);
    const marks = lineMarks(this.file.lineChanges, lines.length);
    const names = Boolean(this.names);

    return html`
      <section class="code-viewer">
        <div
          ${drawn(this.scrollport)}
          ${this.surfaces.surface({
            id: "scroll",
            axes: ["vertical", "horizontal"],
            clipRoots: () => [this, this.scrollport.value],
          })}
          class="code-lines"
          dir="ltr"
          @scroll=${{ handleEvent: () => this.followScroll(), passive: true }}
          role="region"
          aria-label=${translate(copy.fileContent)}
          style="--code-line-number-columns: ${lineNumberDigits(lines)}ch;"
        >
          <div class="code-gutter-backdrop" aria-hidden="true"></div>
          <div
            ${drawn(this.table)}
            class="code-table"
            style="--code-content-width: ${codeColumns(lines)}ch;"
            @pointerdown=${this.codeNames.pressStart}
            @click=${this.codeNames.press}
          >
            ${lines.map(
              (line, index) => html`
                <div
                  class="code-row"
                  data-line-number=${index + 1}
                  data-line-change=${marks.added.has(index + 1) ? "added" : nothing}
                  data-line-removed=${marks.removed.get(index + 1) || nothing}
                >
                  <span class="line-number">${index + 1}</span>
                  <code class="line-code">${
                    line.length === 0
                      ? "\u00a0"
                      : syntaxLine(line, spans?.[index], { names })
                  }</code>
                </div>
              `,
            )}
          </div>
          <slot name="end-room"><div class="scroll-end-clearance"></div></slot>
        </div>
        ${
          this.minimap
            ? html`<caffold-code-minimap
                ${drawn(this.map)}
                @caffold:code-minimap-move=${this.scrollToMapped}
                @wheel=${{ handleEvent: this.scrollByWheel, passive: true }}
              ></caffold-code-minimap>`
            : nothing
        }
        <slot name="end"><div class="scroll-end-clearance"></div></slot>
        ${names ? this.codeNames.menuTemplate() : nothing}
      </section>
    `;
  }

  override willUpdate(changed: PropertyValues) {
    if (changed.has("names")) {
      this.codeNames.state = this.names;
      if (!this.names) {
        this.codeNames.hide();
      }
    }
  }

  // The lines stay in place from one file to the next, so a file that keeps
  // no position starts from the top again. Wrapping or unwrapping the lines
  // keeps the row being read at the top.
  override updated(changed: PropertyValues) {
    if (changed.has("file") || changed.has("position")) {
      this.restorePosition(this.position);
    } else if (changed.has("wrap")) {
      this.keepReadingPlace();
    }

    this.observeLines();
    if (changed.has("file") || changed.has("minimap")) {
      this.measureLines();
    }
  }

  getScrollState() {
    return this.captureScroll();
  }

  // Shows `message` at the name at `position`, when the definition the
  // owner was asked for leads nowhere.
  showNameMessage(position: CodeNamePosition, message: CodeNameMessage) {
    return this.codeNames.showMessage(position, message);
  }

  keyboardNavigationContexts(pull: { scopeId?: string } = {}) {
    return this.codeNames.keyboardNavigationContexts(pull);
  }

  // The names in view, for `G`.
  actionHintScope(pull: ActionHintPull = {}) {
    const map = this.map.value;
    return withActionHintOcclusionRoots(
      this.codeNames.actionHintScope(pull),
      map && !map.hidden ? [map] : [],
    );
  }

  readingPosition() {
    return this.readingScroll;
  }

  scrollSurfaceScope({
    label = translate(copy.fileContent),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, label });
  }

  visibleLine() {
    const scroller = this.scroller;
    if (!scroller) {
      return null;
    }
    const scrollerTop = scroller.getBoundingClientRect().top;
    const row = this.rows().find(
      (candidate) => candidate.getBoundingClientRect().bottom > scrollerTop,
    );
    return normalizeLine(row?.dataset.lineNumber);
  }

  scrollToLine(line: number | string | null | undefined) {
    const targetLine = normalizeLine(line);
    const scroller = this.scroller;
    if (!targetLine || !scroller) {
      return false;
    }
    const rows = this.rows();
    const row = rows[targetLine - 1];
    if (!row) {
      return false;
    }
    scroller.scrollTop = row.offsetTop - rows[0].offsetTop + 1;
    return true;
  }

  private get scroller() {
    return this.scrollport.value;
  }

  // One row for each line, in order.
  private rows() {
    return [...(this.table.value?.children ?? [])] as HTMLElement[];
  }

  private observeLines() {
    const scroller = this.scroller;
    const table = this.table.value ?? null;
    if (table === this.observedTable) {
      return;
    }

    this.layouts.disconnect();
    this.observedTable = table;
    if (scroller && table) {
      this.layouts.observe(scroller);
      this.layouts.observe(table);
    }
  }

  // Whether the lines fit follows from the lines as the browser laid them out.
  // Off the page they have no layout.
  private measureLines() {
    const scroller = this.scroller;
    if (!this.file || !scroller?.getClientRects().length) {
      return;
    }

    const fits = this.linesHeight <= scroller.clientHeight;
    if (fits !== this.fits) {
      this.fits = fits;
      this.dispatchEvent(
        new CustomEvent<CodeFitDetail>("caffold:code-fit", {
          detail: { fits },
        }),
      );
    }

    this.drawMinimap(this.file, scroller, fits);
  }

  private drawMinimap(file: CodeFile, scroller: HTMLElement, fits: boolean) {
    const map = this.map.value;
    if (!map) {
      return;
    }

    map.hidden = fits;
    if (fits) {
      return;
    }

    const texts = codeLines(file);
    const { added } = lineMarks(file.lineChanges, texts.length);
    const lineHeight = Number.parseFloat(getComputedStyle(scroller).lineHeight);
    const lines = this.rows().map((row, index) => ({
      text: texts[index],
      rows: Math.round(row.offsetHeight / lineHeight),
      added: added.has(index + 1),
    }));

    const removedAfter = file.lineChanges?.removedAfter ?? [];
    map.draw(lines, removedAfter, scroller.clientHeight * MINIMAP_MAX_SHARE);
    this.followMinimap();
  }

  private followScroll() {
    this.recordReading();
    this.followMinimap();
  }

  private followMinimap() {
    const map = this.map.value;
    const scroller = this.scroller;
    if (!map || map.hidden || !scroller) {
      return;
    }

    const height = this.linesHeight;
    const progress = scroller.scrollTop / (height - scroller.clientHeight);

    map.follow({
      progress: Math.min(1, Math.max(0, progress)),
      share: scroller.clientHeight / height,
    });
  }

  private scrollToMapped(event: CustomEvent<MinimapMoveDetail>) {
    const scroller = this.scroller;
    if (scroller) {
      scroller.scrollTop =
        event.detail.progress * (this.linesHeight - scroller.clientHeight);
    }
  }

  // The map lies over what scrolls, not inside it.
  private readonly scrollByWheel = (event: WheelEvent) => {
    this.scroller?.scrollBy(event.deltaX, event.deltaY);
  };

  // The lines alone, without the room after the last one.
  private get linesHeight() {
    return this.table.value?.offsetHeight ?? 0;
  }

  private captureScroll(): CodePosition | null {
    const scroller = this.scroller;
    const anchor = scroller && readPageAnchor(scroller, this.rows());
    return scroller && anchor ? { anchor, left: scroller.scrollLeft } : null;
  }

  private restoreScroll(scroll: CodePosition) {
    const scroller = this.scroller;
    if (scroller) {
      scrollToPageAnchor(scroller, this.rows(), scroll.anchor);
      scroller.scrollLeft = scroll.left;
    }
  }

  // Off the page nothing scrolls, so the place waits there for the viewer to
  // come back. A place set to where the viewer already was moves nothing and
  // so sends no scroll, so the place is read here as well.
  private restorePosition(position: ViewerPosition | null) {
    const scroller = this.scroller;
    if (!scroller?.getClientRects().length) {
      this.readingScroll = position?.scroll ?? null;
      return;
    }
    if (position?.scroll) {
      this.restoreScroll(position.scroll);
    } else {
      scroller.scrollTop = 0;
      scroller.scrollLeft = 0;
      this.scrollToLine(position?.line);
    }
    this.recordReading();
  }

  // Wrapped rows change height when the width or the wrapping changes, so the
  // row read last is put back at the top, as it is when the viewer returns to
  // the page.
  private keepReadingPlace() {
    if (this.readingScroll && this.scroller?.getClientRects().length) {
      this.restoreScroll(this.readingScroll);
    }
  }

  private recordReading() {
    const scroller = this.scroller;
    if (scroller?.getClientRects().length) {
      this.readingScroll = this.captureScroll();
    }
  }
}

function codeLines(file: CodeFile) {
  return file.content.split(/\r?\n/);
}

// The rows a file's changes mark: each added line, and for each place lines
// were removed, the row below it, or the last row when it is the end.
function lineMarks(changes: LineChanges | null | undefined, rowCount: number) {
  const added = new Set<number>();
  for (const [first, last] of changes?.added ?? []) {
    for (let line = first; line <= Math.min(last, rowCount); line += 1) {
      added.add(line);
    }
  }

  const above = new Set<number>();
  const below = new Set<number>();
  for (const after of changes?.removedAfter ?? []) {
    if (after < rowCount) {
      above.add(after + 1);
    } else {
      below.add(rowCount);
    }
  }
  const removed = new Map<number, string>();
  for (const line of new Set([...above, ...below])) {
    removed.set(
      line,
      [above.has(line) && "above", below.has(line) && "below"]
        .filter(Boolean)
        .join(" "),
    );
  }
  return { added, removed };
}

function normalizeLine(line: number | string | null | undefined) {
  const value = Number(line);
  return Number.isInteger(value) && value > 0 ? value : null;
}

function codeColumns(lines: string[]) {
  const columns = lines.reduce(
    (max, line) => Math.max(max, monospaceColumns(line)),
    0,
  );

  return Math.max(columns, 1);
}

function lineNumberDigits(lines: string[]) {
  return Math.max(String(lines.length).length, 2);
}

function monospaceColumns(text: string) {
  let columns = 0;

  for (const char of text) {
    columns += char === "\t" ? 4 : 1;
  }

  return columns;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-code-viewer": CaffoldCodeViewer;
  }

  interface HTMLElementEventMap {
    "caffold:code-fit": CustomEvent<CodeFitDetail>;
  }
}
