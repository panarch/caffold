import { html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { ActionHintScope } from "#app/action-hint-scope.js";
import type { ActionHintPull } from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { KeyboardNavigationEditing } from "#app/keyboard-navigation/context.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import {
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  type ScrollSurfaceScope,
  ScrollSurfaces,
} from "#app/scroll-scope.js";
import {
  containsAcrossShadowRoots,
  focusedElement,
} from "#app/shadow-roots.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";

import styles from "./form-dialog.css.js";

export interface FormDialogKeyboard {
  actionHints?: (pull: ActionHintPull) => ActionHintScope;
  scroll?: (pull: ScrollSurfacePull) => ScrollSurfaceScope;
  editing?: KeyboardNavigationEditing;
}

/**
 * The frame of a dialog that asks the person to decide: a title; through its
 * `description` slot what to read first, which describes the dialog; through
 * its default slot what to fill in or choose; and through its `actions` slot
 * the buttons that end it. A button there with a `value` closes the dialog
 * with that value; one without leaves closing to its owner.
 *
 * The dialog itself has the focus as it opens, and Tab enters its controls. A
 * field to type in right away is marked `autofocus` and takes it instead.
 *
 * A press outside leaves the dialog open. A dialog with fields uses
 * `divided` for a wider frame with lines above and below the scrolling body.
 */
@customElement("caffold-form-dialog")
export class CaffoldFormDialog extends CaffoldElement {
  static override styles = styles;

  @property({ attribute: false })
  accessor heading = "";

  @property({ type: Boolean, reflect: true })
  accessor divided = false;

  // Deleting or discarding something: its frame turns red.
  @property({ type: Boolean, reflect: true })
  accessor danger = false;

  // Its owner is at work on what the person asked for.
  @property({ type: Boolean })
  accessor busy = false;

  @property({ attribute: false })
  accessor keyboardId = "";

  // A field-only form leaves no empty row between its title and first field.
  @state()
  private accessor described = false;

  private opener: HTMLElement | null = null;
  private readonly keyboard = new KeyboardContexts(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly dialog = new DrawnRef<HTMLDialogElement>(this);
  private readonly body = new DrawnRef<HTMLDivElement>(this);

  get open() {
    return Boolean(this.dialog.value?.open);
  }

  get returnValue() {
    return this.dialog.value?.returnValue ?? "";
  }

  // Opens it, or keeps it open. `opener`, else what had the focus, takes the
  // focus back when it closes; showing it again keeps the first opener unless
  // another is given.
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
    if (!dialog.open) {
      dialog.returnValue = "";
      dialog.showModal();
      // Left alone, Chromium starts on the first control and WebKit does not
      // look through the slots.
      (this.querySelector<HTMLElement>("[autofocus]") ?? dialog).focus();
    }
  }

  // Focuses the dialog itself: its host draws no box to take the focus.
  override focus(options?: FocusOptions) {
    this.dialog.value?.focus(options);
  }

  // Closes it with `returnValue` and gives the focus back to what opened it,
  // unless the close is not the person's, such as leaving the Task.
  close(returnValue?: string, { focusOpener = true } = {}) {
    const dialog = this.dialog.value;
    const opener = focusOpener ? this.opener : null;
    this.opener = null;
    if (!dialog?.open) {
      return;
    }
    dialog.close(returnValue);
    if (opener?.isConnected) {
      opener.focus();
    }
  }

  // Its keyboard context, with what the dialog shows added by its owner. What
  // the body scrolls out of view is clipped away, and the body itself, named
  // by the title, is a Scroll surface when it scrolls. Escape leaves a field
  // for the dialog itself; an owner whose field uses Escape says so in
  // `editing`.
  keyboardNavigationContexts(shown: FormDialogKeyboard = {}) {
    const {
      actionHints,
      scroll,
      editing = { escapeTarget: () => this.dialog.value ?? null },
    } = shown;
    return this.keyboard.contexts({
      actionHints:
        actionHints && ((pull) => this.clipTargetsToBody(actionHints(pull))),
      scroll: (pull) =>
        mergeScrollSurfaceScopes(
          this.surfaces.scope(pull),
          scroll?.(this.clipPullToBody(pull)),
        ),
      editing,
    });
  }

  override render() {
    return html`<dialog
      ${drawn(this.dialog)}
      ${this.keyboard.modal({ id: this.keyboardId || "form-dialog" })}
      closedby="closerequest"
      aria-labelledby="form-dialog-heading"
      aria-describedby="form-dialog-description"
      aria-busy=${this.busy ? "true" : "false"}
      @cancel=${this.cancel}
      @close=${this.closed}
    >
      <header><h2 id="form-dialog-heading">${this.heading}</h2></header>
      <div
        class="form-dialog-body"
        ${drawn(this.body)}
        ${this.surfaces.surface({ id: "body", label: () => this.heading })}
      >
        <div id="form-dialog-description" class="form-dialog-description" ?hidden=${!this.described}>
          <slot name="description" @slotchange=${this.descriptionChanged}></slot>
        </div>
        <slot></slot>
      </div>
      <footer @click=${this.chooseAction}><slot name="actions"></slot></footer>
      <caffold-keyboard-navigation-presentation
        ${this.keyboard.presentation()}
      ></caffold-keyboard-navigation-presentation>
    </dialog>`;
  }

  private descriptionChanged(event: Event) {
    const slot = event.currentTarget as HTMLSlotElement;
    this.described = slot.assignedElements().length > 0;
  }

  // A target the body holds is clipped to it; the buttons below are not.
  private clipTargetsToBody(scope: ActionHintScope): ActionHintScope {
    const body = this.body.value;
    if (!body) {
      return scope;
    }
    return {
      ...scope,
      targets: scope.targets.map((target) =>
        containsAcrossShadowRoots(body, target.control)
          ? { ...target, clipRoots: [...target.clipRoots, body] }
          : target,
      ),
    };
  }

  // The owner's Scroll surfaces all lie in the body.
  private clipPullToBody(pull: ScrollSurfacePull): ScrollSurfacePull {
    const body = this.body.value;
    return body
      ? { ...pull, clipRoots: [...(pull.clipRoots ?? []), body] }
      : pull;
  }

  // The owner can refuse Escape while a request is in progress.
  private cancel(event: Event) {
    event.preventDefault();
    const request = new Event("cancel", { cancelable: true });
    if (this.dispatchEvent(request)) {
      this.close();
    }
  }

  // A button with a value ends the dialog with it, as a dialog form's submit
  // button does; its own click handler can stop that.
  private chooseAction(event: MouseEvent) {
    const button = event
      .composedPath()
      .find((target) => target instanceof HTMLButtonElement);
    if (
      !button ||
      event.defaultPrevented ||
      button.disabled ||
      !button.hasAttribute("value")
    ) {
      return;
    }
    this.close(button.value);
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
    "caffold-form-dialog": CaffoldFormDialog;
  }
}
