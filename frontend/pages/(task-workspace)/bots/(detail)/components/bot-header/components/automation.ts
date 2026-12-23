import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
  withActionHintOcclusionRoots,
} from "#app/action-hints.js";
import type { BotScheduleList, ScheduleDetail, ScheduleRun } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  KeyboardContexts,
  mergeKeyboardNavigationContexts,
} from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import { displayLocale, message } from "#app/localization.js";
import "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { CaffoldContentDialog } from "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import { mergeScrollSurfaceScopes, ScrollSurfaces } from "#app/scroll-scope.js";
import "#components/copy-value.js";
import type { CaffoldCopyValue } from "#components/copy-value.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "#components/loading-text.js";
import "#components/markdown-preview.js";
import {
  type Condition,
  conditions,
  fullTime,
  scheduleOwner,
  versions,
} from "#app/pages/(task-workspace)/bots/(detail)/schedule-conditions.js";
import { ScheduleRead } from "#app/pages/(task-workspace)/bots/(detail)/schedule-read.js";
import type { CaffoldMarkdownPreview } from "#components/markdown-preview.js";
import { RunHistory } from "./automation/history.js";
import { copy } from "./automation.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import detailsPopover from "#app/component-styles/details-popover.css.js";
import loadingRing from "#app/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/loading-ring.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./automation.css.js";

@customElement("caffold-bot-automation")
export class CaffoldBotAutomation extends CaffoldElement {
  static override styles = [
    scopedStyle(compactIconButton, ".tool"),
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(detailsPopover, ".popover"),
    scopedStyle(buttonStyle, ".retry"),
    scopedStyle(loadingRing, ".spinner"),
    scopedStyle(busySpin, ".spinner"),
    styles,
  ];

  @property({ attribute: false }) accessor botId = "";
  @property({ attribute: false }) accessor list: BotScheduleList | null = null;
  @property({ attribute: false }) accessor failed = false;
  @state() private accessor open = false;

  private readonly selected = new ScheduleRead(() => this.requestUpdate());
  private readonly detailDialog = new DrawnRef<CaffoldContentDialog>(this);
  private readonly detailBody = new DrawnRef<HTMLElement>(this);

  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly trigger = new DrawnRef<HTMLButtonElement>(this);
  private readonly panel = new DrawnRef<HTMLElement>(this);
  private readonly heading = new DrawnRef<HTMLElement>(this);
  private readonly dialog = new DrawnRef<CaffoldContentDialog>(this);
  private readonly body = new DrawnRef<HTMLDivElement>(this);
  private readonly end = new DrawnRef<HTMLElement>(this);
  private readonly history = new RunHistory(() => this.requestUpdate());
  private runButtons = new DrawnRefs<HTMLButtonElement>(this);
  private previews = new DrawnRefs<CaffoldMarkdownPreview>(this);
  private copies = new DrawnRefs<CaffoldCopyValue>(this);
  private readonly rendered = new WeakMap<CaffoldMarkdownPreview, string>();
  private observer?: IntersectionObserver;
  private clock?: number;

  override disconnectedCallback() {
    this.close();
    super.disconnectedCallback();
  }

  close() {
    this.hidePanel();
    this.open = false;
    window.clearInterval(this.clock);

    this.detailDialog.value?.close(undefined, { focusOpener: false });
    this.resetDetail();

    this.dialog.value?.close(undefined, { focusOpener: false });
    this.resetDialog();
  }

  private resetDetail() {
    this.selected.close();
  }

  private resetDialog() {
    this.observer?.disconnect();
    this.observer = undefined;
    this.history.close();
    this.runButtons = new DrawnRefs(this);
    this.previews = new DrawnRefs(this);
    this.copies = new DrawnRefs(this);
  }

  actionHintScope(pull: ActionHintPull) {
    return this.hints.scope(pull);
  }

  keyboardNavigationContexts(scopeId: string) {
    const detail = this.selected.opened;
    const dialog = detail ? this.detailDialog : this.dialog;

    return mergeKeyboardNavigationContexts(
      this.keyboard.contexts({
        scopeId,
        actionHints: (pull) =>
          mergeActionHintScopes(
            withActionHintOcclusionRoots(
              this.hints.scope(pull),
              this.heading.value ? [this.heading.value] : [],
            ),
          ),
      }),
      dialog.value?.keyboardNavigationContexts({
        covers: detail ? this.dialog.value : undefined,
        actionHints: (pull) =>
          mergeActionHintScopes(
            this.hints.scope(pull),
            ...this.shownPrompts().flatMap(({ id, preview }) => [
              this.copies.get(id)?.actionHintScope({
                ...pull,
                scopeId: `${pull.scopeId}:${id}:copy`,
                clipRoots: this.promptClipRoots(pull.clipRoots),
              }),
              preview.actionHintScope({
                ...pull,
                scopeId: `${pull.scopeId}:${id}:prompt`,
                actions: { link: ACTION_HINT_ACTION.LINK_OPEN },
                clipRoots: this.promptClipRoots(pull.clipRoots),
              }),
            ]),
          ),
        scroll: (pull) =>
          mergeScrollSurfaceScopes(
            this.surfaces.scope(pull),
            ...this.shownPrompts().map(({ id, preview, schedule }) =>
              preview.scrollSurfaceScope({
                ...pull,
                scopeId: `${pull.scopeId}:${id}:prompt`,
                label: schedule.name,
                clipRoots: this.promptClipRoots(pull.clipRoots),
              }),
            ),
          ),
      }) ?? [],
    );
  }

  private promptClipRoots(roots: Element[] = []) {
    const body = this.selected.opened ? this.detailBody.value : this.body.value;
    return body ? [body, ...roots] : roots;
  }

  private get schedules() {
    return this.botId
      ? this.list?.schedules.filter((s) => s.botId === this.botId)
      : this.list?.schedules;
  }

  private shownPrompts() {
    const shown = (id: string, schedule?: ScheduleDetail | null) => {
      const preview = this.previews.get(id);
      return preview && schedule ? [{ id, schedule, preview }] : [];
    };

    if (this.selected.opened) return shown("detail", this.selected.detail);

    return this.history.rows.flatMap(({ runId }) =>
      shown(runId, this.history.expanded.get(runId)?.detail),
    );
  }

  protected override update(changes: PropertyValues<this>) {
    if (changes.has("botId") && changes.get("botId")) this.close();

    const focus = this.shadowRoot?.activeElement;
    const inside = focus && this.panel.value?.contains(focus);
    super.update(changes);
    if (inside && !focus.isConnected && this.open)
      this.trigger.value?.focus({ preventScroll: true });
  }

  protected override updated(changes: PropertyValues<this>) {
    if (changes.has("list") && this.schedules) {
      this.selected.refresh(this.botId, this.schedules);
      for (const read of this.history.expanded.values())
        read.refresh(this.botId, this.schedules);
    }

    // Paging or a new next-run time must leave a reader's selection intact.
    for (const { preview, schedule } of this.shownPrompts()) {
      if (this.rendered.get(preview) === schedule.prompt) continue;
      preview.setMarkdown(schedule.prompt, { frontmatter: false });
      this.rendered.set(preview, schedule.prompt);
    }

    if (this.history.status !== "ready") {
      this.observer?.disconnect();
      this.observer = undefined;
    } else if (!this.observer && this.end.value && this.body.value) {
      this.observer = new IntersectionObserver(
        (entries, observer) => {
          if (
            observer === this.observer &&
            entries.some((e) => e.isIntersecting)
          )
            this.history.more();
        },
        { root: this.body.value, rootMargin: "0px 0px 100px" },
      );
      this.observer.observe(this.end.value);
    }
  }

  override render() {
    const label = message(copy.automation);
    const history = message(copy.history);
    return html`
      <button
        ${drawn(this.trigger)}
        ${this.hints.button({
          id: `${this.botId}:automation:open`,
          label,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        })}
        type="button" class="tool" popovertarget="automation" aria-label=${label} title=${label}
      >${inlineIcon("Orbit", "", "icon")}</button>
      <div ${drawn(this.panel)}
        ${this.keyboard.popover({ id: `${this.botId}:automation`, label, sessionBound: true })}
        class="popover automation" id="automation" popover="auto" aria-label=${label}
        @beforetoggle=${this.toggle} @caffold:keyboard-session-dismiss=${this.hidePanel}>
        <div class="heading" ${drawn(this.heading)}><h3>${label}</h3></div>
        <div class="section">
          <h4>${inlineIcon("CalendarClock", "", "icon")}${message(copy.schedules)}</h4>
          ${
            this.botId
              ? html`
            <button
              ${this.hints.button({ id: "history", label: history, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
              type="button" class="history" aria-label=${history} title=${history} aria-haspopup="dialog"
              @click=${() => this.show(null)}
            >${inlineIcon("History", "", "icon")}</button>
          `
              : nothing
          }
        </div>
        ${
          this.open && this.failed
            ? this.errorNotice(
                "schedules:retry",
                message(copy.failed),
                this.retrySchedules,
              )
            : nothing
        }
        ${this.open ? this.scheduleList() : nothing}
        <caffold-keyboard-navigation-presentation ${this.keyboard.presentation()}></caffold-keyboard-navigation-presentation>
      </div>
      ${this.historyDialog(history)}
      ${this.scheduleDialog()}
    `;
  }

  private historyDialog(heading: string) {
    if (this.history.status === "closed") return nothing;

    return html`
      <caffold-content-dialog
        ${drawn(this.dialog)}
        .heading=${heading}
        .subheading=${message(copy.historyHint)}
        .closeLabel=${message(copy.close)}
        .keyboardId=${`${this.botId}:history`}
        @close=${this.resetDialog}
      >
        <div
          class="body"
          ${drawn(this.body)}
          ${this.surfaces.surface({
            id: "body",
            label: () => heading,
            clipRoots: () => [this.body.value],
          })}
        >
          ${this.runList()}
        </div>
      </caffold-content-dialog>
    `;
  }

  private scheduleDialog() {
    if (!this.selected.opened) return nothing;

    const title = message(copy.schedule);
    const { detail, pending, failed } = this.selected;

    return html`
      <caffold-content-dialog
        ${drawn(this.detailDialog)}
        .fitContent=${true}
        .heading=${title}
        .closeLabel=${message(copy.close)}
        .keyboardId=${`${this.botId}:schedule`}
        @close=${this.resetDetail}
      >
        <div
          class="body"
          tabindex="-1"
          aria-busy=${String(pending)}
          ${drawn(this.detailBody)}
          ${this.surfaces.surface({
            id: "body",
            label: () => title,
            clipRoots: () => [this.detailBody.value],
          })}
        >
          ${failed ? this.readError(failed) : nothing}
          ${pending && !detail ? this.loading() : nothing}
          ${detail ? this.details(detail) : nothing}
        </div>
      </caffold-content-dialog>
    `;
  }

  private toggle(event: ToggleEvent) {
    returnPopoverFocus(event);
    this.open = event.newState === "open";
    window.clearInterval(this.clock);
    if (this.open)
      this.clock = window.setInterval(() => this.requestUpdate(), 60_000);
  }

  private hidePanel() {
    if (this.panel.value?.matches(":popover-open"))
      this.panel.value.hidePopover();
  }

  private show(id: string | null, opener = this.trigger.value) {
    this.hidePanel();

    if (!id) {
      this.history.open(this.botId);
      this.performUpdate();
      this.dialog.value?.show({ opener });
      return;
    }

    this.detailDialog.value?.cancelReplacement();
    const moving = Boolean(this.selected.detail);
    void this.selected.open(
      this.botId ||
        this.schedules?.find((s) => s.scheduleId === id)?.botId ||
        this.selected.owner,
      id,
      moving ? (commit) => this.replace(commit) : undefined,
    );

    this.performUpdate();
    if (!this.detailDialog.value?.open)
      this.detailDialog.value?.show({ opener });
  }

  private async replace(commit: () => void) {
    await this.detailDialog.value?.replaceBody(this.detailBody.value, () => {
      commit();
      this.performUpdate();
    });
  }

  private scheduleList() {
    const schedules = this.schedules;
    if (!schedules) return this.failed ? nothing : this.loading();
    if (!schedules.length)
      return html`<div class="notice" role="status">${message(copy.empty)}</div>`;
    return repeat(
      schedules,
      (row) => row.scheduleId,
      (row) => html`
        <button
          ${this.hints.button({
            id: `schedule:${row.scheduleId}`,
            label: row.name,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            clipRoots: () => [this.panel.value],
          })}
          type="button" class="schedule" aria-haspopup="dialog"
          @click=${() => this.show(row.scheduleId)}
        >
          <bdi class="name">${row.name}</bdi>
          ${[
            ...scheduleOwner(this.botId ? undefined : row.botName),
            ...conditions(row, true),
          ].map(
            ([label, value]) =>
              html`<span class="condition"><span>${label}</span><bdi>${value}</bdi></span>`,
          )}
        </button>
      `,
    );
  }

  private loading() {
    return html`<caffold-loading-text>${message(copy.loading)}</caffold-loading-text>`;
  }

  private errorNotice(id: string, text: string, retry: () => void) {
    const label = message(copy.retry);

    return html`
      <div class="notice">
        <span role="alert">${text}</span>
        <button
          type="button"
          class="retry"
          ${this.hints.button({
            id,
            label,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          @click=${retry}
        >
          ${inlineIcon("RefreshCw", "", "icon")}${label}
        </button>
      </div>
    `;
  }

  private retrySchedules() {
    this.dispatchEvent(
      new CustomEvent("caffold:retry-bot-schedules", {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private readError(id: string, run?: ScheduleRun) {
    return this.errorNotice(
      `retry:${run?.runId ?? id}`,
      message(copy.failed),
      () => this.retryRead(id, run),
    );
  }

  private retryRead(id: string, run?: ScheduleRun) {
    if (run) {
      this.runButtons.get(run.runId)?.focus({ preventScroll: true });
      void this.history.expanded.get(run.runId)?.open(this.botId, id);
      return;
    }

    this.detailBody.value?.focus({ preventScroll: true });
    this.show(id);
  }

  private details(schedule: ScheduleDetail, run?: ScheduleRun) {
    const id = run?.runId ?? "detail";
    const label = message(copy.prompt);

    const fields: Condition[] = [];
    if (run) {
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
    }
    if (!this.botId) {
      const owner = this.schedules?.find(
        (row) => row.botId === this.selected.owner,
      );
      fields.push(...scheduleOwner(owner?.botName));
    }
    fields.push(...conditions(schedule, false));

    return html`<section class="details">
      ${run ? nothing : html`<h3><bdi>${schedule.name}</bdi></h3>`}
      <dl>
        ${run ? this.submissionDetails(run) : nothing}
        ${fields.map(
          ([label, value]) => html`
            <div>
              <dt>${label}</dt>
              <dd><bdi>${value}</bdi></dd>
            </div>`,
        )}
      </dl>
      ${this.versionLinks(schedule, run)}
      <div class="prompt">
        <div class="prompt-heading">
          <h3>${label}</h3>
          <caffold-copy-value
            ${drawn(this.copies.of(id))}
            .value=${schedule.prompt}
            .label=${label}
          ></caffold-copy-value>
        </div>
        <caffold-markdown-preview
          ${drawn(this.previews.of(id))}
          @caffold:markdown-follow-link=${() => this.close()}
        ></caffold-markdown-preview>
      </div>
    </section>`;
  }

  private versionLinks(schedule: ScheduleDetail, run?: ScheduleRun) {
    const links = versions(schedule);
    if (!links.length) return nothing;

    const id = run?.runId ?? "detail";

    return html`
      <div class="versions">
        ${links.map(
          (link) => html`
            <button
              type="button"
              class="row"
              ${this.hints.button({
                id: `version:${id}:${link.id}`,
                label: link.label,
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              @click=${(event: Event) =>
                this.show(link.id, event.currentTarget as HTMLButtonElement)}
            >
              ${inlineIcon(link.icon, "", "icon")}
              <bdi>${link.label}</bdi>
              <span class="indicator" aria-hidden="true">
                ${
                  !run && this.selected.spinningId === link.id
                    ? html`<span class="spinner"></span>`
                    : inlineIcon("ChevronRight", "", "icon next")
                }
              </span>
            </button>`,
        )}
      </div>
    `;
  }

  private submissionDetails(run: ScheduleRun) {
    return html`<div>
      <dt>${message(copy.result)}</dt>
      <dd>
        ${this.outcome(run)}
        ${run.reason ? html`<p class="reason" dir="auto">${run.reason}</p>` : nothing}
      </dd>
    </div>`;
  }

  private outcome(run: ScheduleRun) {
    const icon = {
      rejected: "CircleAlert",
      unconfirmed: "CircleDashed",
      accepted: "CircleCheck",
    }[run.result];
    return html`<span class="outcome ${run.result}">${inlineIcon(icon, "", "icon")}${message(copy[run.result])}</span>`;
  }

  private runList() {
    const locale = displayLocale();
    const date = new Intl.DateTimeFormat(locale, { dateStyle: "full" });
    const time = new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    const { rows, status, expanded } = this.history;

    return html`
      ${!rows.length && status === "end" ? html`<div role="status">${message(copy.emptyHistory)}</div>` : nothing}
      ${repeat(
        rows,
        (r) => r.runId,
        (run, i) => {
          const day = date.format(new Date(run.attemptedAt));
          const start =
            i === 0 || date.format(new Date(rows[i - 1].attemptedAt)) !== day;
          const hour = time.format(new Date(run.attemptedAt));

          const read = expanded.get(run.runId);
          const open = Boolean(read?.detail);

          return html`
            ${start ? html`<h3 class="day">${day}</h3>` : nothing}
            <button
              type="button"
              class="run"
              ${drawn(this.runButtons.of(run.runId))}
              ${this.hints.button({
                id: `run:${run.runId}`,
                label: run.schedule.name,
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                clipRoots: () => [this.body.value],
              })}
              aria-expanded=${String(open)}
              aria-busy=${String(Boolean(read?.pending))}
              @click=${() => this.history.toggle(this.botId, run)}
            >
              <time datetime=${run.attemptedAt}>${hour}</time>
              <bdi class="name">${run.schedule.name}</bdi>
              ${run.result === "accepted" ? nothing : this.outcome(run)}
              <span class="indicator" aria-hidden="true">
                ${
                  read?.spinningId
                    ? html`<span class="spinner"></span>`
                    : inlineIcon(open ? "ChevronUp" : "ChevronDown", "", "icon")
                }
              </span>
            </button>
            ${read?.failed ? this.readError(read.failed, run) : nothing}
            ${read?.detail ? this.details(read.detail, run) : nothing}
          `;
        },
      )}
      ${this.historyFooter()}
    `;
  }

  private historyFooter() {
    switch (this.history.status) {
      case "failed":
        return this.errorNotice(
          "history:retry",
          message(copy.failedHistory),
          () => this.history.retry(),
        );
      case "loading":
        return this.loading();
      case "ready":
        return html`<div class="end" ${drawn(this.end)}></div>`;
      default:
        return nothing;
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-bot-automation": CaffoldBotAutomation;
  }
}
