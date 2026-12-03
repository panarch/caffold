import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { downloadUrl, readFileFacts } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import { directionalValue, message } from "#app/localization.js";
import { copy } from "./details.locale.js";
import "#app/keyboard-navigation/components/presentation.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import "#components/copy-value.js";
import type { CaffoldCopyValue } from "#components/copy-value.js";
import { formatBytes, formatModified } from "#components/dom.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import type { FileDetails } from "#components/file-viewer-presentation.js";
import { inlineIcon, warmIcons } from "#components/icons.js";

import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import detailsPopover from "#app/component-styles/details-popover.css.js";
import styles from "./details.css.js";

let fileDetailsInstanceId = 0;

/**
 * The file viewer's details button and its popover, laid out as Task details
 * is: the file's name and kind, the folder it sits in, its facts, and
 * Download for a file on disk.
 *
 * Pressing the folder's line unfolds the full paths, each with Copy; they fold
 * again when the popover closes. A size or a time the file's read did not
 * supply is looked up while the popover is open.
 */
@customElement("caffold-file-details")
export class CaffoldFileDetails extends CaffoldElement {
  @property({ attribute: false })
  accessor details: FileDetails | null = null;
  // The size of what the viewer fetched to draw a preview, for a read that
  // supplied none.
  @property({ attribute: false })
  accessor fetchedSize = "";
  @state()
  private accessor pathsOpen = false;
  @state()
  private accessor requestedFacts:
    | Awaited<ReturnType<typeof readFileFacts>>
    | "pending"
    | null = null;

  static override styles = [
    scopedStyle(compactIconButton, ".file-details-button"),
    scopedStyle(detailsPopover, ".file-details-popover"),
    styles,
  ];

  private readonly popoverId =
    `caffold-file-details-${++fileDetailsInstanceId}`;
  private readonly pathsId = `${this.popoverId}-paths`;
  private factsRequest: AbortController | null = null;
  private readonly iconsReady = () => this.requestUpdate();
  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly infoPopover = new DrawnRef<HTMLDivElement>(this);
  private readonly copies = new DrawnRefs<CaffoldCopyValue>(this);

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

  override render() {
    const details = this.details;
    if (!details) {
      return nothing;
    }
    const label = message(copy.showDetailsForName, {
      name: directionalValue(details.name),
    });
    const pathsLabel = this.pathsOpen
      ? message(copy.hidePaths)
      : message(copy.showPaths);
    return html`
      <button
        ${this.hints.button({ id: "details:open", label, role: "details" })}
        type="button"
        class="file-details-button"
        popovertarget=${this.popoverId}
        aria-label=${label}
        title=${message(copy.showDetails)}
      >${inlineIcon("Info", "", "file-details-icon")}</button>
      <div
        ${drawn(this.infoPopover)}
        ${this.keyboard.popover({
          id: "details",
          label: message(copy.fileDetails),
          sessionBound: true,
        })}
        id=${this.popoverId}
        class="file-details-popover"
        popover="auto"
        aria-label=${message(copy.fileDetails)}
        @beforetoggle=${this.toggle}
        @caffold:keyboard-session-dismiss=${this.deactivate}
      >
        <div class="file-details-head">
          <span class="file-details-name">${details.name}</span>
          ${
            details.kind
              ? html`<span class="file-details-kind">${details.kind}</span>`
              : nothing
          }
        </div>
        <div class="file-details-meta">
          <button
            ${this.hints.disclosure({
              id: "details:location",
              label: pathsLabel,
              action: ACTION_HINT_ACTION.DISCLOSURE_TOGGLE,
            })}
            type="button"
            class="file-details-location"
            aria-expanded=${this.pathsOpen ? "true" : "false"}
            aria-controls=${this.pathsId}
            title=${pathsLabel}
            @click=${this.togglePaths}
          >
            <span class="file-details-folder">${inlineIcon(
              "Folder",
              "",
              "file-details-location-icon",
            )}<span dir="auto">${details.folder}</span></span>
            <span class="file-details-chevron" aria-hidden="true">${inlineIcon(
              "ChevronDown",
              "",
              "file-details-location-icon",
            )}</span>
          </button>
          <div
            id=${this.pathsId}
            class="file-details-paths"
            ?hidden=${!this.pathsOpen}
          >
            ${details.paths.map(
              ({ name, label, path }) => html`
                <div class="file-details-path" data-file-details-path=${name}>
                  <span class="file-details-path-name">${label}</span>
                  <span class="file-details-path-value" dir="ltr">${path
                    .split("/")
                    .map((part, index) =>
                      index === 0 ? part : html`/<wbr>${part}`,
                    )}</span>
                  <caffold-copy-value
                    ${drawn(this.copies.of(name))}
                    .value=${path}
                    .label=${message(name === "path" ? copy.path : copy.repositoryPath)}
                  ></caffold-copy-value>
                </div>
              `,
            )}
          </div>
          ${
            details.facts.length > 0
              ? html`<dl class="file-details-facts">
                  ${details.facts.map(({ field, label, value }) => {
                    let shown = value;
                    if (field === "size") {
                      shown =
                        value ||
                        this.fetchedSize ||
                        this.requestedFact("size") ||
                        message(copy.unknown);
                    } else if (field === "modified") {
                      shown =
                        value ||
                        this.requestedFact("modified") ||
                        message(copy.unknown);
                    }
                    return html`<div data-file-details-fact=${field}>
                      <dt>${label}</dt>
                      <dd>${shown}</dd>
                    </div>`;
                  })}
                </dl>`
              : nothing
          }
        </div>
        ${
          details.downloadPath
            ? html`<hr class="file-details-divider">
                <a
                  ${this.hints.link({
                    id: "download",
                    label: message(copy.download),
                    action: ACTION_HINT_ACTION.LINK_OPEN,
                  })}
                  class="file-details-action"
                  href=${downloadUrl(details.downloadPath)}
                  download=${details.name}
                >
                  <span class="file-details-action-icon" aria-hidden="true">${inlineIcon(
                    "Download",
                    "",
                    "file-details-action-svg",
                  )}</span>
                  <span class="file-details-action-label">${message(copy.download)}</span>
                  <span class="file-details-action-description"
                    >${message(copy.savesFileDevice)}</span
                  >
                </a>`
            : nothing
        }
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </div>
    `;
  }

  // Closed, it folds its paths and forgets the facts it looked up.
  deactivate() {
    const popover = this.infoPopover.value;
    if (!popover?.matches(":popover-open")) {
      return;
    }
    try {
      popover.hidePopover();
    } catch {
      // A parent transition may already have detached the viewer.
    }
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  keyboardNavigationContexts({ scopeId = "" }: { scopeId?: string } = {}) {
    return this.keyboard.contexts({
      scopeId,
      actionHints: (pull) =>
        mergeActionHintScopes(
          this.hints.scope(pull),
          ...(this.details?.paths ?? []).map(({ name }) =>
            this.copies.get(name)?.actionHintScope({
              ...pull,
              scopeId: `${pull.scopeId}:${name}`,
            }),
          ),
        ),
    });
  }

  private togglePaths() {
    this.pathsOpen = !this.pathsOpen;
  }

  private async toggle(event: ToggleEvent) {
    returnPopoverFocus(event);
    if (event.newState === "closed") {
      this.pathsOpen = false;
      this.cancelFactsRequest();
      return;
    }
    const details = this.details;
    const unread = (field: string) =>
      details?.facts.some((fact) => fact.field === field && !fact.value);
    if (
      !details?.downloadPath ||
      !((unread("size") && !this.fetchedSize) || unread("modified"))
    ) {
      return;
    }
    const request = new AbortController();
    this.factsRequest = request;
    this.requestedFacts = "pending";
    const facts = await readFileFacts(
      details.downloadPath,
      request.signal,
    ).catch(() => ({ size: null, modifiedMs: null }));
    if (!request.signal.aborted) {
      this.requestedFacts = facts;
      this.factsRequest = null;
    }
  }

  private requestedFact(field: "size" | "modified") {
    const facts = this.requestedFacts;
    if (facts === null) return "";
    if (facts === "pending") return message(copy.loading);
    const value =
      field === "size"
        ? formatBytes(facts.size)
        : formatModified(facts.modifiedMs);
    return value || message(copy.unknown);
  }

  private cancelFactsRequest() {
    this.factsRequest?.abort();
    this.factsRequest = null;
    this.requestedFacts = null;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-file-details": CaffoldFileDetails;
  }
}
