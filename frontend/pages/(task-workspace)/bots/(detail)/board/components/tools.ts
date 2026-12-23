import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
  withActionHintOcclusionRoots,
} from "#app/action-hints.js";
import {
  type BoardBox,
  type BoardLabel,
  type BotBoard,
  type ClosedIssue,
  getClosedIssues,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import { message } from "#app/localization.js";
import { formatRelativeAgePresentation } from "#app/pages/(task-workspace)/task-format.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "#components/loading-text.js";
import "#components/segmented-control.js";
import type {
  CaffoldSegmentedControl,
  SegmentedControlIntentDetail,
} from "#components/segmented-control.js";
import {
  type Point,
  sliderPosition,
  sliderZoom,
  step,
  type ViewPreset,
} from "../geometry.js";
import { boxColor, labelColors, openIssueCount } from "../presentation.js";
import { copy } from "./tools.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import detailsPopover from "#app/component-styles/details-popover.css.js";
import labelStyle from "../component-styles/labels.css.js";
import styles from "./tools.css.js";

type Panel = "closed" | "layers" | "zoom";

@customElement("caffold-board-tools")
export class CaffoldBoardTools extends CaffoldElement {
  static override styles = [
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(buttonStyle, ".retry"),
    scopedStyle(compactIconButton, ".tool"),
    scopedStyle(compactIconButton, ".zoom-step"),
    scopedStyle(detailsPopover, ".panel"),
    scopedStyle(labelStyle, ".badge"),
    styles,
  ];

  @property({ attribute: false }) accessor workspaceId = "";
  @property({ attribute: false }) accessor boxCounts:
    | ReadonlyMap<string, number>
    | undefined = undefined;
  @property({ attribute: false }) accessor data: BotBoard | null = null;
  @property({ attribute: false }) accessor minimap: boolean | null = null;
  @property({ attribute: false }) accessor zoom = 1;
  @property({ attribute: false }) accessor selected: ViewPreset | "" = "";
  @property({ attribute: false }) accessor select!: (
    id: string,
    opener: HTMLElement,
  ) => void;
  @property({ attribute: false }) accessor adjust!: (
    value: number | ViewPreset,
  ) => void;
  @property({ attribute: false }) accessor locateList!: (id: string) => void;
  @property({ attribute: false }) accessor locateBox!: (id: string) => void;
  @state() private accessor layer: "labels" | "boxes" | "lists" = "labels";

  private readonly layers = new DrawnRef<CaffoldSegmentedControl>(this);
  private readonly boxRows = new DrawnRefs<HTMLElement>(this);
  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly buttons = new DrawnRefs<HTMLButtonElement>(this);
  private readonly panels = new DrawnRefs<HTMLElement>(this);
  private readonly pinned = new DrawnRefs<HTMLElement>(this);
  private readonly presets = new DrawnRef<CaffoldSegmentedControl>(this);
  private holdingSlider = false;
  private readonly sentinel = new DrawnRef<HTMLElement>(this);
  private readonly rows = new DrawnRefs<HTMLButtonElement>(this);

  private observer?: IntersectionObserver;
  private request?: AbortController;
  private clock?: number;
  private closed: ClosedIssue[] = [];
  private cursor: string | null = null;
  private failure: "more" | "refresh" | null = null;
  @state() private accessor panel: Panel | null = null;
  @state() private accessor draft: string | null = null;

  override disconnectedCallback() {
    this.close();
    super.disconnectedCallback();
  }

  close() {
    if (this.panel) this.panels.get(this.panel)?.hidePopover();
    this.reset();
  }

  private reset() {
    this.request?.abort();
    this.request = undefined;
    this.observer?.disconnect();
    this.observer = undefined;
    window.clearInterval(this.clock);
    this.panel = null;
    this.layer = "labels";
    this.holdingSlider = false;
    this.draft = null;
    this.closed = [];
    this.cursor = null;
    this.failure = null;
  }

  actionHintScope(pull: ActionHintPull) {
    const pinned = this.panel && this.pinned.get(this.panel);
    return mergeActionHintScopes(
      withActionHintOcclusionRoots(
        this.hints.scope(pull),
        pinned ? [pinned] : [],
      ),
      this.layers.value?.actionHintScope({
        ...pull,
        scopeId: `${pull.scopeId}:layers`,
        actionId: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
      }),
      this.presets.value?.actionHintScope({
        ...pull,
        scopeId: `${pull.scopeId}:zoom`,
        actionId: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
      }),
    );
  }

  keyboardNavigationContexts(scopeId: string) {
    return this.keyboard.contexts({
      scopeId,
      actionHints: (pull) => this.actionHintScope(pull),
      scroll: (pull) => this.surfaces.scope(pull),
    });
  }

  private toggle(event: ToggleEvent) {
    const panel = (event.currentTarget as HTMLElement).id as Panel;
    returnPopoverFocus(event);
    if (event.newState === "closed") {
      if (this.panel === panel) this.reset();
      return;
    }
    this.panel = panel;
    if (panel === "closed") {
      this.clock = window.setInterval(() => this.requestUpdate(), 60000);
      this.refresh();
    }
  }

  refresh() {
    if (this.panel === "closed") void this.read("refresh");
  }

  private async read(mode: "more" | "refresh") {
    this.request?.abort();
    this.observer?.disconnect();
    this.observer = undefined;
    const request = new AbortController();
    this.request = request;
    this.failure = null;
    this.requestUpdate();
    let cursor = mode === "more" ? this.cursor : null;
    const rows = mode === "more" ? [...this.closed] : [];
    const panel = this.panels.get("closed");
    try {
      do {
        const page = await getClosedIssues(
          this.workspaceId,
          cursor,
          request.signal,
        );
        if (this.request !== request) return;
        rows.push(...page.issues);
        cursor = page.nextCursor;
      } while (
        mode === "refresh" &&
        cursor &&
        rows.length < this.closed.length
      );

      const anchor = this.closed
        .map((i) => this.rows.get(i.issueId))
        .find((el) => el && el.offsetTop >= (panel?.scrollTop ?? 0));
      const before = anchor?.offsetTop ?? 0;
      this.closed = rows;
      this.cursor = cursor;
      this.request = undefined;
      this.requestUpdate();
      this.performUpdate();
      if (panel && mode === "refresh" && anchor?.isConnected)
        panel.scrollTop += anchor.offsetTop - before;
    } catch {
      if (this.request !== request) return;
      this.request = undefined;
      this.failure = mode;
      this.requestUpdate();
    }
  }

  protected override update(changes: PropertyValues<this>) {
    const focus = this.shadowRoot?.activeElement;
    super.update(changes);
    if (focus && !focus.isConnected && this.panel)
      this.buttons.get(this.panel)?.focus({ preventScroll: true });
  }

  protected override updated() {
    this.layers.value?.setSnapshot({
      label: message(copy.layers),
      selected: this.layer,
      choices: [
        { value: "labels", label: message(copy.labels), icon: "Tags" },
        { value: "boxes", label: message(copy.boxes), icon: "Group" },
        { value: "lists", label: message(copy.lists), icon: "List" },
      ],
    });
    this.presets.value?.setSnapshot({
      label: message(copy.zoom),
      selected: this.selected,
      choices: [
        { value: "origin", label: message(copy.origin), icon: "LocateFixed" },
        { value: "fit", label: message(copy.fit), icon: "Maximize" },
      ],
    });

    if (
      this.panel === "closed" &&
      this.cursor &&
      !this.request &&
      !this.failure &&
      this.sentinel.value &&
      !this.observer
    ) {
      this.observer = new IntersectionObserver(
        (entries, o) => {
          if (this.observer === o && entries.some((e) => e.isIntersecting))
            void this.read("more");
        },
        { root: this.panels.get("closed"), rootMargin: "0px 0px 80px" },
      );
      this.observer.observe(this.sentinel.value);
    }
  }

  private badge(label: BoardLabel) {
    return html`<span class="badge" style=${labelColors(label.color)}><bdi>${label.name}</bdi></span>`;
  }

  override render() {
    const count = this.data ? openIssueCount(this.data.issues.length) : "";
    const label = message(copy.minimap);
    return html`<button type="button" class="tool" ${drawn(this.buttons.of("minimap"))}
      ${this.hints.button({ id: "board:minimap", label, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE, when: this.minimap !== null })}
      title=${label} aria-label=${label} aria-pressed=${String(this.minimap === true)} ?disabled=${this.minimap === null}
      @click=${this.toggleMap} @keydown=${this.pan}>${inlineIcon("PictureInPicture2", "", "icon")}</button>
    <span class="count" title=${count}>${count}</span>
    ${this.tool("closed", "CircleCheck")}${this.tool("layers", "Layers")}${this.tool("zoom", "ZoomIn")}`;
  }

  get panelOpen() {
    return this.panel !== null;
  }

  focusLayers() {
    this.buttons.get("layers")?.focus({ preventScroll: true });
  }

  focusMinimap() {
    this.buttons.get("minimap")?.focus({ preventScroll: true });
  }

  private toggleMap() {
    this.dispatchEvent(new CustomEvent("caffold:minimap-toggle"));
  }

  private pan(event: KeyboardEvent) {
    if (
      !this.minimap ||
      this.panelOpen ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    let x = 0,
      y = 0;
    switch (event.key) {
      case "ArrowLeft":
        x = -80;
        break;
      case "ArrowRight":
        x = 80;
        break;
      case "ArrowUp":
        y = -80;
        break;
      case "ArrowDown":
        y = 80;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.dispatchEvent(
      new CustomEvent("caffold:minimap-pan", { detail: { x, y } }),
    );
  }

  private tool(id: Panel, icon: string) {
    const label = message(copy[id]);
    const disabled =
      id === "zoom" && !this.data?.issues.length && !this.data?.lists.length;
    return html`<button type="button" class="tool" ${drawn(this.buttons.of(id))}
     ${this.hints.button({ id: `board:${id}`, label, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE, when: !disabled })}
     popovertarget=${id} aria-label=${label} title=${label} ?disabled=${disabled}>${inlineIcon(icon, "", "icon")}</button>
    <div class="panel" id=${id} popover="auto" aria-label=${label} ${drawn(this.panels.of(id))}
      ${this.keyboard.popover({ id: `${this.workspaceId}:board:${id}`, label, sessionBound: true })}
      ${this.surfaces.surface({ id, label: () => label })}
      @beforetoggle=${this.toggle} @caffold:keyboard-session-dismiss=${this.close}>
       ${id === "closed" ? html`<h3 ${drawn(this.pinned.of(id))}>${label}</h3>` : nothing}
       ${this.panel === id ? this.panelContent(id) : nothing}
       <caffold-keyboard-navigation-presentation ${this.keyboard.presentation()}></caffold-keyboard-navigation-presentation>
    </div>`;
  }

  private panelContent(id: Panel) {
    if (id === "zoom") return this.zoomPanel();
    if (id === "closed") return this.closedList();
    if (!this.data)
      return html`<caffold-loading-text>${message(copy.loading)}</caffold-loading-text>`;
    return html`
      <div class="layer-tabs" ${drawn(this.pinned.of(id))}>
        <caffold-segmented-control
          ${drawn(this.layers)}
          @caffold:segmented-control-intent=${this.chooseLayer}
        ></caffold-segmented-control>
      </div>
      ${this.layerContent(this.data)}
    `;
  }

  private layerContent(data: BotBoard) {
    if (this.layer === "boxes") return this.boxList(data);
    if (this.layer === "labels") return this.labelList(data);
    if (!data.lists.length) return html`<p>${message(copy.noneLists)}</p>`;

    const counts = new Map<string, number>();
    for (const { listId } of data.issues) {
      if (listId) counts.set(listId, (counts.get(listId) ?? 0) + 1);
    }

    return repeat(
      data.lists,
      (list) => list.listId,
      ({ listId, name, color }) => {
        const count = counts.get(listId) ?? 0;

        return html`
          <button
            type="button"
            class="box-row"
            ${this.hints.button({
              id: `list:${listId}`,
              label: name,
              action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              clipRoots: () => [this.panels.get("layers")],
            })}
            @click=${() => this.locateList(listId)}
          >
            <span class="ink" style=${boxColor(color)}>${inlineIcon("List", "", "icon")}</span>
            <bdi>${name}</bdi>
            <span aria-label=${openIssueCount(count)}>${count}</span>
            ${inlineIcon("ChevronRight", "", "icon")}
          </button>
        `;
      },
    );
  }

  private chooseLayer(e: CustomEvent<SegmentedControlIntentDetail>) {
    e.stopPropagation();
    const { value } = e.detail;
    if (value === "lists" || value === "labels" || value === "boxes")
      this.layer = value;
  }

  async showBox(id: string) {
    const panel = this.panels.get("layers");
    if (!panel) return;
    // Use the real invoker so the browser keeps the normal popover anchor.
    if (!panel.matches(":popover-open")) this.buttons.get("layers")?.click();
    this.layer = "boxes";
    await this.updateComplete;
    if (!panel.matches(":popover-open") || this.layer !== "boxes") return;
    const row = this.boxRows.get(id);
    if (row)
      panel.scrollTop = Math.max(
        0,
        row.offsetTop + row.offsetHeight - panel.clientHeight,
      );
  }

  private boxList(data: BotBoard) {
    if (!data.boxes.length) return html`<p>${message(copy.noneBoxes)}</p>`;
    return repeat(
      data.boxes,
      (b) => b.boxId,
      (b) => this.boxRow(b, this.boxCounts?.get(b.boxId)),
    );
  }

  private boxRow(box: BoardBox, count: number | undefined) {
    const { boxId, name } = box;
    const content = html`
      <span class="ink" style=${boxColor(box.color)}>${inlineIcon("Group", "", "icon")}</span>
      <bdi>${name}</bdi>
    `;

    if (count === undefined) {
      return html`
        <div class="box-row empty-box" ${drawn(this.boxRows.of(boxId))}>
          ${content}<span>${message(copy.emptyBox)}</span>
        </div>
      `;
    }

    return html`
      <button
        type="button"
        class="box-row"
        ${drawn(this.boxRows.of(boxId))}
        ${this.hints.button({
          id: `box:${boxId}`,
          label: name,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          clipRoots: () => [this.panels.get("layers")],
        })}
        @click=${() => this.locateBox(boxId)}
      >
        ${content}
        <span aria-label=${openIssueCount(count)}>${count}</span>
        ${inlineIcon("ChevronRight", "", "icon")}
      </button>
    `;
  }

  private labelList(data: BotBoard) {
    if (!data.labelSections.length) {
      if (!data.labels.length) return html`<p>${message(copy.noneLabels)}</p>`;
      return html`<div class="labels">${data.labels.map(this.badge)}</div>`;
    }

    const bySection = new Map<string | null, BoardLabel[]>();
    for (const label of data.labels) {
      const group = bySection.get(label.sectionId);
      if (group) group.push(label);
      else bySection.set(label.sectionId, [label]);
    }

    const sections = repeat(
      data.labelSections,
      (s) => s.sectionId,
      (s) =>
        this.labelSection(
          html`<bdi>${s.name}</bdi>`,
          bySection.get(s.sectionId) ?? [],
        ),
    );

    const uncategorized = bySection.get(null) ?? [];
    const rest = uncategorized.length
      ? this.labelSection(message(copy.uncategorized), uncategorized)
      : nothing;

    return html`${sections}${rest}`;
  }

  private labelSection(title: string | TemplateResult, labels: BoardLabel[]) {
    const content = labels.length
      ? html`<div class="labels">${labels.map(this.badge)}</div>`
      : html`<p>${message(copy.noneLabels)}</p>`;
    return html`<section class="label-section"><h4>${title}</h4>${content}</section>`;
  }

  private closedList() {
    const retry = message(copy.retry);
    return html`${repeat(
      this.closed,
      (r) => r.issueId,
      (row) => {
        const age = formatRelativeAgePresentation(
          Date.parse(row.closedAt ?? ""),
        );
        return html`<button type="button" class="closed" ${drawn(this.rows.of(row.issueId))}
      ${this.hints.button({ id: `closed:${row.issueId}`, label: row.title, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE, clipRoots: () => [this.panels.get("closed")] })}
      @click=${() => this.openIssue(row.issueId)} aria-haspopup="dialog">
      <bdi>${row.title}</bdi><time dir="ltr" datetime=${row.closedAt ?? ""} aria-label=${age.label}>${age.text}</time>
      ${row.labels.length ? html`<span class="badges">${row.labels.map(this.badge)}</span>` : nothing}
     </button>`;
      },
    )}${this.footer(retry)}`;
  }

  private footer(retry: string) {
    if (this.failure)
      return html`<p role="alert">${message(copy.error)}</p><button type="button" class="retry"
      ${this.hints.button({ id: "closed:retry", label: retry, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
      @click=${() => this.read(this.failure ?? "refresh")}>${inlineIcon("RefreshCw", "", "icon")}${retry}</button>`;
    if (this.request)
      return html`<caffold-loading-text>${message(copy.loading)}</caffold-loading-text>`;
    if (!this.closed.length) return html`<p>${message(copy.noneClosed)}</p>`;
    return this.cursor
      ? html`<div class="end" ${drawn(this.sentinel)}></div>`
      : nothing;
  }

  private openIssue(id: string) {
    const opener = this.buttons.get("closed");
    this.close();
    if (opener) this.select(id, opener);
  }

  private zoomPanel() {
    const pct = this.zoom * 100;
    const text = `${Number(pct.toPrecision(3))}%`;
    const label = message(copy.percent);
    return html`
      <caffold-segmented-control
        ${drawn(this.presets)}
        @caffold:segmented-control-intent=${this.choosePreset}
      ></caffold-segmented-control>
      <div class="steps">
        ${this.zoomStep("smaller", "Minus", pct <= 10)}
        <input
          ${this.hints.range({ id: "slider", label: message(copy.zoom), action: ACTION_HINT_ACTION.CONTROL_RANGE_FOCUS })}
          class="slider" type="range" min="0" max="1000" step="1"
          .value=${String(sliderPosition(this.zoom))}
          aria-valuetext=${text} aria-label=${message(copy.zoom)}
          @pointerdown=${this.holdSlider}
          @pointerup=${this.releaseSlider}
          @pointercancel=${this.releaseSlider}
          @change=${this.releaseSlider}
          @input=${this.slide}
        >
        ${this.zoomStep("larger", "Plus", pct >= 400)}
        <input
          ${this.hints.textbox({ id: "percent", label, action: ACTION_HINT_ACTION.CONTROL_TEXTBOX_FOCUS })}
          class="percent" aria-label=${label} type="text" dir="ltr"
          inputmode="numeric" enterkeyhint="done" autocomplete="off"
          .value=${this.draft ?? text}
          @focus=${(e: Event) => (e.target as HTMLInputElement).select()}
          @input=${(e: Event) => {
            this.draft = (e.target as HTMLInputElement).value;
          }}
          @keydown=${this.key} @blur=${this.commit}
        >
      </div>
    `;
  }

  private choosePreset(event: CustomEvent<SegmentedControlIntentDetail>) {
    event.stopPropagation();
    const { value } = event.detail;
    if (value === "origin" || value === "fit") this.adjust(value);
  }

  private zoomStep(id: "smaller" | "larger", icon: string, disabled: boolean) {
    const label = message(copy[id]);
    return html`<button type="button" class="zoom-step" ?disabled=${disabled} title=${label} aria-label=${label}
      ${this.hints.button({ id: `zoom:${id}`, label, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE, when: !disabled })}
      @click=${() => this.adjust(step(this.zoom, id === "larger"))}>${inlineIcon(icon, "", "icon")}</button>`;
  }

  private holdSlider() {
    this.holdingSlider = true;
  }

  private releaseSlider() {
    this.holdingSlider = false;
  }

  private slide(event: Event) {
    const slider = event.currentTarget as HTMLInputElement;
    const position = slider.valueAsNumber;
    if (this.holdingSlider || position === 0 || position === 1000) {
      this.adjust(sliderZoom(position));
      return;
    }

    // Keyboard and screen reader increments use the same steps as − and +.
    const next = step(this.zoom, position > sliderPosition(this.zoom));
    slider.value = String(sliderPosition(next));
    this.adjust(next);
  }

  private key(event: KeyboardEvent) {
    if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") this.draft = null;
    (event.target as HTMLInputElement).blur();
  }

  private commit() {
    if (this.draft === null) return;
    const raw = this.draft.trim().replace(/%$/, "");
    this.draft = null;
    if (/^\d+(\.\d+)?$/.test(raw) && Number(raw) > 0)
      this.adjust(Math.min(400, Math.max(10, Number(raw))) / 100);
  }
}

declare global {
  interface HTMLElementEventMap {
    "caffold:minimap-pan": CustomEvent<Point>;
  }
}
