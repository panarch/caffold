import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type BrowserInputRequest,
  submitBrowserInput,
} from "#app/api/browser-use.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import type { CaffoldCopyValue } from "#components/copy-value.js";
import "#components/copy-value.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "./browser-view/components/password-dialog.js";
import type { CaffoldBrowserPasswordDialog } from "./browser-view/components/password-dialog.js";
import { copy, result } from "./browser-view.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./browser-view.css.js";

type Frame =
  | {
      kind: "frame";
      origin: string;
      data: string;
      request: BrowserInputRequest | null;
    }
  | { kind: "waiting"; dialog: string; request: null }
  | { kind: "empty" | "ended"; request: BrowserInputRequest | null };

type StreamPhase =
  | "closed"
  | "connecting"
  | "watching"
  | "waiting"
  | "empty"
  | "ended"
  | "disconnected";

const streamEdges: Record<StreamPhase, readonly StreamPhase[]> = {
  closed: ["connecting"],
  connecting: [
    "watching",
    "waiting",
    "empty",
    "ended",
    "disconnected",
    "closed",
  ],
  watching: ["waiting", "empty", "ended", "disconnected", "closed"],
  waiting: ["watching", "empty", "ended", "disconnected", "closed"],
  empty: ["watching", "waiting", "disconnected", "closed"],
  ended: ["closed"],
  disconnected: ["closed"],
};

// Frames carry pixels and request status. The only site input is the person's
// explicit submission of the form for an identified request.
@customElement("caffold-browser-view")
export class CaffoldBrowserView extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".action"),
    scopedStyle(compactButton, ".icon-button"),
    scopedStyle(actionIcon, ".icon"),
    styles,
  ];

  @state() private accessor phase: StreamPhase = "closed";
  @state() private accessor frame = "";
  @state() private accessor origin = "";
  @state() private accessor dialog = "";
  @state() private accessor request: BrowserInputRequest | null = null;
  @state() private accessor submitting = false;
  @state() private accessor submissionUnconfirmed = false;

  private taskId = "";
  private requestId = "";
  private socket: WebSocket | null = null;
  private lastOpenedRequestId = "";

  private readonly passwordDialog = new DrawnRef<CaffoldBrowserPasswordDialog>(
    this,
  );
  private readonly addressCopy = new DrawnRef<CaffoldCopyValue>(this);
  private readonly passwordButton = new DrawnRef<HTMLButtonElement>(this);
  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);

  set session({ taskId, request = "" }: { taskId: string; request?: string }) {
    if (taskId === this.taskId && request === this.requestId) return;

    this.taskId = taskId;
    this.requestId = request;
    this.lastOpenedRequestId = "";
    if (this.isConnected) this.connect();
  }

  override connectedCallback() {
    super.connectedCallback();
    this.ownerDocument.addEventListener(
      "visibilitychange",
      this.visibilityChanged,
    );
    this.connect();
  }

  override disconnectedCallback() {
    this.ownerDocument.removeEventListener(
      "visibilitychange",
      this.visibilityChanged,
    );
    this.disconnect();
    super.disconnectedCallback();
  }

  override render() {
    const request = this.request;
    const canEnter = this.phase === "watching" && request?.status === "pending";
    const enterPassword = message(copy.enter);

    return html`
      <header>
        <div class="heading">
          ${inlineIcon("Globe", "", "icon")}
          <h2>${message(copy.view)}</h2>
        </div>
        ${this.renderAddress()}
        <div class="actions">
          ${
            canEnter
              ? html`
                  <button
                    type="button"
                    class="icon-button password"
                    ${drawn(this.passwordButton)}
                    ${this.action("password", enterPassword)}
                    aria-label=${enterPassword}
                    title=${enterPassword}
                    @click=${this.openForm}
                  >${inlineIcon("Lock", "", "icon")}</button>`
              : nothing
          }
          <button
            type="button"
            class="icon-button close"
            aria-label=${message(copy.close)}
            title=${message(copy.close)}
            ${this.action("close", message(copy.close))}
            @click=${this.leave}
          >${inlineIcon("X", "", "icon")}</button>
        </div>
      </header>

      <main>
        ${this.frame ? html`<img alt=${message(copy.view)} draggable="false" src=${this.frame}>` : nothing}
        ${this.renderStatus()}
      </main>

      <caffold-browser-password-dialog
        ${drawn(this.passwordDialog)}
        .heading=${enterPassword}
        .origin=${request?.origin ?? ""}
        .keypad=${request?.keypad ?? false}
        .busy=${this.submitting}
        .unconfirmed=${this.submissionUnconfirmed}
        @caffold:browser-password-submit=${this.submit}
      ></caffold-browser-password-dialog>
    `;
  }

  private renderAddress() {
    if (this.phase === "empty") return nothing;

    const origin = this.frame && this.origin !== "null" ? this.origin : "";
    const label = message(copy.address);
    return html`
      <div class="address" role="group" aria-label=${label}>
        <span
          class="origin"
          dir="ltr"
          ${this.surfaces.surface({
            id: "address",
            axes: ["horizontal"],
            when: Boolean(origin),
          })}
        >${origin}</span>
        ${
          origin
            ? html`
              <caffold-copy-value
                ${drawn(this.addressCopy)}
                .value=${origin}
                .label=${label}
              ></caffold-copy-value>`
            : nothing
        }
      </div>
    `;
  }

  private renderStatus() {
    const request = this.request;
    let status = "";
    if (
      request &&
      request.status !== "pending" &&
      request.status !== "applying"
    ) {
      status = message(result[request.status]);
    } else if (this.phase === "connecting") {
      status = message(copy.connecting);
    } else if (this.phase === "waiting") {
      status = message(copy.dialogOpen);
    } else if (this.phase === "empty") {
      status = message(copy.noOpenTab);
    } else if (this.phase === "ended" && this.requestId && !request) {
      status = message(result.expired);
    } else if (this.phase === "ended" || this.phase === "disconnected") {
      status = message(copy.ended);
    }
    if (!status) return nothing;

    const delivery = request?.delivery?.state;
    return html`
      <div class="status" role="status">
        ${status}
        ${this.phase === "waiting" && this.dialog ? html`<div class="dialog" dir="auto">${this.dialog}</div>` : nothing}
        ${delivery === "unconfirmed" ? html`<div>${message(copy.unconfirmed)}</div>` : nothing}
        ${delivery === "rejected" ? html`<div>${message(copy.deliveryRejected)}</div>` : nothing}
        ${
          this.phase === "disconnected"
            ? html`
                <button
                  class="action"
                  type="button"
                  ${this.action("retry", message(copy.retry))}
                  @click=${this.connect}
                >${inlineIcon("RefreshCw", "", "icon")}${message(copy.retry)}</button>`
            : nothing
        }
      </div>`;
  }

  actionHintScope({ scopeId = "task-browser", ...pull }: ActionHintPull = {}) {
    return mergeActionHintScopes(
      this.hints.scope({ ...pull, scopeId }),
      this.addressCopy.value?.actionHintScope({ ...pull, scopeId }),
    );
  }

  scrollSurfaceScope() {
    return this.surfaces.scope({
      scopeId: `task-browser:${this.taskId}`,
      label: message(copy.address),
      clipRoots: [this],
    });
  }

  keyboardNavigationContexts() {
    return this.passwordDialog.value?.keyboardNavigationContexts() ?? [];
  }

  private action(id: string, label: string) {
    return this.hints.button({
      id,
      label,
      action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
    });
  }

  private readonly visibilityChanged = () => {
    if (this.ownerDocument.hidden) {
      this.disconnect();
    } else {
      this.connect();
    }
  };

  private enter(next: StreamPhase) {
    if (this.phase !== next && streamEdges[this.phase].includes(next)) {
      this.phase = next;
    }
  }

  private disconnect() {
    this.enter("closed");
    this.socket?.close();
    this.socket = null;
    this.frame = "";
    this.passwordDialog.value?.close({ focusOpener: false });
  }

  private connect() {
    this.disconnect();
    if (!this.taskId || !this.isConnected || this.ownerDocument.hidden) {
      return;
    }

    this.enter("connecting");
    this.origin = "";
    this.request = null;
    this.submitting = false;
    this.submissionUnconfirmed = false;

    const url = new URL(
      `/api/tasks/${encodeURIComponent(this.taskId)}/browser/stream`,
      location.href,
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (this.requestId) url.searchParams.set("request", this.requestId);
    const socket = new WebSocket(url);
    this.socket = socket;

    socket.onmessage = (event) => {
      if (socket !== this.socket) return;

      const frame: Frame = JSON.parse(event.data);
      if (frame.kind !== "frame") {
        if (frame.kind === "waiting") {
          this.dialog = frame.dialog;
        } else {
          this.frame = "";
        }
        this.enter(frame.kind);
        this.updateRequest(frame.request);
        this.passwordDialog.value?.close();
        return;
      }

      this.enter("watching");
      this.frame = `data:image/jpeg;base64,${frame.data}`;
      this.origin = frame.origin;
      this.updateRequest(frame.request);
    };

    socket.onclose = () => {
      if (socket !== this.socket) return;
      this.frame = "";
      this.enter("disconnected");
      this.passwordDialog.value?.close();
    };
  }

  private updateRequest(request: BrowserInputRequest | null) {
    const current = this.request;
    if (
      current &&
      request?.id === current.id &&
      !advancesRequest(current, request)
    ) {
      return;
    }

    // The unpinned watch moves on with the CLI. A pending form cannot follow
    // it to a different site or tab.
    if (request?.id !== current?.id) {
      this.passwordDialog.value?.close({ focusOpener: false });
      this.submitting = false;
      this.submissionUnconfirmed = false;
    }

    this.request = request;

    // Only an input link opens the form. A viewer may be writing a prompt.
    if (
      request?.status === "pending" &&
      request.id === this.requestId &&
      this.phase === "watching" &&
      this.lastOpenedRequestId !== request.id
    ) {
      this.lastOpenedRequestId = request.id;
      void this.updateComplete.then(() => {
        if (this.request?.id === request.id && this.phase === "watching") {
          this.openForm();
        }
      });
    } else if (request?.status !== "pending") {
      this.passwordDialog.value?.close();
    }

    // Follow the agent past the login document only for a request opened
    // here. Revisiting a completed link still shows its original result.
    if (
      request?.status === "applied" &&
      request.delivery.state === "accepted" &&
      request.id === this.requestId &&
      request.id === this.lastOpenedRequestId
    ) {
      this.dispatchEvent(
        new CustomEvent("caffold:browser-request-accepted", {
          detail: { taskId: this.taskId, requestId: request.id },
        }),
      );
    }
  }

  private openForm() {
    if (this.request?.status === "pending") {
      this.passwordDialog.value?.show(this.passwordButton.value);
    }
  }

  private async submit() {
    const request = this.request;
    if (
      this.phase !== "watching" ||
      request?.status !== "pending" ||
      this.submitting ||
      this.submissionUnconfirmed
    ) {
      return;
    }

    const password = this.passwordDialog.value?.takePassword();
    if (!password) return;

    const socket = this.socket;
    const stillWatching = () =>
      this.socket === socket &&
      this.phase === "watching" &&
      this.request?.id === request.id;
    this.submitting = true;

    try {
      const info = await submitBrowserInput(this.taskId, request.id, password);
      if (stillWatching()) this.updateRequest(info);
    } catch {
      if (stillWatching() && this.request?.status === "pending") {
        this.submissionUnconfirmed = true;
      }
    } finally {
      if (stillWatching()) this.submitting = false;
    }
  }

  private leave() {
    this.dispatchEvent(
      new CustomEvent("caffold:browser-leave", {
        bubbles: true,
        composed: true,
      }),
    );
  }
}

// POST and the stream can arrive in either order. Once the host reports an
// outcome, only its outstanding delivery receipt can advance the same request.
function advancesRequest(
  current: BrowserInputRequest,
  next: BrowserInputRequest,
) {
  switch (current.status) {
    case "pending":
      return next.status !== "pending";
    case "applying":
      return next.status !== "pending" && next.status !== "applying";
    default:
      return (
        next.status === current.status &&
        current.delivery.state === "pending" &&
        next.delivery.state !== "pending"
      );
  }
}

declare global {
  interface HTMLElementEventMap {
    "caffold:browser-request-accepted": CustomEvent<{
      taskId: string;
      requestId: string;
    }>;
  }

  interface HTMLElementTagNameMap {
    "caffold-browser-view": CaffoldBrowserView;
  }
}
