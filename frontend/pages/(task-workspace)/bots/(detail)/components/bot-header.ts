import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type ActiveBot,
  type BotScheduleList,
  type BotTaskList,
  deleteBot,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  KeyboardContexts,
  mergeKeyboardNavigationContexts,
} from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import { message } from "#app/localization.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import "#components/copy-value.js";
import type { CaffoldCopyValue } from "#components/copy-value.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import "#components/segmented-control.js";
import { inlineIcon } from "#components/icons.js";
import type { CaffoldSegmentedControl } from "#components/segmented-control.js";
import "#app/pages/(task-workspace)/components/(conversation)/conversation-status-chip.js";
import {
  formatTaskStatus,
  isTaskActivelyWorking,
  taskStatusView,
} from "#app/pages/(task-workspace)/runtime-state.js";
import "./bot-header/components/automation.js";
import type { CaffoldBotAutomation } from "./bot-header/components/automation.js";
import "./bot-header/components/subscribed-tasks.js";
import type { CaffoldBotSubscribedTasks } from "./bot-header/components/subscribed-tasks.js";
import { copy } from "./bot-header.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import detailsPopover from "#app/component-styles/details-popover.css.js";
import styles from "./bot-header.css.js";

/** A bot has one conversation. Its details stay with it as its name and status change. */
@customElement("caffold-bot-header")
export class CaffoldBotHeader extends CaffoldElement {
  static override styles = [
    scopedStyle(compactIconButton, ".tool"),
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(detailsPopover, ".info"),
    scopedStyle(buttonStyle, ".dialog-button"),
    styles,
  ];

  @property({ attribute: false }) accessor bot: ActiveBot | null = null;
  @property({ type: Boolean }) accessor board = false;
  @property({ type: Boolean }) accessor files = false;
  @property({ type: Boolean }) accessor browserPrepared = false;
  @property({ attribute: false }) accessor subscribed: BotTaskList | null =
    null;
  @property({ attribute: false }) accessor schedules: BotScheduleList | null =
    null;
  @property({ attribute: false }) accessor schedulesFailed = false;
  @property({ attribute: false }) accessor tasksFailed = false;
  @property({ attribute: false }) accessor taskBlockedTitle: string | null =
    null;
  @state() private accessor deleting = false;
  @state() private accessor error = "";

  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly views = new DrawnRef<CaffoldSegmentedControl>(this);
  private readonly automation = new DrawnRef<CaffoldBotAutomation>(this);
  private readonly tasks = new DrawnRef<CaffoldBotSubscribedTasks>(this);
  private readonly trigger = new DrawnRef<HTMLButtonElement>(this);
  private readonly info = new DrawnRef<HTMLElement>(this);
  private readonly idCopy = new DrawnRef<CaffoldCopyValue>(this);
  private readonly browserIcon = new DrawnRef<HTMLElement>(this);
  private readonly deleteIcon = new DrawnRef<HTMLElement>(this);
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);

  protected override willUpdate(changes: PropertyValues<this>) {
    if (changes.has("bot") && changes.get("bot")?.botId !== this.bot?.botId) {
      this.close();
    }
  }

  close() {
    this.automation.value?.close();
    this.tasks.value?.close();
    this.hideInfo();
    this.dialog.value?.close(undefined, { focusOpener: false });
    this.error = "";
    this.deleting = false;
  }

  actionHintScope(pull: ActionHintPull) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      this.automation.value?.actionHintScope(pull),
      this.tasks.value?.actionHintScope(pull),
      this.views.value?.actionHintScope({
        ...pull,
        scopeId: `${pull.scopeId}:view`,
        actionId: ACTION_HINT_ACTION.DETAIL_VIEW,
      }),
    );
  }

  keyboardNavigationContexts(scopeId: string) {
    return mergeKeyboardNavigationContexts(
      this.automation.value?.keyboardNavigationContexts(scopeId) ?? [],
      this.tasks.value?.keyboardNavigationContexts(scopeId) ?? [],
      this.keyboard.contexts({
        scopeId,
        actionHints: (pull) =>
          mergeActionHintScopes(
            this.hints.scope(pull),
            this.idCopy.value?.actionHintScope({
              ...pull,
              scopeId: `${pull.scopeId}:bot-id`,
            }),
          ),
      }),
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.hints.scope(pull),
      }) ?? [],
    );
  }

  protected override updated() {
    this.views.value?.setSnapshot({
      label: message(copy.botView),
      actionVerb: message(copy.open),
      selected: this.board ? "board" : this.files ? "files" : "conversation",
      choices: [
        {
          value: "conversation",
          label: message(copy.conversation),
          icon: "MessageSquare",
        },
        { value: "board", label: message(copy.board), icon: "Network" },
        { value: "files", label: message(copy.files), icon: "Folder" },
      ],
    });
  }

  override render() {
    const task = this.bot;
    if (!task) return nothing;
    const title = task.title || message(copy.newBot);
    const status = taskStatusView(task);
    const info = message(copy.info);
    const label = message(copy.remove);
    const busy = isTaskActivelyWorking(task) || task.backgroundWork;

    return html`
      <header>
        <h2 title=${title}><bdi>${title}</bdi></h2>
        <caffold-segmented-control ${drawn(this.views)}></caffold-segmented-control>
        <div class="tools">
          <caffold-bot-automation
            ${drawn(this.automation)}
            .botId=${task.botId}
            .list=${this.schedules}
            .failed=${this.schedulesFailed}
          ></caffold-bot-automation>
          <caffold-bot-subscribed-tasks
            ${drawn(this.tasks)}
            .botId=${task.botId}
            .list=${this.subscribed}
            .failed=${this.tasksFailed}
            .blockedTitle=${this.taskBlockedTitle}
          ></caffold-bot-subscribed-tasks>
          <button
            ${drawn(this.trigger)}
            ${this.hints.button({
              id: `${task.botId}:details:open`,
              label: info,
              action: ACTION_HINT_ACTION.TASK_DETAILS_OPEN,
            })}
            type="button" class="tool" popovertarget="info"
            aria-label=${info} title=${info}
          >${
            status
              ? html`<caffold-conversation-status-chip .task=${task}></caffold-conversation-status-chip>`
              : inlineIcon("Info", "", "icon")
          }</button>
        </div>
      </header>
      <div
        ${drawn(this.info)}
        ${this.keyboard.popover({ id: `${task.botId}:details`, label: info, sessionBound: true })}
        class="info" id="info" popover="auto" aria-label=${info}
        @beforetoggle=${returnPopoverFocus}
        @caffold:keyboard-session-dismiss=${this.hideInfo}
      >
        <div class="name">
          <bdi class="title">${title}</bdi>
          <span class="status">${formatTaskStatus(task)}</span>
        </div>
        <div class="identity">
          <span class="id-label">${message(copy.id)}</span>
          <span class="id-value" dir="ltr">${task.botId}</span>
          <caffold-copy-value
            ${drawn(this.idCopy)}
            .value=${task.botId} .label=${message(copy.id)}
          ></caffold-copy-value>
        </div>
        ${this.browserPrepared ? this.browserAction(task.botId) : nothing}
        <hr>
        <button
          ${this.hints.button({
            id: `${task.botId}:remove`,
            label,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            anchor: () => this.deleteIcon.value,
            badgeAt: "center",
          })}
          type="button" class="action"
          aria-labelledby="delete-label" aria-describedby="delete-description"
          ?disabled=${busy || this.deleting}
          @click=${this.askDelete}
        >
          <span class="action-icon" ${drawn(this.deleteIcon)}>${inlineIcon("Trash2", "", "svg")}</span>
          <span class="label" id="delete-label">${label}</span>
          <span class="description" id="delete-description">${message(copy.confirm)}</span>
        </button>
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </div>
      ${this.deleteConfirmation(task.botId, title, busy)}
    `;
  }

  private browserAction(botId: string) {
    const label = message(copy.browser);
    return html`<hr>
      <a
        ${this.hints.link({
          id: `${botId}:browser`,
          label,
          action: ACTION_HINT_ACTION.LINK_OPEN,
          anchor: () => this.browserIcon.value,
          badgeAt: "center",
        })}
        class="action"
        aria-labelledby="browser-label" aria-describedby="browser-description"
        href=${`/bots/${encodeURIComponent(botId)}/browser`}
        @click=${this.hideInfo}
      >
        <span class="action-icon" ${drawn(this.browserIcon)}>${inlineIcon("Globe", "", "svg")}</span>
        <span class="label" id="browser-label">${label}</span>
        <span class="description" id="browser-description">${message(copy.watchCurrentTab)}</span>
      </a>`;
  }

  private hideInfo() {
    if (this.info.value?.matches(":popover-open"))
      this.info.value.hidePopover();
  }

  private askDelete() {
    this.error = "";
    this.hideInfo();
    this.dialog.value?.show({ opener: this.trigger.value });
  }

  private deleteConfirmation(id: string, title: string, busy: boolean) {
    const label = message(
      this.deleting ? copy.deleting : copy.deletePermanently,
    );
    return html`<caffold-form-dialog
      ${drawn(this.dialog)}
      danger
      .busy=${this.deleting}
      .heading=${message(copy.deleteQuestion)}
      .keyboardId=${`bot-delete:${id}`}
      @cancel=${this.cancelDelete}
    >
      <p slot="description" class="bot-name"><bdi>${title}</bdi></p>
      <p slot="description">${message(copy.confirm)}<br>${message(copy.itCannotBeRestored)}</p>
      <p slot="description">${message(copy.preserved)}</p>
      ${this.error ? html`<p role="alert">${this.error}</p>` : nothing}
      <button
        ${this.hints.button({ id: "dialog:cancel", label: message(copy.cancel), action: ACTION_HINT_ACTION.DIALOG_BUTTON })}
        slot="actions" type="button" value="cancel" class="dialog-button" autofocus
        ?disabled=${this.deleting}
      >${inlineIcon("X", "", "icon")}${message(copy.cancel)}</button>
      <button
        ${this.hints.button({ id: "dialog:remove", label, action: ACTION_HINT_ACTION.DIALOG_BUTTON })}
        slot="actions" type="button" class="dialog-button" data-emphasis="danger"
        ?disabled=${this.deleting || busy}
        @click=${this.confirmDelete}
      >${inlineIcon("Trash2", "", "icon")}${label}</button>
    </caffold-form-dialog>`;
  }

  private cancelDelete(event: Event) {
    if (this.deleting) event.preventDefault();
  }

  private async confirmDelete() {
    const id = this.bot?.botId;
    if (!id || this.deleting) return;

    this.deleting = true;
    this.error = "";
    try {
      await deleteBot(id);
    } catch (error) {
      if (this.bot?.botId === id) {
        this.deleting = false;
        this.error = error instanceof Error ? error.message : String(error);
      }
      return;
    }

    if (!this.isConnected || this.bot?.botId !== id) return;
    this.close();
    this.dispatchEvent(
      new CustomEvent("caffold:request-tasks-route", {
        bubbles: true,
        composed: true,
        detail: { route: { kind: "bots" }, correction: true },
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-bot-header": CaffoldBotHeader;
  }
}
