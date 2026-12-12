import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { message } from "#app/localization.js";
import {
  clampBadgePosition,
  normalizeRect,
  type Rect,
  type RectLike,
} from "../../action-hints.js";
import { CaffoldElement } from "../../caffold-element.js";
import { DrawnRef, drawn } from "../../components/drawn-refs.js";
import { copy } from "./hud.locale.js";

import styles from "./hud.css.js";

/**
 * The outline around the surface Scroll mode moves, and the status at its
 * corner that names it.
 */
@customElement("caffold-scroll-mode-hud")
export class CaffoldScrollModeHud extends CaffoldElement {
  static override styles = styles;

  private label = "";
  private contextRect: Rect | null = null;
  private surfaceRect: Rect | null = null;
  private readonly outline = new DrawnRef<HTMLDivElement>(this);
  private readonly status = new DrawnRef<HTMLDivElement>(this);

  override connectedCallback() {
    super.connectedCallback();
    this.hidden = !this.surfaceRect;
  }

  override render() {
    return html`
      <div
        ${drawn(this.outline)}
        class="scroll-mode-outline"
        aria-hidden="true"
      ></div>
      <div
        ${drawn(this.status)}
        class="scroll-mode-status"
        role="status"
        aria-live="polite"
      >
        <strong data-scroll-mode-label>${
          this.label ? message(copy.scrollSurface, { surface: this.label }) : ""
        }</strong>
        <span aria-hidden="true">·</span>
        <span data-scroll-mode-shortcut-help>
          <span aria-hidden="true">?</span>
          <span class="sr-only"
            >${message(copy.pressQuestionMarkForKeyboardShortcuts)}</span
          >
        </span>
      </div>
    `;
  }

  show({
    label,
    visibleRect,
    contextRect,
  }: {
    label?: string;
    visibleRect?: RectLike;
    contextRect?: RectLike;
  } = {}) {
    const surface = normalizeRect(visibleRect);
    const context = normalizeRect(contextRect);
    if (!label || !surface || !context) {
      this.close();
      return false;
    }
    this.label = label;
    this.contextRect = context;
    this.surfaceRect = surface;
    this.draw();
    const outline = this.outline.value;
    if (outline) {
      outline.style.left = `${surface.left}px`;
      outline.style.top = `${surface.top}px`;
      outline.style.width = `${surface.width}px`;
      outline.style.height = `${surface.height}px`;
    }
    this.hidden = false;
    this.positionStatus();
    return true;
  }

  // Keep a one-line scrollport readable when the status cannot fit inside it.
  positionStatus() {
    const context = this.contextRect;
    const surface = this.surfaceRect;
    const status = this.status.value;
    if (!context || !surface || !status) {
      return false;
    }
    const inset = 8;
    status.style.maxWidth = `${Math.max(
      0,
      Math.min(context.width, surface.width) - 2 * inset,
    )}px`;
    status.style.left = `${surface.left}px`;
    status.style.top = `${surface.top + inset}px`;
    const bounds = status.getBoundingClientRect();
    const needed = bounds.height + 2 * inset;
    let top = surface.top + inset;
    if (surface.height < needed) {
      if (context.bottom - surface.bottom >= needed) {
        top = surface.bottom + inset;
      } else if (surface.top - context.top >= needed) {
        top = surface.top - bounds.height - inset;
      }
    }

    const position = clampBadgePosition(
      { left: surface.right - bounds.width - inset, top },
      bounds,
      context,
      inset,
    );
    status.style.left = `${position.left}px`;
    status.style.top = `${position.top}px`;
    return true;
  }

  updateLabel(label: string) {
    if (!this.hidden && label) {
      this.label = label;
      this.draw();
      this.positionStatus();
    }
  }

  close() {
    this.hidden = true;
    this.label = "";
    this.contextRect = null;
    this.surfaceRect = null;
    this.draw();
  }

  private draw() {
    this.requestUpdate();
    this.performUpdate();
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-scroll-mode-hud": CaffoldScrollModeHud;
  }
}
