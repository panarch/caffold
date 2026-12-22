import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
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
import type { VideoPreviewSource } from "../../dom.js";
import { DrawnRef, drawn } from "../../drawn-refs.js";
import { copy } from "./video-viewer.locale.js";
import "../../loading-text.js";

import styles from "./video-viewer.css.js";

// What the viewer shows: nothing before it is handed a video, the video while
// its address is asked for, the player, or why there is none: the file could
// not be read, or the browser cannot play it.
type RenderState = "empty" | "loading" | "video" | "unreadable" | "unplayable";

/**
 * Plays the video it is handed in the browser's own controls, which never
 * start by themselves and offer full screen, drawn as large as the viewer
 * holds at the video's own proportions.
 *
 * The player streams the video from its address. Another file, a newer copy,
 * no file at all, or leaving the page stops what plays and takes the address
 * away, so nothing more is fetched; a newer copy then waits, paused, where the
 * one before it was.
 */
@customElement("caffold-video-viewer")
class CaffoldVideoViewer extends CaffoldElement {
  @property({ attribute: false })
  accessor source: VideoPreviewSource | null = null;
  // While the file viewer waits for the next file, the player takes no input,
  // so it stops.
  @property({ attribute: false })
  accessor waiting = false;
  @state()
  private accessor renderState: RenderState = "empty";
  @state()
  private accessor address = "";
  // The video's width over its height, once the player knows them. The
  // stylesheet fits the player to the room at these proportions, which CSS
  // cannot read from the video itself.
  @state()
  private accessor ratio: number | null = null;

  static override styles = styles;

  private generation = 0;
  // Where a newer copy starts once it is loaded.
  private resumeAt = 0;
  private readonly hints = new ActionHints(this);
  private readonly player = new DrawnRef<HTMLVideoElement>(this);

  protected override get defaultAccessibleName() {
    return translate(copy.videoPreview);
  }

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute("role", "region");
    // Back on the page, it shows the video it was handed again.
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
        return html`<caffold-loading-text>${translate(copy.loadingVideo)}</caffold-loading-text>`;
      case "unreadable":
        return html`<p class="video-viewer-message">${translate(copy.videoCouldNotBeLoaded)}</p>`;
      case "unplayable":
        return html`<p class="video-viewer-message">${translate(copy.browserCannotPlayVideo)}</p>`;
      case "video":
        // Each address gets a player of its own, so one let go of never
        // takes up the next.
        return keyed(
          this.generation,
          html`<video
            ${drawn(this.player)}
            ${this.hints.range({
              id: "player",
              label: translate(copy.videoPreview),
              action: ACTION_HINT_ACTION.CONTROL_RANGE_FOCUS,
            })}
            class="video-viewer-player"
            style=${this.ratio ? `--video-ratio: ${this.ratio}` : nothing}
            controls
            playsinline
            preload="metadata"
            dir="ltr"
            src=${this.address}
            @loadedmetadata=${this.showVideo}
            @error=${this.showFailure}
          ></video>`,
        );
    }
  }

  override willUpdate(changed: PropertyValues) {
    if (changed.has("source") && this.isConnected) {
      this.open(Boolean(this.source?.newerCopy));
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
    const source = this.source;
    if (!source) {
      this.renderState = "empty";
      return;
    }
    this.resumeAt = newerCopy ? playedTo : 0;
    // A newer copy keeps the proportions of the one before it until it names
    // its own.
    if (!newerCopy) {
      this.ratio = null;
    }
    if (typeof source.address === "string") {
      this.showPlayer(source.address);
      return;
    }

    this.renderState = "loading";
    const generation = this.generation;
    source.address.then(
      (address) => {
        if (generation === this.generation) {
          this.showPlayer(address);
        }
      },
      (error) => {
        // A request let go of is followed by another file or by nothing.
        if (generation === this.generation && error?.name !== "AbortError") {
          this.renderState = "unreadable";
        }
      },
    );
  }

  private showPlayer(address: string) {
    this.address = address;
    this.renderState = "video";
  }

  // Stops what plays and takes the player's address away, which ends its
  // fetching; an answer still on its way for the video let go of is dropped.
  private release() {
    this.generation += 1;
    const player = this.player.value;
    if (player?.hasAttribute("src")) {
      player.pause();
      player.removeAttribute("src");
      player.load();
    }
    this.address = "";
  }

  private showVideo(event: Event) {
    const player = event.currentTarget as HTMLVideoElement;
    if (player.src !== this.address) {
      return;
    }
    if (player.videoWidth && player.videoHeight) {
      this.ratio = player.videoWidth / player.videoHeight;
    }
    if (this.resumeAt) {
      player.currentTime = this.resumeAt;
      this.resumeAt = 0;
    }
  }

  // A player let go of may still report its address failing. A video the
  // player could not fetch reads as one that could not be read; any other
  // failure means the browser cannot play it.
  private showFailure(event: Event) {
    const player = event.currentTarget as HTMLVideoElement;
    if (player.src !== this.address) {
      return;
    }
    const unreadable = player.error?.code === MediaError.MEDIA_ERR_NETWORK;
    this.release();
    this.renderState = unreadable ? "unreadable" : "unplayable";
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-video-viewer": CaffoldVideoViewer;
  }
}
