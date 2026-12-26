import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { CaffoldElement } from "#app/caffold-element.js";

import styles from "./voice-level-meter.css.js";

const SEGMENT_COUNT = 16;
const MINIMUM_SCALE = 0.18;

// The composer shows sixteen microphone readings. A compact meter shows
// only the latest eight. Neither view owns the audio or its sampling clock.
@customElement("caffold-voice-level-meter")
export class CaffoldVoiceLevelMeter extends CaffoldElement {
  static override styles = styles;

  @property({ type: Boolean, reflect: true }) accessor compact = false;
  level = 0;
  private levels = new Array<number>(SEGMENT_COUNT).fill(0);

  override render() {
    return Array.from(
      { length: this.compact ? SEGMENT_COUNT / 2 : SEGMENT_COUNT },
      () => html`<span class="task-voice-level-segment"></span>`,
    );
  }

  protected override updated() {
    this.setAttribute("aria-hidden", "true");
    this.drawLevels();
  }

  // A floating call view mirrors the same readings even when the bar is hidden.
  get readings() {
    return this.levels.slice(this.compact ? SEGMENT_COUNT / 2 : 0);
  }

  setLevel(value: number) {
    const level = Math.min(1, Math.max(0, Number(value) || 0));
    if (!level && !this.levels.some(Boolean) && this.dataset.level) return;
    this.level = level;
    this.dataset.level = level.toFixed(3);
    this.levels.copyWithin(0, 1);
    this.levels[SEGMENT_COUNT - 1] = level;
    this.drawLevels();
  }

  reset() {
    this.level = 0;
    delete this.dataset.level;
    this.levels = new Array<number>(SEGMENT_COUNT).fill(0);
    this.drawLevels();
  }

  private drawLevels() {
    const segments = [...this.renderRoot.children] as HTMLElement[];
    const start = SEGMENT_COUNT - segments.length;
    for (const [index, segment] of segments.entries()) {
      const level = this.levels[start + index] ?? 0;
      const scale = MINIMUM_SCALE + level * (1 - MINIMUM_SCALE);
      segment.style.transform = `scaleY(${scale.toFixed(3)})`;
      segment.style.opacity = (0.2 + level * 0.8).toFixed(3);
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-voice-level-meter": CaffoldVoiceLevelMeter;
  }
}
