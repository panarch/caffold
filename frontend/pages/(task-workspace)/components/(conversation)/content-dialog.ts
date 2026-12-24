import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { ActionHintScope } from "#app/action-hint-scope.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import { scopedStyle } from "#app/scoped-style.js";
import type {
  ScrollSurfacePull,
  ScrollSurfaceScope,
} from "#app/scroll-scope.js";
import { focusedElement } from "#app/shadow-roots.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./content-dialog.css.js";

// The longest leaving motion in the styles, after which a close goes ahead
// even if the motion never reported its end.
const LEAVE_FALLBACK_MS = 320;

export interface ContentDialogKeyboard {
  covers?: CaffoldContentDialog;
  actionHints?: (pull: ActionHintPull) => ActionHintScope | null | undefined;
  scroll?: (pull: ScrollSurfacePull) => ScrollSurfaceScope;
}

/**
 * The frame of a dialog that shows content over the Task screen: a window in
 * the middle of a wide screen and a sheet along the bottom of a phone, with a
 * title, an optional line under it, and a close button. What it shows comes
 * through its slot. Every way of closing it goes through `close`, which plays
 * the leaving motion before the dialog closes and gives focus back to what
 * opened it.
 */
@customElement("caffold-content-dialog")
export class CaffoldContentDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(compactIconButton, ".content-dialog-close"),
    scopedStyle(actionIcon, ".content-dialog-close-icon"),
    styles,
  ];

  @property({ attribute: false })
  accessor heading = "";

  // One short line under the title, such as a status or a path. Empty, there
  // is no line.
  @property({ attribute: false })
  accessor subheading = "";

  // The whole line when `subheading` is cut short.
  @property({ attribute: false })
  accessor subheadingTitle = "";

  @property({ attribute: false })
  accessor closeLabel = "";

  // Wider on a wide screen, for an image.
  @property({ type: Boolean, reflect: true })
  accessor wide = false;

  // A single column of content on a wide screen.
  @property({ type: Boolean, reflect: true })
  accessor narrow = false;

  // As tall as what it shows, up to the height it has otherwise.
  @property({ type: Boolean, reflect: true, attribute: "fit-content" })
  accessor fitContent = false;

  // A list a person opens again and again, which keeps one lower height
  // however long it is.
  @property({ type: Boolean, reflect: true })
  accessor short = false;

  @property({ attribute: false })
  accessor keyboardId = "";

  private opener: HTMLElement | null = null;
  private replacement?: Animation;
  private leaving: { value: string | undefined; timer: number } | null = null;

  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly dialog = new DrawnRef<HTMLDialogElement>(this);

  get open() {
    return Boolean(this.dialog.value?.open);
  }

  get returnValue() {
    return this.dialog.value?.returnValue ?? "";
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.cancelReplacement();
    this.finishLeaving();
  }

  // Opens it, or keeps it open with what it shows now. `opener`, else what
  // had the focus, takes the focus back when it closes; showing it again keeps
  // the first opener unless another is given.
  show({ opener }: { opener?: Element | null } = {}) {
    this.performUpdate();
    const dialog = this.dialog.value;
    if (!dialog) {
      return;
    }
    if (!dialog.open || opener) {
      const returnTo = opener ?? focusedElement();
      this.opener = returnTo instanceof HTMLElement ? returnTo : null;
    }
    if (this.leaving) {
      window.clearTimeout(this.leaving.timer);
      this.leaving = null;
      dialog.removeAttribute("data-leaving");
    }
    if (!dialog.open) {
      dialog.showModal();
    }
  }

  // The owner swaps its slotted content between the two motions. Keep the
  // original opener for when the whole dialog closes.
  async replaceBody(body: HTMLElement | undefined, updateBody: () => void) {
    if (!body || !this.open || this.leaving) return;

    const phone = window.matchMedia("(max-width: 620px)").matches;
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const hidden = {
      opacity: 0,
      transform: phone ? "translateY(42px)" : "scale(.98)",
    };
    const visible = { opacity: 1, transform: "none" };

    if (!reduce) {
      const leaving = body.animate([visible, hidden], {
        duration: phone ? 90 : 65,
        easing: "ease-in",
      });
      this.replacement = leaving;
      try {
        await leaving.finished;
      } catch {
        return;
      }
      if (this.replacement !== leaving || !this.isConnected) return;
    }

    updateBody();
    body.scrollTop = 0;
    body.focus({ preventScroll: true });

    if (!reduce)
      this.replacement = body.animate([hidden, visible], {
        duration: phone ? 130 : 95,
        easing: "ease-out",
      });
  }

  cancelReplacement() {
    this.replacement?.cancel();
    this.replacement = undefined;
  }

  // Closes it after its leaving motion. A second close while it leaves waits
  // for the first. A close the person did not ask for, such as leaving the
  // Task, leaves the focus where it is.
  close(returnValue?: string, { focusOpener = true } = {}) {
    const dialog = this.dialog.value;
    if (!focusOpener) {
      this.opener = null;
    }
    if (!dialog?.open || this.leaving) {
      return;
    }

    this.cancelReplacement();
    if (
      !this.isConnected ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      this.closeNow(dialog, returnValue);
      return;
    }
    this.leaving = {
      value: returnValue,
      timer: window.setTimeout(() => this.finishLeaving(), LEAVE_FALLBACK_MS),
    };
    dialog.setAttribute("data-leaving", "");
  }

  // Its keyboard context, with what the dialog shows added by its owner.
  keyboardNavigationContexts(shown: ContentDialogKeyboard = {}) {
    const contexts = this.keyboard.contexts({
      actionHints: (pull) =>
        mergeActionHintScopes(
          this.hints.scope(pull),
          shown.actionHints?.(pull),
        ),
      scroll: shown.scroll,
    });

    const coveredModal = shown.covers?.dialog.value;
    if (coveredModal?.open) {
      for (const context of contexts) context.coveredModals = [coveredModal];
    }

    return contexts;
  }

  override render() {
    const closeLabel = this.closeLabel;
    return html`<dialog
      ${drawn(this.dialog)}
      ${this.keyboard.modal({ id: this.keyboardId || "task-content-dialog" })}
      closedby="any"
      aria-labelledby="content-dialog-heading"
      @cancel=${this.cancel}
      @close=${this.closed}
      @transitionend=${this.motionEnded}
    >
      <article class="content-dialog-card">
        <header>
          <div class="content-dialog-titles">
            <h2 id="content-dialog-heading">${this.heading}</h2>
            ${
              this.subheading
                ? html`<p title=${this.subheadingTitle || nothing}>${this.subheading}</p>`
                : nothing
            }
          </div>
          <button
            ${this.hints.button({
              id: "close",
              label: closeLabel,
              action: ACTION_HINT_ACTION.DIALOG_BUTTON,
            })}
            type="button"
            class="content-dialog-close"
            aria-label=${closeLabel}
            title=${closeLabel}
            @click=${() => this.close()}
          >${inlineIcon("X", "", "content-dialog-close-icon")}</button>
        </header>
        <div class="content-dialog-body"><slot></slot></div>
      </article>
      <caffold-keyboard-navigation-presentation
        ${this.keyboard.presentation()}
      ></caffold-keyboard-navigation-presentation>
    </dialog>`;
  }

  // Escape, and a press outside where the browser has `closedby`, ask to
  // close it; it leaves through the same motion.
  private cancel(event: Event) {
    event.preventDefault();
    this.close();
  }

  // The dialog's own motion, not its backdrop's, which ends sooner on a phone.
  private motionEnded(event: TransitionEvent) {
    if (
      this.leaving &&
      event.target === this.dialog.value &&
      !event.pseudoElement
    ) {
      this.finishLeaving();
    }
  }

  private finishLeaving() {
    const leaving = this.leaving;
    if (!leaving) {
      return;
    }
    this.leaving = null;
    window.clearTimeout(leaving.timer);
    const dialog = this.dialog.value;
    dialog?.removeAttribute("data-leaving");
    if (dialog?.open) {
      this.closeNow(dialog, leaving.value);
    }
  }

  // Gives the focus back as the dialog closes, so the close event, which
  // arrives later, cannot take it from wherever it has moved since.
  private closeNow(dialog: HTMLDialogElement, returnValue: string | undefined) {
    dialog.close(returnValue);
    const opener = this.opener;
    this.opener = null;
    if (opener?.isConnected) {
      opener.focus();
    }
  }

  // A close event that arrives after the dialog opened again is a stale one.
  private closed() {
    if (this.dialog.value?.open) {
      return;
    }
    this.dispatchEvent(new Event("close"));
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-content-dialog": CaffoldContentDialog;
  }
}
