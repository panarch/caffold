import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message as translate } from "#app/localization.js";
import {
  emptyScrollSurfaceScope,
  type ScrollSurfacePull,
} from "#app/scroll-scope.js";
import type { DocumentPreviewFile } from "../../dom.js";
import { DrawnRef, drawn } from "../../drawn-refs.js";
import { copy } from "./audio-viewer.locale.js";
import "../../loading-text.js";

import styles from "./audio-viewer.css.js";

// What the viewer shows: nothing before it is handed a file, the file while
// it loads, the player, or why there is none: the file could not be fetched,
// or the browser cannot play it.
type RenderState = "empty" | "loading" | "audio" | "unreadable" | "unplayable";

/**
 * Plays the audio file it is handed in the browser's own controls, which
 * never start by themselves.
 *
 * It holds a Blob URL for the file only while it is on the page. Another file,
 * a newer copy, no file at all, or leaving the page stops what plays and lets
 * the URL go; a newer copy then waits, paused, where the one before it was.
 */
@customElement("caffold-audio-viewer")
class CaffoldAudioViewer extends CaffoldElement {
  @property({ attribute: false })
  accessor file: DocumentPreviewFile | null = null;
  // While the file viewer waits for the next file, the player takes no input,
  // so it stops.
  @property({ attribute: false })
  accessor waiting = false;
  @state()
  private accessor renderState: RenderState = "empty";
  @state()
  private accessor source = "";

  static override styles = styles;

  private generation = 0;
  // Where a newer copy starts once it is loaded.
  private resumeAt = 0;
  private readonly hints = new ActionHints(this);
  private readonly player = new DrawnRef<HTMLAudioElement>(this);

  protected override get defaultAccessibleName() {
    return translate(copy.audioPreview);
  }

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute("role", "region");
    // Back on the page, it holds the file it was handed again.
    if (this.hasUpdated) {
      this.open(false);
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.release();
    this.renderState = "empty";
  }

  override render() {
    switch (this.renderState) {
      case "empty":
        return nothing;
      case "loading":
        return html`<caffold-loading-text>${translate(copy.loadingAudio)}</caffold-loading-text>`;
      case "unreadable":
        return html`<p class="audio-viewer-message">${translate(copy.audioCouldNotBeLoaded)}</p>`;
      case "unplayable":
        return html`<p class="audio-viewer-message">${translate(copy.browserCannotPlayAudio)}</p>`;
      case "audio":
        return html`<audio
          ${drawn(this.player)}
          ${this.hints.range({
            id: "player",
            label: translate(copy.audioPreview),
            action: ACTION_HINT_ACTION.CONTROL_RANGE_FOCUS,
          })}
          class="audio-viewer-player"
          controls
          preload="metadata"
          dir="ltr"
          src=${this.source}
          @loadedmetadata=${this.resume}
          @error=${this.showUnplayable}
        ></audio>`;
    }
  }

  override willUpdate(changed: PropertyValues) {
    if (changed.has("file") && this.isConnected) {
      this.open(Boolean(this.file?.newerCopy));
    }
    if (changed.has("waiting") && this.waiting) {
      this.player.value?.pause();
    }
  }

  override updated(changed: PropertyValues) {
    if (changed.has("renderState")) {
      this.dataset.renderState = this.renderState;
    }
  }

  // The player does not scroll.
  scrollSurfaceScope(_pull: ScrollSurfacePull = {}) {
    return emptyScrollSurfaceScope();
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  readingPosition() {
    return null;
  }

  private open(newerCopy: boolean) {
    const playedTo = this.player.value?.currentTime ?? 0;
    this.release();
    const file = this.file;
    if (!file) {
      this.renderState = "empty";
      return;
    }
    this.resumeAt = newerCopy ? playedTo : 0;
    if (file.file instanceof Blob) {
      this.showPlayer(file.file);
      return;
    }

    this.renderState = "loading";
    const generation = this.generation;
    file.file.then(
      (blob) => {
        if (generation === this.generation) {
          this.showPlayer(blob);
        }
      },
      (error) => {
        // A fetch let go of is followed by another file or by nothing at all.
        if (generation === this.generation && error?.name !== "AbortError") {
          this.renderState = "unreadable";
        }
      },
    );
  }

  private showPlayer(blob: Blob) {
    this.source = URL.createObjectURL(blob);
    this.renderState = "audio";
  }

  // Stops what plays and lets its URL go; an answer still on its way for the
  // file let go of is dropped.
  private release() {
    this.generation += 1;
    this.player.value?.pause();
    if (this.source) {
      URL.revokeObjectURL(this.source);
      this.source = "";
    }
  }

  private resume(event: Event) {
    const player = event.currentTarget as HTMLAudioElement;
    if (player.src === this.source && this.resumeAt) {
      player.currentTime = this.resumeAt;
      this.resumeAt = 0;
    }
  }

  // A player let go of may still report its source failing.
  private showUnplayable(event: Event) {
    if ((event.currentTarget as HTMLAudioElement).src === this.source) {
      this.release();
      this.renderState = "unplayable";
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-audio-viewer": CaffoldAudioViewer;
  }
}
