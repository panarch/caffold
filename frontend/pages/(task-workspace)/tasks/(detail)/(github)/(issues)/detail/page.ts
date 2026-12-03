import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { GitHubIssue } from "#app/api.js";
import { countMessage, message } from "#app/localization.js";
import {
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  ScrollSurfaces,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { githubStateLabel } from "../../state.js";
import { copy } from "./page.locale.js";
import "#components/loading-text.js";
import "../../components/markdown.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { CaffoldGithubMarkdown } from "../../components/markdown.js";
import type { StartGithubTaskDetail } from "../../layout.js";

import styles from "./page.css.js";

type IssueState =
  | { status: "empty" }
  | { status: "loading"; number: number }
  | { status: "ready"; payload: GitHubIssue }
  | { status: "error"; number: number | null; error: Error };

@customElement("caffold-github-issue-detail-page")
export class CaffoldGithubIssueDetailPage extends CaffoldElement {
  @state()
  private accessor state: IssueState = { status: "empty" };

  static override styles = styles;

  private readonly iconsReady = () => this.requestUpdate();
  private readonly hints = new ActionHints(this, {
    clipRoots: () => [this],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly markdown = new DrawnRef<CaffoldGithubMarkdown>(this);
  private readonly rawBody = new DrawnRef<HTMLElement>(this);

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
    if (state.status === "empty") {
      return html`
        <section class="github-issue-viewer-panel">
          <p class="surface-message">${message(copy.selectIssueInspectIt)}</p>
        </section>
      `;
    }
    if (state.status !== "ready") {
      const header = html`
        <header>
          <div class="github-issue-viewer-title-row">
            <h2>${message(copy.issueNumber, { number: state.number })}</h2>
          </div>
        </header>
      `;
      const loadingLabel = message(copy.loadingIssueNumber, {
        number: state.number,
      });
      return state.status === "loading"
        ? html`
            <section
              class="github-issue-viewer-panel loading-panel"
              aria-busy="true"
            >
              ${header}
              <p class="surface-message">
                <caffold-loading-text>${loadingLabel}</caffold-loading-text>
              </p>
            </section>
          `
        : html`
            <section class="github-issue-viewer-panel error-panel">
              ${header}
              <p class="surface-message">${state.error.message}</p>
            </section>
          `;
    }
    const issue = state.payload.issue;
    const bodyHtml = issue.bodyHtml?.trim();
    return html`
      <section class="github-issue-viewer-panel">
        <header>
          <div class="github-issue-viewer-title-row">
            <h2>${issue.title}</h2>
            <div class="github-issue-actions">
              <button
                ${this.hints.button({
                  id: `${encodeURIComponent(issue.number)}:start-task`,
                  label: message(copy.startTaskForIssueNumber, {
                    number: issue.number,
                  }),
                  action: ACTION_HINT_ACTION.GITHUB_TASK_START,
                })}
                type="button"
                class="github-issue-start-button"
                data-action="start-github-task"
                aria-label=${message(copy.startTaskForIssueNumber, { number: issue.number })}
                title=${message(copy.startTask)}
                @click=${this.startTask}
              >
                ${inlineIcon("Plus", message(copy.startTask), "github-issue-start-icon")}
                <span class="github-issue-start-label">${message(copy.startTask)}</span>
              </button>
              <a
                ${this.hints.link({
                  id: `${encodeURIComponent(issue.number)}:github`,
                  label: message(copy.openIssueNumberOnGitHubInNewTab, {
                    number: issue.number,
                  }),
                  action: ACTION_HINT_ACTION.LINK_OPEN,
                })}
                class="github-issue-link"
                href=${issue.url}
                target="_blank"
                rel="noreferrer"
              >GitHub</a>
            </div>
          </div>
          <div class="github-issue-viewer-meta">
            <span>#${issue.number}</span>
            <span>${githubStateLabel(issue.state)}</span>
            ${issue.author ? html`<span>${issue.author}</span>` : nothing}
            <span>${countMessage(issue.comments, copy.oneComment, copy.commentCount)}</span>
          </div>
          ${
            issue.labels.length
              ? html`<div class="github-issue-viewer-labels">
                  ${issue.labels.map((label) => html`<span>${label}</span>`)}
                </div>`
              : nothing
          }
        </header>
        ${
          bodyHtml
            ? html`<caffold-github-markdown
                ${drawn(this.markdown)}
                class="github-issue-body"
                .html=${bodyHtml}
              ></caffold-github-markdown>`
            : html`<article
                ${drawn(this.rawBody)}
                ${this.surfaces.surface({
                  id: "body:scroll",
                  clipRoots: () => [this, this.rawBody.value],
                })}
                class="github-issue-body github-issue-raw-body"
              >${issue.body?.trim() || message(copy.noDescription)}</article>`
        }
      </section>
    `;
  }

  setEmpty() {
    this.state = { status: "empty" };
  }

  setLoading(number: number) {
    this.state = { status: "loading", number };
  }

  setIssue(payload: GitHubIssue) {
    this.state = { status: "ready", payload };
  }

  setError(number: number | null, error: Error) {
    this.state = { status: "error", number, error };
  }

  actionHintScope({
    scopeId = "github:issue",
    clipRoots = [],
    ...pull
  }: ActionHintPull = {}) {
    const own = this.hints.scope({ ...pull, scopeId, clipRoots });
    const number =
      this.state.status === "ready" ? `${this.state.payload.issue.number}` : "";
    return mergeActionHintScopes(
      own,
      this.markdown.value?.actionHintScope({
        scopeId: `${scopeId}:${encodeURIComponent(number)}:body`,
        clipRoots: [this, ...clipRoots],
      }),
    );
  }

  scrollSurfaceScope({
    scopeId = "github:issue",
    clipRoots = [],
    ...pull
  }: ScrollSurfacePull = {}) {
    const label = message(copy.issueDescription);
    const own = this.surfaces.scope({ ...pull, scopeId, label, clipRoots });
    return mergeScrollSurfaceScopes(
      own,
      this.markdown.value?.scrollSurfaceScope({
        scopeId: `${scopeId}:body`,
        label,
        clipRoots: [this, ...clipRoots],
      }),
    );
  }

  private startTask(event: Event) {
    if (this.state.status !== "ready") {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<StartGithubTaskDetail>("caffold:start-github-task", {
        bubbles: true,
        composed: true,
        detail: {
          kind: "issue",
          payload: this.state.payload,
          opener: event.currentTarget,
        },
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-github-issue-detail-page": CaffoldGithubIssueDetailPage;
  }
}
