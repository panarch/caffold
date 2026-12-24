import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { ScheduleDetail, ScheduleRun } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import {
  emptyScrollSurfaceScope,
  type ScrollSurfacePull,
} from "#app/scroll-scope.js";
import "#components/copy-value.js";
import type { CaffoldCopyValue } from "#components/copy-value.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "#components/loading-text.js";
import "#components/markdown-preview.js";
import type { CaffoldMarkdownPreview } from "#components/markdown-preview.js";
import {
  type Condition,
  conditions,
  fullTime,
  scheduleOwner,
  versions,
} from "../../schedule-conditions.js";
import "./run-outcome.js";
import { copy } from "./schedule-details.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import loadingRing from "#app/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/loading-ring.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./schedule-details.css.js";

export interface ScheduleVersionDetail {
  scheduleId: string;
  opener: HTMLElement;
}

/**
 * A schedule as it reads in its own dialog, or under a row that stands for it.
 * The owner reads the schedule, decides where another version opens, and can
 * put something of its own before the conditions.
 */
@customElement("caffold-schedule-details")
export class CaffoldScheduleDetails extends CaffoldElement {
  static override styles = [
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(buttonStyle, ".retry"),
    scopedStyle(loadingRing, ".spinner"),
    scopedStyle(busySpin, ".spinner"),
    styles,
  ];

  @property({ attribute: false }) accessor schedule: ScheduleDetail | null =
    null;
  // Under a row that already names the schedule.
  @property({ attribute: false }) accessor inRow = false;
  // The one run the row stands for.
  @property({ attribute: false }) accessor run: ScheduleRun | null = null;
  // The Bot's name, where schedules of several Bots are shown together.
  @property({ attribute: false }) accessor botName: string | undefined;
  @property({ attribute: false }) accessor loading = false;
  @property({ attribute: false }) accessor failed = false;
  // The version link waiting for its schedule.
  @property({ attribute: false }) accessor spinningId: string | null = null;

  private readonly hints = new ActionHints(this);
  private readonly copyPrompt = new DrawnRef<CaffoldCopyValue>(this);
  private readonly preview = new DrawnRef<CaffoldMarkdownPreview>(this);
  private readonly rendered = new WeakMap<CaffoldMarkdownPreview, string>();

  actionHintScope(pull: ActionHintPull) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      this.copyPrompt.value?.actionHintScope({
        ...pull,
        scopeId: `${pull.scopeId}:copy`,
      }),
      this.preview.value?.actionHintScope({
        ...pull,
        scopeId: `${pull.scopeId}:prompt`,
        actions: { link: ACTION_HINT_ACTION.LINK_OPEN },
      }),
    );
  }

  scrollSurfaceScope(pull: ScrollSurfacePull) {
    return (
      this.preview.value?.scrollSurfaceScope({
        ...pull,
        scopeId: `${pull.scopeId}:prompt`,
        label: this.schedule?.name,
      }) ?? emptyScrollSurfaceScope()
    );
  }

  protected override updated() {
    // Paging or a new next-run time must leave a reader's selection intact.
    const preview = this.preview.value;
    const prompt = this.schedule?.prompt;
    if (!preview || prompt === undefined) return;
    if (this.rendered.get(preview) === prompt) return;

    preview.setMarkdown(prompt, { frontmatter: false });
    this.rendered.set(preview, prompt);
  }

  override render() {
    return html`
      ${this.failed ? this.failure() : nothing}
      ${this.loading ? html`<caffold-loading-text>${message(copy.loading)}</caffold-loading-text>` : nothing}
      ${this.schedule ? this.details(this.schedule) : nothing}
    `;
  }

  private failure() {
    const label = message(copy.retry);
    return html`
      <div class="notice">
        <span role="alert">${message(copy.failed)}</span>
        <button
          type="button"
          class="retry"
          ${this.hints.button({
            id: "retry",
            label,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          @click=${() => this.dispatchEvent(new Event("caffold:schedule-retry"))}
        >
          ${inlineIcon("RefreshCw", "", "icon")}${label}
        </button>
      </div>
    `;
  }

  private details(schedule: ScheduleDetail) {
    const { run, inRow } = this;
    const prompt = message(copy.prompt);

    const fields: Condition[] = [];
    if (run)
      fields.push(
        [
          message(copy.scheduledAt),
          fullTime(run.scheduledAt, schedule.timeZone),
        ],
        [
          message(copy.attemptedAt),
          fullTime(run.attemptedAt, schedule.timeZone, true),
        ],
      );
    fields.push(...scheduleOwner(this.botName), ...conditions(schedule, false));

    return html`<section class="details" ?data-in-row=${inRow}>
      ${inRow ? nothing : html`<h3><bdi>${schedule.name}</bdi></h3>`}
      <slot></slot>
      <dl>
        ${run ? this.submission(run) : nothing}
        ${fields.map(
          ([label, value]) => html`
            <div>
              <dt>${label}</dt>
              <dd><bdi>${value}</bdi></dd>
            </div>`,
        )}
      </dl>
      ${this.versionLinks(schedule)}
      <div class="prompt">
        <div class="prompt-heading">
          <h3>${prompt}</h3>
          <caffold-copy-value
            ${drawn(this.copyPrompt)}
            .value=${schedule.prompt}
            .label=${prompt}
          ></caffold-copy-value>
        </div>
        <caffold-markdown-preview
          ${drawn(this.preview)}
          @caffold:markdown-follow-link=${this.followLink}
        ></caffold-markdown-preview>
      </div>
    </section>`;
  }

  private submission({ result, reason }: ScheduleRun) {
    return html`<div>
      <dt>${message(copy.result)}</dt>
      <dd>
        <caffold-run-outcome class="outcome" .result=${result}></caffold-run-outcome>
        ${reason ? html`<p class="reason" dir="auto">${reason}</p>` : nothing}
      </dd>
    </div>`;
  }

  private versionLinks(schedule: ScheduleDetail) {
    const links = versions(schedule);
    if (!links.length) return nothing;

    return html`
      <div class="versions">
        ${links.map(
          (link) => html`
            <button
              type="button"
              class="row"
              ${this.hints.button({
                id: `version:${link.id}`,
                label: link.label,
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              @click=${(event: Event) =>
                this.selectVersion(link.id, event.currentTarget as HTMLElement)}
            >
              ${inlineIcon(link.icon, "", "icon")}
              <bdi>${link.label}</bdi>
              <span class="indicator" aria-hidden="true">
                ${
                  this.spinningId === link.id
                    ? html`<span class="spinner"></span>`
                    : inlineIcon("ChevronRight", "", "icon next")
                }
              </span>
            </button>`,
        )}
      </div>
    `;
  }

  private selectVersion(scheduleId: string, opener: HTMLElement) {
    this.dispatchEvent(
      new CustomEvent<ScheduleVersionDetail>("caffold:schedule-version", {
        detail: { scheduleId, opener },
      }),
    );
  }

  // The link leaves the page, so every dialog around the prompt closes.
  private followLink() {
    this.dispatchEvent(
      new Event("caffold:schedule-follow-link", {
        bubbles: true,
        composed: true,
      }),
    );
  }
}

declare global {
  interface HTMLElementEventMap {
    "caffold:schedule-version": CustomEvent<ScheduleVersionDetail>;
  }

  interface HTMLElementTagNameMap {
    "caffold-schedule-details": CaffoldScheduleDetails;
  }
}
