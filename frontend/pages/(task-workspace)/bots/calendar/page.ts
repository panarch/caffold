import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { mergeActionHintScopes } from "#app/action-hints.js";
import type { ScheduleCalendar, Workspace } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import {
  emptyScrollSurfaceScope,
  mergeScrollSurfaceScopes,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import type { WorkspaceLiveUpdates } from "../../live-updates.js";
import "../components/(schedule)/schedule-calendar.js";
import type { CaffoldScheduleCalendar } from "../components/(schedule)/schedule-calendar.js";
import "../components/(schedule)/schedule-dialog.js";
import type { CaffoldScheduleDialog } from "../components/(schedule)/schedule-dialog.js";
import type { ScheduleOpenDetail } from "../components/(schedule)/schedule-items.js";
import { type BotChoice, storeChoice, storedChoice } from "./bot-choice.js";
import "./components/bot-filter.js";
import type { CaffoldBotFilter } from "./components/bot-filter.js";
import { copy } from "./page.locale.js";

import styles from "./page.css.js";

/**
 * Every Bot's schedules in one calendar. It keeps the month it shows while
 * another screen is open, until the app is loaded again.
 */
@customElement("caffold-bot-calendar")
export class CaffoldBotCalendar extends CaffoldElement {
  static override styles = styles;

  @state() private accessor live: WorkspaceLiveUpdates | null = null;
  @state() private accessor groups: Workspace[] = [];
  // The Bots with any schedule, once the calendar has read them.
  @state() private accessor scheduled: ReadonlySet<string> | null = null;
  @state() private accessor choice: BotChoice = storedChoice();

  private readonly filter = new DrawnRef<CaffoldBotFilter>(this);
  private readonly calendar = new DrawnRef<CaffoldScheduleCalendar>(this);
  private readonly schedule = new DrawnRef<CaffoldScheduleDialog>(this);

  activate(live: WorkspaceLiveUpdates) {
    this.live = live;
  }

  deactivate() {
    this.filter.value?.close();
    this.closeDialogs();
    this.live = null;
  }

  updateGroups(groups: Workspace[]) {
    this.groups = groups;
  }

  actionHintScope() {
    const pull = { scopeId: "bot-calendar", clipRoots: [this] };
    return mergeActionHintScopes(
      this.filter.value?.actionHintScope(pull),
      this.calendar.value?.actionHintScope(pull),
    );
  }

  scrollSurfaceScope() {
    return mergeScrollSurfaceScopes(
      this.calendar.value?.scrollSurfaceScope({
        scopeId: "bot-calendar",
        clipRoots: [this],
      }) ?? emptyScrollSurfaceScope(),
    );
  }

  keyboardNavigationContexts() {
    const calendar = this.calendar.value;
    const schedule = this.schedule.value;
    return mergeKeyboardNavigationContexts(
      this.filter.value?.keyboardNavigationContexts() ?? [],
      schedule?.opened
        ? schedule.keyboardNavigationContexts(calendar?.dayDialog)
        : (calendar?.keyboardNavigationContexts() ?? []),
    );
  }

  override render() {
    const names = new Map(
      this.groups.flatMap(({ bots }) =>
        bots.map(({ botId, title }) => [botId, title || message(copy.newBot)]),
      ),
    );

    return html`
      <header>
        <h2>${message(copy.calendar)}</h2>
        <caffold-bot-filter
          ${drawn(this.filter)}
          .groups=${this.groups}
          .scheduled=${this.scheduled}
          .choice=${this.choice}
          @caffold:bot-choice=${this.choose}
        ></caffold-bot-filter>
      </header>
      <caffold-schedule-calendar
        ${drawn(this.calendar)}
        .live=${this.live}
        .bots=${this.choice}
        .botNames=${names}
        @caffold:schedule-open=${this.openSchedule}
        @caffold:schedule-calendar-change=${this.refresh}
        @caffold:schedule-follow-link=${this.closeDialogs}
      ></caffold-schedule-calendar>
      <caffold-schedule-dialog
        ${drawn(this.schedule)}
        .botNames=${names}
        @caffold:schedule-follow-link=${this.closeDialogs}
      ></caffold-schedule-dialog>
    `;
  }

  private refresh({ detail }: CustomEvent<ScheduleCalendar>) {
    this.scheduled = new Set(detail.botIds);
    this.schedule.value?.refresh();
  }

  private choose(event: CustomEvent<BotChoice>) {
    this.choice = event.detail;
    storeChoice(this.choice);
  }

  // Over the list of its day, which takes the focus back when it closes.
  private openSchedule({ detail }: CustomEvent<ScheduleOpenDetail>) {
    this.schedule.value?.show(detail.botId, detail.scheduleId, detail.opener);
  }

  private closeDialogs() {
    this.schedule.value?.dismiss();
    this.calendar.value?.leaveDay();
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-bot-calendar": CaffoldBotCalendar;
  }
}
