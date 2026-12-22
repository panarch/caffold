import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { message } from "#app/localization.js";
import { type ActionHintPull, ActionHints } from "../action-hints.js";
import { CaffoldElement } from "../caffold-element.js";
import { copy } from "./pane-resizer.locale.js";

import styles from "./pane-resizer.css.js";

export interface PaneResizeDetail {
  phase: PaneResizePhase;
  value?: number;
}

const START_DEFAULT_WIDTH = 320;
const START_MIN_WIDTH = 180;
const END_MIN_WIDTH = 320;
const START_MAX_RATIO = 0.7;
const LIMIT_ATTRIBUTES = ["start-min", "start-max-ratio", "end-min"];

export type PaneResizePhase = "start" | "update" | "end";

@customElement("caffold-pane-resizer")
export class CaffoldPaneResizer extends CaffoldElement {
  static override styles = styles;

  static override get observedAttributes() {
    // biome-ignore lint/complexity/noThisInStatic: Lit reads the attributes of the class it is asked about.
    return [...super.observedAttributes, ...LIMIT_ATTRIBUTES];
  }

  private currentValue = START_DEFAULT_WIDTH;
  private preferredValue: number | null = null;
  private collapsedPreference = false;
  private resizePointerId: number | null = null;

  private readonly resizeObserver = new ResizeObserver(() =>
    this.handleContainerResize(),
  );
  private readonly onPointerDown = (event: PointerEvent) =>
    this.startResize(event);
  private readonly onPointerMove = (event: PointerEvent) =>
    this.moveResize(event);
  private readonly onPointerEnd = (event: PointerEvent) =>
    this.endResize(event);

  // Escape only leaves the separator: no next step waits elsewhere, as a
  // floating card's header waits for the second Escape that folds it.
  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      !event.isComposing &&
      !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    ) {
      event.preventDefault();
      this.blur();
      return;
    }
    this.adjustFromKeyboard(event);
  };

  private readonly onFocus = () => this.syncRange();
  private readonly hints = new ActionHints(this);

  // The separator is the host, so the handle carries its Action Hint.
  override render() {
    return html`<span
      ${this.hints.separator({
        id: "separator",
        label: this.getAttribute("aria-label") || message(copy.resizePane),
        control: () => this,
        clipRoots: () => [this],
      })}
      class="pane-resizer-handle"
      aria-hidden="true"
    ></span>`;
  }

  protected override get defaultAccessibleName() {
    return message(copy.resizePane);
  }

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute("role", "separator");
    this.setAttribute("aria-orientation", "vertical");
    if (!this.hasAttribute("tabindex")) {
      this.tabIndex = 0;
    }

    this.addEventListener("pointerdown", this.onPointerDown);
    this.addEventListener("pointermove", this.onPointerMove);
    this.addEventListener("pointerup", this.onPointerEnd);
    this.addEventListener("pointercancel", this.onPointerEnd);
    this.addEventListener("lostpointercapture", this.onPointerEnd);
    this.addEventListener("keydown", this.onKeyDown);
    this.addEventListener("focus", this.onFocus);

    const container = this.container();
    if (container) {
      this.resizeObserver.observe(container);
    }
    // A separator that appears, as a drawer's does when it opens, applies the
    // limits it could not measure while hidden.
    this.resizeObserver.observe(this);

    this.restorePreferredValue();
    this.restoreCollapsed();
  }

  // A host that changes a limit sees the applied width follow at once; the
  // chosen width stays as it was.
  override attributeChangedCallback(
    name: string,
    previous: string | null,
    value: string | null,
  ) {
    super.attributeChangedCallback(name, previous, value);
    if (
      this.isConnected &&
      previous !== value &&
      LIMIT_ATTRIBUTES.includes(name)
    ) {
      this.applyPreferredValue();
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.cancelResize();
    this.resizeObserver.disconnect();
    this.removeEventListener("pointerdown", this.onPointerDown);
    this.removeEventListener("pointermove", this.onPointerMove);
    this.removeEventListener("pointerup", this.onPointerEnd);
    this.removeEventListener("pointercancel", this.onPointerEnd);
    this.removeEventListener("lostpointercapture", this.onPointerEnd);
    this.removeEventListener("keydown", this.onKeyDown);
    this.removeEventListener("focus", this.onFocus);
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  get value() {
    return this.currentValue;
  }

  // Whether the person chose to hide the start pane. The host decides when
  // that choice applies, so this only remembers it.
  get collapsed() {
    return this.collapsedPreference;
  }

  setCollapsed(collapsed: boolean) {
    this.collapsedPreference = Boolean(collapsed);
    writeStoredValue(
      this.getAttribute("collapsed-storage-key"),
      `${this.collapsedPreference}`,
    );
  }

  private startResize(event: PointerEvent) {
    if (!this.canResize()) {
      return;
    }

    event.preventDefault();
    this.resizePointerId = event.pointerId;
    this.setPointerCapture(event.pointerId);
    this.dataset.resizing = "";
    this.emitResize("start");
    this.updateFromPointer(event);
  }

  private moveResize(event: PointerEvent) {
    if (event.pointerId !== this.resizePointerId) {
      return;
    }

    event.preventDefault();
    this.updateFromPointer(event);
  }

  private endResize(event: PointerEvent) {
    if (event.pointerId !== this.resizePointerId) {
      return;
    }

    const pointerId = this.resizePointerId;
    this.resizePointerId = null;
    delete this.dataset.resizing;
    if (this.hasPointerCapture(pointerId)) {
      this.releasePointerCapture(pointerId);
    }
    this.storePreferredValue();
    this.emitResize("end");
  }

  private cancelResize() {
    if (this.resizePointerId === null) {
      return;
    }

    const pointerId = this.resizePointerId;
    this.resizePointerId = null;
    delete this.dataset.resizing;
    if (this.hasPointerCapture(pointerId)) {
      this.releasePointerCapture(pointerId);
    }
    this.storePreferredValue();
    this.emitResize("end");
  }

  private adjustFromKeyboard(event: KeyboardEvent) {
    if (!this.canResize()) {
      return;
    }

    const step = event.shiftKey ? 72 : 24;
    const towardEnd = this.matches(":dir(rtl)") ? -step : step;
    let nextValue = this.currentValue;
    if (event.key === "ArrowLeft") {
      nextValue -= towardEnd;
    } else if (event.key === "ArrowRight") {
      nextValue += towardEnd;
    } else if (event.key === "Home") {
      nextValue = this.minimumValue();
    } else if (event.key === "End") {
      nextValue = this.maxValue();
    } else {
      return;
    }

    event.preventDefault();
    this.updateValue(nextValue);
    this.storePreferredValue();
  }

  private updateFromPointer(event: PointerEvent) {
    const container = this.container();
    if (!container) {
      return;
    }

    const rect = container.getBoundingClientRect();
    this.updateValue(
      this.matches(":dir(rtl)")
        ? rect.right - event.clientX
        : event.clientX - rect.left,
    );
  }

  private updateValue(value: number) {
    this.currentValue = this.clampValue(value);
    this.preferredValue = this.currentValue;
    this.syncRange();
    this.emitResize("update", this.currentValue);
  }

  private handleContainerResize() {
    if (!this.canResize()) {
      this.syncRange();
      return;
    }

    this.applyPreferredValue();
  }

  private restorePreferredValue() {
    this.preferredValue =
      readStoredWidth(this.getAttribute("storage-key")) ??
      this.preferredValue ??
      numericAttribute(this, "start-default", START_DEFAULT_WIDTH);
    this.applyPreferredValue();
  }

  private applyPreferredValue() {
    const nextValue = this.clampValue(this.preferredValue);
    if (nextValue === this.currentValue) {
      this.syncRange();
      return;
    }

    this.currentValue = nextValue;
    this.syncRange();
    this.emitResize("update", nextValue);
  }

  private storePreferredValue() {
    if (this.preferredValue !== null && Number.isFinite(this.preferredValue)) {
      writeStoredValue(
        this.getAttribute("storage-key"),
        `${this.preferredValue}`,
      );
    }
  }

  private restoreCollapsed() {
    const stored = readStoredValue(this.getAttribute("collapsed-storage-key"));
    if (stored === "true" || stored === "false") {
      this.collapsedPreference = stored === "true";
    }
  }

  private syncRange() {
    const maxValue = this.maxValue();
    const ariaMax = this.canResize()
      ? maxValue
      : Math.max(maxValue, this.currentValue);
    this.setAttribute("aria-valuemin", `${this.minimumValue()}`);
    this.setAttribute("aria-valuemax", `${ariaMax}`);
    this.setAttribute("aria-valuenow", `${this.currentValue}`);
  }

  private clampValue(value: number | null) {
    const numericValue = Number(value);
    const normalizedValue = Number.isFinite(numericValue)
      ? numericValue
      : START_DEFAULT_WIDTH;
    const minimumClampedValue = Math.max(
      Math.round(normalizedValue),
      this.minimumValue(),
    );
    return this.canResize()
      ? Math.min(minimumClampedValue, this.maxValue())
      : minimumClampedValue;
  }

  private maxValue() {
    const width = this.container()?.getBoundingClientRect().width ?? 0;
    if (!width) {
      return START_DEFAULT_WIDTH;
    }

    const ratioMax = Math.round(width * this.startMaxRatio());
    const minimum = this.minimumValue();
    const endMinimumLimit = Math.max(minimum, width - this.endMinimumValue());
    return Math.max(minimum, Math.min(ratioMax, endMinimumLimit));
  }

  private minimumValue() {
    return numericAttribute(this, "start-min", START_MIN_WIDTH);
  }

  private startMaxRatio() {
    const ratio = Number(this.getAttribute("start-max-ratio"));
    return ratio > 0 && ratio <= 1 ? ratio : START_MAX_RATIO;
  }

  // Zero lets the start pane cover the end pane up to its ratio limit.
  private endMinimumValue() {
    const value = this.getAttribute("end-min");
    return value?.trim() === "0"
      ? 0
      : numericAttribute(this, "end-min", END_MIN_WIDTH);
  }

  private canResize() {
    return Boolean(this.container() && this.getClientRects().length > 0);
  }

  // The box the separator divides: its parent, or the host when it sits at
  // the top of a shadow root.
  private container() {
    return (
      this.parentElement ?? (this.parentNode as ShadowRoot | null)?.host ?? null
    );
  }

  private emitResize(phase: PaneResizePhase, value: number | null = null) {
    const detail = value === null ? { phase } : { phase, value };
    this.dispatchEvent(
      new CustomEvent<PaneResizeDetail>("caffold:pane-resize", {
        bubbles: true,
        composed: true,
        detail,
      }),
    );
  }
}

function numericAttribute(element: Element, name: string, fallback: number) {
  return positiveWidth(element.getAttribute(name)) ?? fallback;
}

function readStoredWidth(key: string | null) {
  return positiveWidth(readStoredValue(key));
}

function readStoredValue(key: string | null) {
  if (!key) {
    return null;
  }
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredValue(key: string | null, value: string) {
  if (!key) {
    return;
  }
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // localStorage can be unavailable in private or restricted contexts.
  }
}

function positiveWidth(value: string | null) {
  const width = Number(value);
  return Number.isFinite(width) && width > 0 ? Math.round(width) : null;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-pane-resizer": CaffoldPaneResizer;
  }

  interface HTMLElementEventMap {
    "caffold:pane-resize": CustomEvent<PaneResizeDetail>;
  }
}
