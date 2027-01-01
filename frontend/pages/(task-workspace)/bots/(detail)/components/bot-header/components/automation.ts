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
import type { BotScheduleList } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  KeyboardContexts,
  mergeKeyboardNavigationContexts,
} from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import { forDisplayLocale, message } from "#app/localization.js";
import "#app/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar.js";
import type { CaffoldScheduleCalendar } from "#app/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar.js";
import "#app/pages/(task-workspace)/bots/components/(schedule)/schedule-dialog.js";
import type { CaffoldScheduleDialog } from "#app/pages/(task-workspace)/bots/components/(schedule)/schedule-dialog.js";
import "#app/pages/(task-workspace)/bots/components/(schedule)/schedule-items.js";
import type {
  CaffoldScheduleItems,
  ScheduleOpenDetail,
} from "#app/pages/(task-workspace)/bots/components/(schedule)/schedule-items.js";
import {
  conditions,
  scheduleOwner,
} from "#app/pages/(task-workspace)/bots/schedule-conditions.js";
import "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { CaffoldContentDialog } from "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { WorkspaceLiveUpdates } from "#app/pages/(task-workspace)/live-updates.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import {
  emptyScrollSurfaceScope,
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  ScrollSurfaces,
} from "#app/scroll-scope.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "#components/loading-text.js";
import { RunHistory } from "./automation/history.js";
import { copy } from "./automation.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import detailsPopover from "#app/component-styles/details-popover.css.js";
import styles from "./automation.css.js";

const dayTitle = forDisplayLocale(
  (locale) => new Intl.DateTimeFormat(locale, { dateStyle: "full" }),
);

@customElement("caffold-bot-automation")
export class CaffoldBotAutomation extends CaffoldElement {
  static override styles = [
    scopedStyle(compactIconButton, ".tool"),
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(detailsPopover, ".popover"),
    scopedStyle(buttonStyle, ".retry"),
    styles,
  ];

  @property({ attribute: false }) accessor botId = "";
  @property({ attribute: false }) accessor list: BotScheduleList | null = null;
  @property({ attribute: false }) accessor failed = false;
  @property({ attribute: false }) accessor live: WorkspaceLiveUpdates | null =
    null;
  @state() private accessor open = false;
  @state() private accessor calendarOpen = false;

  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly trigger = new DrawnRef<HTMLButtonElement>(this);
  private readonly panel = new DrawnRef<HTMLElement>(this);
  private readonly heading = new DrawnRef<HTMLElement>(this);
  private readonly schedule = new DrawnRef<CaffoldScheduleDialog>(this);
  private readonly calendarDialog = new DrawnRef<CaffoldContentDialog>(this);
  private readonly calendar = new DrawnRef<CaffoldScheduleCalendar>(this);
  private readonly dialog = new DrawnRef<CaffoldContentDialog>(this);
  private readonly body = new DrawnRef<HTMLDivElement>(this);
  private readonly end = new DrawnRef<HTMLElement>(this);
  private readonly history = new RunHistory(() => this.requestUpdate());
  private readonly dayRuns = new DrawnRefs<CaffoldScheduleItems>(this);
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

    this.schedule.value?.dismiss();
    this.calendarDialog.value?.close(undefined, { focusOpener: false });
    this.calendarOpen = false;
    this.dialog.value?.close(undefined, { focusOpener: false });
    this.resetDialog();
  }

  private resetDialog() {
    this.observer?.disconnect();
    this.observer = undefined;
    this.history.close();
  }

  actionHintScope(pull: ActionHintPull) {
    return this.hints.scope(pull);
  }

  keyboardNavigationContexts(scopeId: string) {
    const schedule = this.schedule.value;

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
      schedule?.opened
        ? schedule.keyboardNavigationContexts(
            this.calendarDialog.value ?? this.dialog.value,
          )
        : [...this.historyContexts(), ...this.calendarContexts()],
    );
  }

  private calendarContexts() {
    const dialog = this.calendarDialog.value;
    const calendar = this.calendar.value;
    const opened = calendar?.keyboardNavigationContexts(dialog);
    if (calendar?.dayDialog) return opened ?? [];

    return mergeKeyboardNavigationContexts(
      dialog?.keyboardNavigationContexts({
        actionHints: (pull) => calendar?.actionHintScope(pull),
        scroll: (pull) =>
          calendar?.scrollSurfaceScope(pull) ?? emptyScrollSurfaceScope(),
      }),
      opened,
    );
  }

  private historyContexts() {
    return (
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) =>
          mergeActionHintScopes(
            this.hints.scope(pull),
            ...this.shownDays().map(([key, runs]) =>
              runs.actionHintScope(this.within(key, pull)),
            ),
          ),
        scroll: (pull) =>
          mergeScrollSurfaceScopes(
            this.surfaces.scope(pull),
            ...this.shownDays().map(([key, runs]) =>
              runs.scrollSurfaceScope(this.within(key, pull)),
            ),
          ),
      }) ?? []
    );
  }

  private within<T extends ActionHintPull | ScrollSurfacePull>(
    key: string,
    pull: T,
  ): T {
    const body = this.body.value;
    return {
      ...pull,
      scopeId: `${pull.scopeId}:${key}`,
      clipRoots: body ? [body, ...(pull.clipRoots ?? [])] : pull.clipRoots,
    };
  }

  private shownDays() {
    return this.history.days.flatMap(({ day }) => {
      const key = String(day.getTime());
      const runs = this.dayRuns.get(key);
      return runs ? [[key, runs] as const] : [];
    });
  }

  private get botNames() {
    return new Map(this.schedules?.map((row) => [row.botId, row.botName]));
  }

  private get schedules() {
    return this.botId
      ? this.list?.schedules.filter((s) => s.botId === this.botId)
      : this.list?.schedules;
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
      this.schedule.value?.refresh(this.schedules);
      for (const [, runs] of this.shownDays())
        runs.refresh(this.botId, this.schedules);
    }
    this.dayRuns.prune();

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
    const calendar = message(copy.calendar);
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
              ${this.hints.button({ id: "calendar", label: calendar, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
              type="button" class="open" aria-label=${calendar} title=${calendar} aria-haspopup="dialog"
              @click=${this.showCalendar}
            >${inlineIcon("CalendarDays", "", "icon")}</button>
            <button
              ${this.hints.button({ id: "history", label: history, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
              type="button" class="open history" aria-label=${history} title=${history} aria-haspopup="dialog"
              @click=${this.showHistory}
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
      ${this.calendarOpen ? this.scheduleCalendar(calendar) : nothing}
      <caffold-schedule-dialog
        ${drawn(this.schedule)}
        .botNames=${this.botId ? null : this.botNames}
        @caffold:schedule-follow-link=${this.close}
      ></caffold-schedule-dialog>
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

  private scheduleCalendar(heading: string) {
    return html`
      <caffold-content-dialog
        ${drawn(this.calendarDialog)}
        .heading=${heading}
        .closeLabel=${message(copy.close)}
        .keyboardId=${`${this.botId}:calendar`}
        @close=${() => {
          this.calendarOpen = false;
        }}
      >
        <caffold-schedule-calendar
          ${drawn(this.calendar)}
          .live=${this.live}
          .botId=${this.botId}
          @caffold:schedule-open=${this.openCalendarVersion}
          @caffold:schedule-follow-link=${this.close}
        ></caffold-schedule-calendar>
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

  private showHistory() {
    this.hidePanel();
    this.history.open(this.botId);
    this.performUpdate();
    this.dialog.value?.show({ opener: this.trigger.value });
  }

  private showCalendar() {
    this.hidePanel();
    this.calendarOpen = true;
    this.performUpdate();
    this.calendarDialog.value?.show({ opener: this.trigger.value });
  }

  // In the place of the list of its day, so no third window opens. The focus
  // goes back to the date.
  private openCalendarVersion({ detail }: CustomEvent<ScheduleOpenDetail>) {
    const date = this.calendar.value?.leaveDay();
    this.showSchedule(detail.botId, detail.scheduleId, date);
  }

  private showSchedule(
    botId: string,
    id: string,
    opener: Element | undefined = this.trigger.value,
  ) {
    this.hidePanel();
    this.schedule.value?.show(botId, id, opener);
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
          @click=${() => this.showSchedule(row.botId, row.scheduleId)}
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

  private runList() {
    const { days, status } = this.history;

    return html`
      ${!days.length && status === "end" ? html`<div role="status">${message(copy.emptyHistory)}</div>` : nothing}
      ${repeat(
        days,
        ({ day }) => day.getTime(),
        ({ day, items }) => html`
          <h3 class="day">${dayTitle().format(day)}</h3>
          <caffold-schedule-items
            ${drawn(this.dayRuns.of(String(day.getTime())))}
            .items=${items}
            .onlyRuns=${true}
            @caffold:schedule-open=${this.openRunVersion}
            @caffold:schedule-follow-link=${this.close}
          ></caffold-schedule-items>`,
      )}
      ${this.historyFooter()}
    `;
  }

  private openRunVersion({ detail }: CustomEvent<ScheduleOpenDetail>) {
    this.showSchedule(detail.botId, detail.scheduleId, detail.opener);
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
