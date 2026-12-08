import { html } from "lit";
import { customElement } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { readFile } from "#app/api.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { emptyScrollSurfaceScope } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy } from "./document-dialog.locale.js";
import "#components/loading-text.js";
import "#components/markdown-preview.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { CaffoldMarkdownPreview } from "#components/markdown-preview.js";
import "#tasks/components/content-dialog.js";
import type { CaffoldTaskContentDialog } from "#tasks/components/content-dialog.js";
import type { CurrentPlanDocument } from "../model.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./document-dialog.css.js";

// What the Current Plan asks the dialog to show. `rootPath` is the Task root
// that an image address starting with "/" is read from.
export interface PlanDocumentRequest {
  label?: string;
  document?: Partial<CurrentPlanDocument> | null;
  displayPath?: string;
  rootPath?: string;
  opener?: Element | null;
}

interface OpenDocument {
  label: string;
  path: string;
  displayPath: string;
  rootPath: string;
}

// A first read has nothing to show yet, so its phrase takes the document's
// place; a refresh keeps the document shown under its status.
type ReadPhase = "idle" | "loading" | "refreshing" | "failed" | "shown";

/**
 * One of a Task's plan files, read and drawn as Markdown over the Task screen.
 * It reads the file again when the Current Plan reports that it changed.
 */
@customElement("caffold-current-plan-document-dialog")
export class CaffoldCurrentPlanDocumentDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".current-plan-document-retry"),
    scopedStyle(actionIcon, ".current-plan-document-retry-icon"),
    styles,
  ];

  private requestId = 0;
  private requestController: AbortController | null = null;
  private current: OpenDocument | null = null;
  private phase: ReadPhase = "idle";
  private previewShown = false;
  private failure = "";
  private readonly iconsReady = () => this.requestUpdate();
  private readonly hints = new ActionHints(this);
  private readonly content = new DrawnRef<CaffoldTaskContentDialog>(this);
  private readonly preview = new DrawnRef<CaffoldMarkdownPreview>(this);

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
    this.deactivate();
  }

  openDocument({
    label,
    document,
    displayPath,
    rootPath,
    opener,
  }: PlanDocumentRequest = {}) {
    const path = `${document?.path ?? ""}`.trim();
    if (!path) {
      return false;
    }
    this.current = {
      label:
        `${label ?? document?.name ?? message(copy.document)}`.trim() ||
        message(copy.document),
      path,
      displayPath: `${displayPath ?? ""}`.trim() || path,
      rootPath: `${rootPath ?? ""}`.trim(),
    };
    this.show("loading");
    this.content.value?.show({ opener });
    void this.loadCurrent();
    return true;
  }

  refreshOpenDocument() {
    if (!this.content.value?.open || !this.current) {
      return;
    }
    void this.loadCurrent({ preserveScroll: true });
  }

  // Closes without taking the focus back. An open document keeps what it
  // shows while it leaves and lets go of it once closed.
  deactivate() {
    const content = this.content.value;
    if (content?.open) {
      content.close("deactivate", { focusOpener: false });
      return;
    }
    this.handleClose();
  }

  keyboardNavigationContexts() {
    const label = this.current?.label ?? message(copy.document);
    return (
      this.content.value?.keyboardNavigationContexts({
        actionHints: (pull) =>
          mergeActionHintScopes(
            this.hints.scope(pull),
            this.preview.value?.actionHintScope({
              ...pull,
              scopeId: `${pull.scopeId}:preview`,
              actions: { link: ACTION_HINT_ACTION.LINK_OPEN },
            }),
          ),
        scroll: (pull) =>
          this.preview.value?.scrollSurfaceScope({
            ...pull,
            scopeId: `${pull.scopeId}:preview`,
            label: message(copy.labelDocument, { label }),
          }) ?? emptyScrollSurfaceScope(),
      }) ?? []
    );
  }

  override render() {
    const current = this.current;
    const phase = this.phase;
    return html`<caffold-task-content-dialog
      ${drawn(this.content)}
      .heading=${current?.label ?? message(copy.plan)}
      .subheading=${current?.displayPath ?? ""}
      .subheadingTitle=${current?.path ?? ""}
      .closeLabel=${message(copy.closeDocument)}
      .keyboardId=${
        current
          ? `current-plan-document:${current.path}`
          : "current-plan-document"
      }
      @close=${this.handleClose}
    >
      <div class="current-plan-document-body">
        <p
          class="current-plan-document-status"
          role="status"
          data-current-plan-dialog-status
          ?hidden=${phase !== "refreshing"}
        >
          ${message(copy.refreshingDocument)}
        </p>
        <caffold-loading-text
          class="current-plan-document-loading"
          data-current-plan-dialog-loading
          ?hidden=${phase !== "loading"}
        >${message(copy.loadingDocument)}</caffold-loading-text>
        <div
          class="current-plan-document-error"
          role="alert"
          data-current-plan-dialog-error
          ?hidden=${phase !== "failed"}
        >
          <p data-current-plan-dialog-error-message>${this.failure}</p>
          <button
            ${this.hints.button({
              id: "retry",
              label: message(copy.retry),
              action: ACTION_HINT_ACTION.DIALOG_BUTTON,
            })}
            type="button"
            class="current-plan-document-retry"
            data-current-plan-dialog-action="retry"
            @click=${this.retry}
          >${inlineIcon("RefreshCw", "", "current-plan-document-retry-icon")}${message(copy.retry)}</button>
        </div>
        <caffold-markdown-preview
          ${drawn(this.preview)}
          ?hidden=${!this.previewShown}
        ></caffold-markdown-preview>
      </div>
    </caffold-task-content-dialog>`;
  }

  private async loadCurrent({ preserveScroll = false } = {}) {
    const current = this.current;
    if (!current) {
      return;
    }
    const requestId = ++this.requestId;
    this.requestController?.abort();
    const controller = new AbortController();
    this.requestController = controller;
    const scroll = preserveScroll
      ? (this.preview.value?.getScrollState() ?? null)
      : null;
    this.show(preserveScroll ? "refreshing" : "loading");
    try {
      const file = await readFile(current.path, { signal: controller.signal });
      if (!this.acceptRequest(requestId, current.path)) {
        return;
      }
      this.requestController = null;
      this.show("shown");
      this.preview.value?.setMarkdown(file.content, {
        scroll,
        images: {
          folder: current.path.split("/").slice(0, -1).join("/"),
          root: current.rootPath,
        },
      });
    } catch (error) {
      if (
        !this.acceptRequest(requestId, current.path) ||
        (error as Error | null)?.name === "AbortError"
      ) {
        return;
      }
      this.requestController = null;
      this.failure = (error as Error | null)?.message ?? `${error}`;
      this.show("failed", { keepPreview: preserveScroll });
    }
  }

  // The preview shows once a read succeeds; a first read and its failure
  // hide it, while a refresh and its failure keep whatever it shows.
  private show(
    phase: ReadPhase,
    { keepPreview = phase === "refreshing" } = {},
  ) {
    this.phase = phase;
    if (phase === "shown") {
      this.previewShown = true;
    } else if (!keepPreview) {
      this.previewShown = false;
    }
    this.requestUpdate();
    this.performUpdate();
  }

  private acceptRequest(requestId: number, path: string) {
    return (
      requestId === this.requestId &&
      this.current?.path === path &&
      Boolean(this.content.value?.open)
    );
  }

  private retry() {
    void this.loadCurrent({ preserveScroll: true });
  }

  private handleClose() {
    this.requestId += 1;
    this.requestController?.abort();
    this.requestController = null;
    this.preview.value?.releaseImages();
    this.current = null;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-current-plan-document-dialog": CaffoldCurrentPlanDocumentDialog;
  }
}
