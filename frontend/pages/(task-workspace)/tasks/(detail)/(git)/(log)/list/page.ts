import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { GitLog } from "#app/api.js";
import { directionalValue, message } from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy } from "./page.locale.js";
import "#components/loading-text.js";
import "#components/pagination.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import type { ChangePageDetail } from "#components/pagination/components/button.js";
import type { CaffoldPagination } from "#components/pagination.js";
import type { FetchState } from "../layout.js";

import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./page.css.js";

// What the list's header names besides its title.
export interface LogListHeader {
  branch: string;
  relationship: string;
  count: string;
  fetchState: FetchState;
}

export interface OpenGitCommitDetail {
  sha: string;
}

export interface ChangeLogPageDetail {
  page: number;
}

type LogState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; log: GitLog }
  | { status: "error"; error: Error };

@customElement("caffold-git-log-list-page")
export class CaffoldGitLogListPage extends CaffoldElement {
  @state()
  private accessor state: LogState = { status: "idle" };
  @state()
  private accessor expandedShas: ReadonlySet<string> = new Set();
  @state()
  private accessor header: LogListHeader = {
    branch: "",
    relationship: "",
    count: "",
    fetchState: { status: "idle" },
  };

  static override styles = [
    scopedStyle(compactIconButton, ".log-fetch-button"),
    scopedStyle(busySpin, ".log-fetch-button.is-fetching > .log-fetch-icon"),
    styles,
  ];

  // A new log starts at its top; a refreshed one keeps its place.
  private scrollToTop = false;
  private readonly iconsReady = () => this.requestUpdate();
  private readonly list = new DrawnRef<HTMLOListElement>(this);
  private readonly pagination = new DrawnRef<CaffoldPagination>(this);
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this],
  });
  private readonly surfaces = new ScrollSurfaces(this);

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
  }

  override render() {
    const state = this.state;
    const header = this.header;
    const fetching = header.fetchState.status === "fetching";
    const fetchTitle = fetchActionTitle(header.fetchState);
    const fetchClass = [
      "log-fetch-button",
      fetching ? "is-fetching" : "",
      header.fetchState.status === "error" ? "is-error" : "",
    ]
      .filter(Boolean)
      .join(" ");
    let panelClass = "log-list-panel";
    let content: TemplateResult = html`<ol class="log-list"></ol>`;
    let pagination: TemplateResult | typeof nothing = nothing;
    if (state.status === "loading") {
      content = html`<p class="surface-message">
        <caffold-loading-text>${message(copy.loadingLog)}</caffold-loading-text>
      </p>`;
    } else if (state.status === "error") {
      panelClass = "log-list-panel error-panel";
      content = html`<p class="surface-message">${state.error.message}</p>`;
    } else if (state.status === "ready" && !state.log.commits.length) {
      content = html`<p class="surface-message">${message(copy.noCommits)}</p>`;
    } else if (state.status === "ready") {
      content = html`<ol
        ${drawn(this.list)}
        ${this.surfaces.surface({
          id: "scroll",
          clipRoots: () => [this, this.list.value],
        })}
        class="log-list"
      >${repeat(
        state.log.commits,
        (commit) => commit.sha,
        (commit) => {
          const body = commit.body?.trim() ?? "";
          const expanded = body.length > 0 && this.expandedShas.has(commit.sha);
          const author = commit.authorName || commit.authorEmail || "";
          const meta = [
            commit.shortSha,
            author,
            formatDate(commit.authorTimeMs),
          ]
            .filter(Boolean)
            .join(" ");
          const verb = expanded ? message(copy.collapse) : message(copy.expand);
          const openLabel = message(copy.openCommitDiffForShortSha, {
            shortSha: directionalValue(commit.shortSha, "ltr"),
          });
          const summary = html`
            <span class="log-subject">${commit.subject || message(copy.noSubject)}</span>
            <span class="log-meta">${meta}</span>
          `;
          return html`
            <li class="log-entry" data-commit-sha=${commit.sha}>
              ${
                body
                  ? html`<button
                      ${this.hints.disclosure({
                        id: `commit-body:${encodeURIComponent(commit.sha)}`,
                        label: message(copy.verbCommitBodyForShortSha, {
                          verb,
                          shortSha: directionalValue(commit.shortSha, "ltr"),
                        }),
                        action: ACTION_HINT_ACTION.DISCLOSURE_TOGGLE,
                        clipRoots: () => [this.list.value],
                      })}
                      type="button"
                      class="log-summary log-summary-toggle"
                      data-action="toggle-commit-body"
                      data-commit-sha=${commit.sha}
                      aria-expanded=${expanded ? "true" : "false"}
                      aria-label=${message(copy.verbCommitBodyForShortSha, { verb, shortSha: directionalValue(commit.shortSha, "ltr") })}
                      title=${commit.subject}
                      @click=${() => this.toggleCommitBody(commit.sha)}
                    >${summary}</button>`
                  : html`<div class="log-summary" title=${commit.subject}>
                      ${summary}
                    </div>`
              }
              <button
                ${this.hints.button({
                  id: `commit:${encodeURIComponent(commit.sha)}`,
                  label: `${openLabel} ${commit.subject}`,
                  action: ACTION_HINT_ACTION.COMMIT_OPEN,
                  clipRoots: () => [this.list.value],
                })}
                type="button"
                class="log-review-button"
                data-action="open-commit"
                data-commit-sha=${commit.sha}
                aria-label=${`${openLabel} ${commit.subject}`}
                title=${openLabel}
                @click=${() => this.openCommit(commit.sha)}
              >
                ${inlineIcon("FileDiff", message(copy.diff), "log-review-icon")}
                <span class="log-review-label">${message(copy.diff)}</span>
              </button>
              ${expanded ? html`<p class="log-body">${body}</p>` : nothing}
            </li>
          `;
        },
      )}</ol>`;
    }
    if (state.status === "ready" && state.log.totalPages > 1) {
      pagination = html`<caffold-pagination
        ${drawn(this.pagination)}
        aria-label=${message(copy.logPagination)}
        page=${state.log.page}
        total-pages=${state.log.totalPages}
        ?has-previous=${state.log.hasPrevious}
        ?has-next=${state.log.hasNext}
        first-label=${message(copy.newestPage)}
        previous-label=${message(copy.newerPage)}
        next-label=${message(copy.olderPage)}
        last-label=${message(copy.oldestPage)}
        @caffold:change-page=${this.changePage}
      ></caffold-pagination>`;
    }
    return html`
      <section
        class=${panelClass}
        aria-busy=${state.status === "loading" ? "true" : nothing}
      >
        <header>
          <div class="log-list-primary">
            <h2>${message(copy.log)}</h2>
            <span
              class="log-list-branch"
              title=${header.branch || nothing}
              ?hidden=${!header.branch}
            >${header.branch}</span>
          </div>
          <div class="log-list-secondary">
            <span class="log-list-count" ?hidden=${!header.count}
              >${header.count}</span
            >
            <span
              class="log-list-relationship"
              title=${header.relationship || nothing}
              ?hidden=${!header.relationship}
            >${header.relationship}</span>
          </div>
          <button
            ${this.hints.button({
              id: "fetch",
              label: fetchTitle,
              action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            })}
            type="button"
            class=${fetchClass}
            aria-label=${fetchTitle}
            title=${fetchTitle}
            ?disabled=${fetching}
            @click=${this.requestFetch}
          >${inlineIcon("RefreshCw", message(copy.fetchRemote), "log-fetch-icon")}</button>
        </header>
        ${content}
        ${pagination}
      </section>
    `;
  }

  override updated(changed: PropertyValues) {
    if (!changed.has("state") || !this.scrollToTop) {
      return;
    }
    this.scrollToTop = false;
    const scroller = this.list.value;
    if (scroller) {
      scroller.scrollTop = 0;
      scroller.scrollLeft = 0;
    }
  }

  setLoading() {
    this.state = { status: "loading" };
  }

  setLog(log: GitLog) {
    this.expandedShas = new Set();
    this.scrollToTop = true;
    this.state = { status: "ready", log };
  }

  updateLog(log: GitLog) {
    const shas = new Set(log.commits.map((commit) => commit.sha));
    this.expandedShas = new Set(
      [...this.expandedShas].filter((sha) => shas.has(sha)),
    );
    this.state = { status: "ready", log };
  }

  setError(error: Error) {
    this.state = { status: "error", error };
  }

  setHeader(header: LogListHeader) {
    this.header = header;
  }

  reset() {
    this.expandedShas = new Set();
    this.state = { status: "idle" };
  }

  actionHintScope({
    scopeId = "git:log",
    clipRoots = [],
    ...pull
  }: ActionHintPull = {}) {
    const own = this.hints.scope({ ...pull, scopeId, clipRoots });
    return mergeActionHintScopes(
      own,
      this.pagination.value?.actionHintScope({
        scopeId: `${scopeId}:pagination`,
        actionId: ACTION_HINT_ACTION.PAGE,
        clipRoots: [this, ...clipRoots],
      }),
    );
  }

  scrollSurfaceScope({
    scopeId = "git:log",
    label = message(copy.gitLog),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  private changePage(event: CustomEvent<ChangePageDetail>) {
    event.stopPropagation();
    const page = Number.parseInt(`${event.detail.page ?? ""}`, 10);
    if (!Number.isFinite(page) || page < 1) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<ChangeLogPageDetail>("caffold:change-log-page", {
        bubbles: true,
        composed: true,
        detail: { page },
      }),
    );
  }

  private requestFetch() {
    this.dispatchEvent(
      new CustomEvent("caffold:fetch-git-remote", {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private toggleCommitBody(sha: string) {
    const expanded = new Set(this.expandedShas);
    if (!expanded.delete(sha)) {
      expanded.add(sha);
    }
    this.expandedShas = expanded;
  }

  private openCommit(sha: string) {
    this.dispatchEvent(
      new CustomEvent<OpenGitCommitDetail>("caffold:open-git-commit", {
        bubbles: true,
        composed: true,
        detail: { sha },
      }),
    );
  }
}

function fetchActionTitle(state: FetchState) {
  if (state.status === "fetching") {
    return message(copy.fetchingRemoteDefaultBranch);
  }
  if (state.status === "error") {
    return message(copy.fetchFailedReason, {
      reason: state.error?.message ?? message(copy.tryAgain),
    });
  }
  if (state.status === "ready") {
    const { remote, branch } = state.result;
    return remote && branch
      ? message(copy.fetchRemoteBranchAgain, {
          remote,
          branch: directionalValue(branch, "ltr"),
        })
      : message(copy.fetchAgain);
  }
  return message(copy.fetchRemoteDefaultBranch);
}

function formatDate(ms: number) {
  if (!ms) {
    return "";
  }
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toISOString().slice(0, 10);
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-git-log-list-page": CaffoldGitLogListPage;
  }

  interface HTMLElementEventMap {
    "caffold:change-log-page": CustomEvent<ChangeLogPageDetail>;
    "caffold:open-git-commit": CustomEvent<OpenGitCommitDetail>;
  }
}
