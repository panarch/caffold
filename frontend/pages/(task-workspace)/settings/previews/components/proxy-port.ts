import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { updateServerSettings } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  displayFailure,
  isolateText,
  localizedError,
  message,
} from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { inlineIcon } from "#components/icons.js";
import "../../components/action-card.js";
import "../../components/alert.js";
import { copy } from "./proxy-port.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./proxy-port.css.js";

export interface PreviewProxyPortSaved {
  port: number | null;
}

/**
 * The external port where the person's own HTTPS proxy serves web previews.
 * The page gives the saved port; this card changes it on the server and
 * reports what the server saved.
 */
@customElement("caffold-settings-preview-proxy-port")
export class CaffoldSettingsPreviewProxyPort extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    styles,
  ];

  @property({ attribute: false }) accessor port: number | null = null;

  // The port as typed and not yet saved. While there is none, the field shows
  // the saved port.
  @state() private accessor draft: string | null = null;
  @state() private accessor request: AbortController | undefined;
  @state() private accessor failure: Pick<Error, "message"> | null = null;

  private readonly confirm = new DrawnRef<CaffoldFormDialog>(this);
  private readonly hints = new ActionHints(this);
  private readonly confirmHints = new ActionHints(this);

  override disconnectedCallback() {
    this.deactivate();
    super.disconnectedCallback();
  }

  deactivate() {
    this.request?.abort();
    this.request = undefined;
    this.draft = null;
    this.failure = null;
    this.confirm.value?.close(undefined, { focusOpener: false });
  }

  actionHintScope(pull: ActionHintPull) {
    return this.hints.scope(pull);
  }

  keyboardNavigationContexts() {
    return (
      this.confirm.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.confirmHints.scope(pull),
      }) ?? []
    );
  }

  override render() {
    const saved = String(this.port ?? "");
    const typed = this.draft ?? saved;
    const changed = typed.trim() !== saved;
    const busy = Boolean(this.request);

    const heading = message(copy.heading);
    const save = message(copy.save);
    const removeTitle = message(copy.removeTitle);

    return html`
      <section aria-label=${heading}>
        <caffold-settings-action-card
          .heading=${heading}
          .rows=${exampleRows(typed)}
        >
          <p id="when">${message(copy.when)}</p>
          <p id="skip">${message(copy.skip)}</p>
          <caffold-settings-alert ?hidden=${!this.failure}>${this.failure?.message}</caffold-settings-alert>
          <form novalidate @submit=${this.submit}>
            <input
              ${this.hints.textbox({
                id: "port",
                label: heading,
                action: ACTION_HINT_ACTION.CONTROL_TEXTBOX_FOCUS,
              })}
              aria-label=${heading}
              aria-describedby="when skip"
              name="port"
              dir=${typed ? "ltr" : nothing}
              inputmode="numeric"
              autocomplete="off"
              placeholder=${message(copy.unset)}
              .value=${live(typed)}
              ?disabled=${busy}
              @input=${(event: Event) => {
                this.draft = (event.target as HTMLInputElement).value;
                this.failure = null;
              }}
            >
            <div class="actions">
              <button
                ${this.hints.button({
                  id: "save",
                  label: save,
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                type="submit"
                class="settings-button"
                ?disabled=${busy || !changed}
              >${inlineIcon("Save", "", "settings-button-icon")}${save}</button>
              <button
                ${this.hints.button({
                  id: "delete",
                  label: removeTitle,
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                type="button"
                class="settings-button"
                aria-label=${removeTitle}
                title=${removeTitle}
                ?hidden=${!saved}
                ?disabled=${busy}
                @click=${(event: Event) => {
                  this.askRemoval(event.currentTarget as HTMLElement);
                }}
              >${inlineIcon("Trash2", "", "settings-button-icon")}${message(copy.remove)}</button>
            </div>
          </form>
        </caffold-settings-action-card>
      </section>
      ${this.confirmation(busy)}
    `;
  }

  private confirmation(busy: boolean) {
    const cancel = message(copy.cancel);
    const remove = message(copy.remove);

    return html`
      <caffold-form-dialog
        danger
        ${drawn(this.confirm)}
        .keyboardId=${"remove-preview-proxy-port"}
        .busy=${busy}
        .heading=${message(copy.removeTitle)}
        @cancel=${(event: Event) => {
          if (busy) event.preventDefault();
        }}
      >
        <p slot="description">${message(copy.removeWarning)}</p>
        <button
          ${this.confirmHints.button({
            id: "cancel",
            label: cancel,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          type="button"
          class="settings-button"
          value="cancel"
          ?disabled=${busy}
        >${inlineIcon("X", "", "settings-button-icon")}${cancel}</button>
        <button
          ${this.confirmHints.button({
            id: "delete",
            label: remove,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          type="button"
          class="settings-button"
          data-emphasis="danger"
          ?disabled=${busy}
          @click=${() => this.save(null)}
        >${inlineIcon("Trash2", "", "settings-button-icon")}${remove}</button>
      </caffold-form-dialog>
    `;
  }

  private submit(event: SubmitEvent) {
    event.preventDefault();
    const typed = (this.draft ?? "").trim();
    const port = validPort(typed);

    if (port !== null) {
      void this.save(port);
    } else if (typed) {
      this.failure = localizedError(copy.invalid);
    } else {
      this.askRemoval(event.submitter);
    }
  }

  private askRemoval(opener: HTMLElement | null) {
    this.failure = null;
    this.confirm.value?.show({ opener });
  }

  // Saving the same port twice changes nothing, so a save whose answer was
  // lost is only pressed again.
  private async save(port: number | null) {
    const request = new AbortController();
    this.request = request;
    this.failure = null;

    let saved: PreviewProxyPortSaved | undefined;
    try {
      const settings = await updateServerSettings({ previewProxyPort: port });
      saved = { port: settings.previewProxyPort };
    } catch (error) {
      if (request.signal.aborted) return;
      this.failure = displayFailure(error, copy.notSaved);
    }
    if (request.signal.aborted) return;

    // The button that opened the dialog must be enabled to take focus back.
    this.request = undefined;
    this.performUpdate();
    this.confirm.value?.close(undefined, { focusOpener: !saved });
    if (!saved) return;

    this.draft = null;
    this.dispatchEvent(
      new CustomEvent<PreviewProxyPortSaved>(
        "caffold:preview-proxy-port-saved",
        { detail: saved },
      ),
    );
  }
}

// What the port changes, on an example domain: the typed port, or 9443.
function exampleRows(typed: string) {
  const app = "https://caffold.example.com";
  const port = validPort(typed.trim()) ?? 9443;

  return [
    {
      key: "app",
      label: message(copy.appExample),
      value: isolateText(app, "ltr"),
    },
    {
      key: "preview",
      label: message(copy.previewExample),
      value: isolateText(`${app}:${port}`, "ltr"),
    },
  ];
}

function validPort(typed: string) {
  const port = /^[0-9]+$/.test(typed) ? Number(typed) : 0;
  return port >= 1 && port <= 65535 ? port : null;
}

declare global {
  interface HTMLElementEventMap {
    "caffold:preview-proxy-port-saved": CustomEvent<PreviewProxyPortSaved>;
  }

  interface HTMLElementTagNameMap {
    "caffold-settings-preview-proxy-port": CaffoldSettingsPreviewProxyPort;
  }
}
