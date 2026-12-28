import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { live as liveValue } from "lit/directives/live.js";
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
  deleteWorkspace,
  type MovePreview,
  moveBot,
  previewBotMove,
  previewPath,
  renameWorkspace,
  type Workspace,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  KeyboardContexts,
  mergeKeyboardNavigationContexts,
} from "#app/keyboard-navigation.js";
import {
  type CaffoldPreviewDialog,
  previewLabel,
} from "#app/pages/(task-workspace)/components/(conversation)/preview-dialog.js";
import {
  event as callAction,
  dialLabel,
  VoiceEntry,
} from "#app/pages/(task-workspace)/voice-chat/model.js";
import "#app/keyboard-navigation/components/presentation.js";
import { directionalValue, message } from "#app/localization.js";
import type { WorkspaceLiveUpdates } from "#app/pages/(task-workspace)/live-updates.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import "#components/copy-value.js";
import type { CaffoldCopyValue } from "#components/copy-value.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import "#components/segmented-control.js";
import "#components/select.js";
import { inlineIcon } from "#components/icons.js";
import type { CaffoldSegmentedControl } from "#components/segmented-control.js";
import type { CaffoldSelect } from "#components/select.js";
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
import clippedName from "#app/pages/(task-workspace)/component-styles/clipped-name.css.js";
import styles from "./bot-header.css.js";

type WorkspaceAction = "rename" | "remove" | "move";

/** Board and Files share a header. Only a Bot has a conversation, status and subscriptions. */
@customElement("caffold-bot-header")
export class CaffoldBotHeader extends CaffoldElement {
  static override styles = [
    scopedStyle(compactIconButton, ".tool"),
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(detailsPopover, ".info"),
    scopedStyle(buttonStyle, ".dialog-button"),
    scopedStyle(clippedName, ".heading"),
    styles,
  ];

  private readonly voiceEntry = new VoiceEntry(this);

  @property({ attribute: false }) accessor workspace: Workspace | null = null;
  @property({ attribute: false }) accessor groups: Workspace[] = [];
  @property({ attribute: false }) accessor bot: ActiveBot | null = null;
  @property({ type: Boolean }) accessor board = false;
  @property({ type: Boolean }) accessor files = false;
  @property({ type: Boolean }) accessor browserPrepared = false;
  @property({ attribute: false }) accessor previewCount = 0;
  @property({ attribute: false }) accessor subscribed: BotTaskList | null =
    null;
  @property({ attribute: false }) accessor schedules: BotScheduleList | null =
    null;
  @property({ attribute: false }) accessor schedulesFailed = false;
  @property({ attribute: false }) accessor live: WorkspaceLiveUpdates | null =
    null;
  @property({ attribute: false }) accessor tasksFailed = false;
  @property({ attribute: false }) accessor taskBlockedTitle: string | null =
    null;

  @state() private accessor form: WorkspaceAction | "delete" = "delete";
  @state() private accessor draft = "";
  @state() private accessor preview: MovePreview | null = null;
  @state() private accessor pending = false;
  @state() private accessor error = "";

  private readonly previews = new DrawnRef<CaffoldPreviewDialog>(this);
  @state() private accessor shownPreviewCount = 0;
  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly views = new DrawnRef<CaffoldSegmentedControl>(this);
  private readonly automation = new DrawnRef<CaffoldBotAutomation>(this);
  private readonly tasks = new DrawnRef<CaffoldBotSubscribedTasks>(this);
  private readonly trigger = new DrawnRef<HTMLButtonElement>(this);
  private readonly info = new DrawnRef<HTMLElement>(this);
  private readonly idCopy = new DrawnRef<CaffoldCopyValue>(this);
  private readonly browserIcon = new DrawnRef<HTMLElement>(this);
  private request = 0;
  private readonly actionIcons = new DrawnRefs<HTMLElement>(this);
  private readonly deleteIcon = new DrawnRef<HTMLElement>(this);
  private readonly destination = new DrawnRef<CaffoldSelect>(this);
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);

  protected override willUpdate(changes: PropertyValues<this>) {
    if (
      (changes.has("bot") &&
        (changes.get("bot")?.botId !== this.bot?.botId ||
          changes.get("bot")?.workspaceId !== this.bot?.workspaceId)) ||
      (changes.has("workspace") &&
        changes.get("workspace")?.workspaceId !== this.workspace?.workspaceId)
    ) {
      this.close();
    }
  }

  close() {
    this.previews.value?.deactivate();
    this.request++;
    this.automation.value?.close();
    this.tasks.value?.close();
    this.hideInfo();
    this.dialog.value?.close(undefined, { focusOpener: false });
    this.error = "";
    this.pending = false;
    this.preview = null;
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
      this.previews.value?.keyboardNavigationContexts() ?? [],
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
    const first = this.workspace
      ? { value: "new", label: message(copy.newBot), icon: "Plus" }
      : {
          value: "conversation",
          label: message(copy.conversation),
          icon: "MessageSquare",
        };

    this.views.value?.setSnapshot({
      label: message(this.workspace ? copy.workspace : copy.botView),
      actionVerb: message(copy.open),
      selected: this.board ? "board" : this.files ? "files" : first.value,
      choices: [
        first,
        { value: "board", label: message(copy.board), icon: "Network" },
        { value: "files", label: message(copy.files), icon: "Folder" },
      ],
    });
  }

  override render() {
    const bot = this.bot;
    const group = this.workspace;
    const subject = bot ?? group;
    if (!subject) return nothing;

    const title =
      "title" in subject ? subject.title || message(copy.newBot) : subject.name;
    const id = "botId" in subject ? subject.botId : subject.workspaceId;
    const info = message(bot ? copy.info : copy.workspace);
    const busy = bot
      ? isTaskActivelyWorking(bot) || bot.backgroundWork
      : Boolean(group?.bots.length);

    return html`
      <header>
        <h2 title=${title}><bdi class="heading">${title}</bdi></h2>
        <caffold-segmented-control ${drawn(this.views)}></caffold-segmented-control>
        <div class="tools">
          <caffold-bot-automation
            ${drawn(this.automation)}
            .botId=${bot?.botId ?? ""}
            .list=${this.schedules}
            .failed=${this.schedulesFailed}
            .live=${this.live}
          ></caffold-bot-automation>
          ${bot ? this.subscriptions(bot) : nothing}
          <button
            ${drawn(this.trigger)}
            ${this.hints.button({
              id: `${id}:details:open`,
              label: info,
              action: ACTION_HINT_ACTION.TASK_DETAILS_OPEN,
            })}
            type="button" class="tool" popovertarget="info"
            aria-label=${info} title=${info}
          >${
            bot && taskStatusView(bot)
              ? html`<caffold-conversation-status-chip .task=${bot}></caffold-conversation-status-chip>`
              : inlineIcon("Info", "", "icon")
          }</button>
        </div>
      </header>
      <div
        ${drawn(this.info)}
        ${this.keyboard.popover({ id: `${id}:details`, label: info, sessionBound: true })}
        class="info" id="info" popover="auto" aria-label=${info}
        @beforetoggle=${(event: ToggleEvent) => {
          returnPopoverFocus(event);
          if (event.target === this.info.value && event.newState === "open")
            this.shownPreviewCount = this.previewCount;
        }}
        @caffold:keyboard-session-dismiss=${this.hideInfo}
      >
        <div class="name">
          <bdi class="title">${title}</bdi>
          ${bot ? html`<span class="status">${formatTaskStatus(bot)}</span>` : nothing}
        </div>
        ${bot ? this.botActions(bot, busy) : this.workspaceActions(busy)}
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </div>
      ${
        bot
          ? html`<caffold-preview-dialog
              ${drawn(this.previews)}
              .path=${previewPath("bots", bot.botId)}
              .previewCount=${this.previewCount}
            ></caffold-preview-dialog>`
          : nothing
      }
      ${
        bot && this.form !== "move"
          ? this.deleteConfirmation(id, title, busy)
          : this.workspaceDialog(id, title, busy)
      }
    `;
  }

  private subscriptions(bot: ActiveBot) {
    return html`
      <caffold-bot-subscribed-tasks
        ${drawn(this.tasks)}
        .botId=${bot.botId}
        .list=${this.subscribed}
        .failed=${this.tasksFailed}
        .blockedTitle=${this.taskBlockedTitle}
      ></caffold-bot-subscribed-tasks>
    `;
  }

  private botActions(bot: ActiveBot, busy: boolean) {
    const label = message(copy.remove);

    return html`
      <div class="meta">
        <div class="identity">
          <span class="id-label">${message(copy.id)}</span>
          <span class="id-value" dir="ltr">${bot.botId}</span>
          <caffold-copy-value
            ${drawn(this.idCopy)}
            .value=${bot.botId} .label=${message(copy.id)}
          ></caffold-copy-value>
        </div>
        <div class="identity">
          <span class="id-label">${message(copy.workspace)}</span>
          <bdi class="workspace-value">${this.currentWorkspace?.name}</bdi>
        </div>
      </div>
      <hr>
      ${this.voiceEntry.visible ? this.callAction(bot.botId) : nothing}
      ${this.previewAction(bot.botId)}
      ${this.action(
        "move",
        message(copy.workspaceMove),
        message(copy.workspaceMoveDescription),
        "ArrowRight",
        busy || this.groups.length < 2,
      )}
      ${this.browserPrepared ? this.browserAction(bot.botId) : nothing}
      <hr>
      <button
        ${this.hints.button({
          id: `${bot.botId}:remove`,
          label,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          anchor: () => this.deleteIcon.value,
          badgeAt: "center",
        })}
        type="button" class="action"
        aria-labelledby="delete-label" aria-describedby="delete-description"
        ?disabled=${busy || this.pending}
        @click=${this.askDelete}
      >
        <span class="action-icon" ${drawn(this.deleteIcon)}>${inlineIcon("Trash2", "", "svg")}</span>
        <span class="label" id="delete-label">${label}</span>
        <span class="description" id="delete-description">${message(copy.workspaceDeleteBot)}</span>
      </button>
    `;
  }

  private workspaceActions(occupied: boolean) {
    const removeDescription = occupied
      ? copy.workspaceBlocked
      : copy.workspaceRemoveDescription;

    return html`
      <hr>
      ${this.action(
        "rename",
        message(copy.workspaceRename),
        message(copy.workspaceRenameDescription),
        "Pencil",
      )}
      <hr>
      ${this.action(
        "remove",
        message(copy.workspaceRemove),
        message(removeDescription),
        "Trash2",
        occupied,
      )}
    `;
  }

  private action(
    form: WorkspaceAction,
    label: string,
    description: string,
    icon: string,
    disabled = false,
  ) {
    const id = `workspace:${form}`;
    const labelId = `${form}-label`;
    const descriptionId = `${form}-description`;

    return html`
      <button
        ${this.hints.button({
          id,
          label,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          anchor: () => this.actionIcons.get(id),
          badgeAt: "center",
        })}
        type="button" class="action"
        aria-labelledby=${labelId} aria-describedby=${descriptionId}
        ?disabled=${disabled || this.pending}
        @click=${() => void this.ask(form)}
      >
        <span class="action-icon" ${drawn(this.actionIcons.of(id))}>${inlineIcon(icon, "", "svg")}</span>
        <span class="label" id=${labelId}>${label}</span>
        <span class="description" id=${descriptionId}>${description}</span>
      </button>
    `;
  }

  private previewAction(botId: string) {
    if (!this.shownPreviewCount) return nothing;
    const id = `${botId}:previews`;
    const label = previewLabel(this.shownPreviewCount);
    return html`
      <button
        ${this.hints.button({
          id,
          label: label.text,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          anchor: () => this.actionIcons.get(id),
          badgeAt: "center",
        })}
        type="button" class="action"
        aria-labelledby="preview-label" aria-describedby="preview-description"
        @click=${() => {
          this.hideInfo();
          this.previews.value?.open(this.trigger.value);
        }}
      >
        <span class="action-icon" ${drawn(this.actionIcons.of(id))}>
          ${inlineIcon("AppWindow", "", "svg")}
        </span>
        <span class="label" id="preview-label">${label.content}</span>
        <span class="description" id="preview-description">${message(copy.previewDescription)}</span>
      </button>
    `;
  }

  private callAction(botId: string) {
    const id = `${botId}:call`;
    const label = dialLabel();
    return html`
      <button
        ${this.hints.button({
          id,
          label,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          anchor: () => this.actionIcons.get(id),
          badgeAt: "center",
        })}
        type="button" class="action"
        aria-labelledby="call-label" aria-describedby="call-description"
        @click=${() => {
          this.hideInfo();
          callAction(this, "dial", botId, this.trigger.value);
        }}
      >
        <span class="action-icon" ${drawn(this.actionIcons.of(id))}>${inlineIcon("Phone", "", "svg")}</span>
        <span class="label" id="call-label">${label}</span>
        <span class="description" id="call-description">${message(copy.callDescription)}</span>
      </button>
    `;
  }

  private browserAction(botId: string) {
    const label = message(copy.browser);
    return html`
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

  private get currentWorkspace() {
    return this.groups.find(
      (group) => group.workspaceId === this.bot?.workspaceId,
    );
  }

  private get destinations() {
    return this.groups.filter(
      (group) => group.workspaceId !== this.bot?.workspaceId,
    );
  }

  private async ask(form: WorkspaceAction) {
    const request = ++this.request;
    this.form = form;
    this.error = "";
    this.preview = null;
    this.draft = "";
    if (form === "rename") this.draft = this.workspace?.name ?? "";
    if (form === "move") this.draft = this.destinations[0]?.workspaceId ?? "";

    this.hideInfo();
    this.performUpdate();
    // The native select can take focus after its slot has been drawn.
    if (form === "move") await this.destination.value?.updateComplete;
    if (request !== this.request || !this.isConnected) return;

    this.dialog.value?.show({ opener: this.trigger.value });
    if (form === "move" && this.bot) void this.readImpact(this.bot, request);
  }

  private async readImpact(bot: ActiveBot, request: number) {
    try {
      const preview = await previewBotMove(bot.botId);
      if (request === this.request && preview.workspaceId === bot.workspaceId) {
        this.preview = preview;
      }
    } catch (error) {
      if (request === this.request) this.error = (error as Error).message;
    }
  }

  private workspaceDialog(id: string, title: string, busy: boolean) {
    const removing = this.form === "remove";
    const moving = this.form === "move";
    const target = this.destinations.find(
      (group) => group.workspaceId === this.draft,
    );

    let heading = message(copy.workspaceRename);
    let label = message(copy.workspaceSave);
    let icon = "Save";
    let disabled = !this.draft.trim();
    if (moving) {
      heading = message(copy.workspaceMove);
      label = target
        ? message(copy.moveTo, { name: directionalValue(target.name) })
        : heading;
      icon = "ArrowRight";
      disabled = busy || !this.preview || !target;
    } else if (removing) {
      heading = message(copy.workspaceRemove);
      label = heading;
      icon = "Trash2";
      disabled = busy;
    }

    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        .heading=${heading}
        .keyboardId=${`${this.form}:${id}`}
        .busy=${this.pending}
        ?divided=${!removing}
        ?danger=${removing}
        @cancel=${this.cancelDialog}
      >
        ${this.formFields(title, target)}
        ${this.error ? html`<p role="alert">${this.error}</p>` : nothing}
        <button
          ${this.hints.button({ id: "workspace:cancel", label: message(copy.cancel), action: ACTION_HINT_ACTION.DIALOG_BUTTON })}
          slot="actions" class="dialog-button" type="button" value="cancel"
          ?disabled=${this.pending} ?autofocus=${removing}
        >${inlineIcon("X", "", "icon")}${message(copy.cancel)}</button>
        <button
          ${this.hints.button({ id: "workspace:save", label, action: ACTION_HINT_ACTION.DIALOG_BUTTON })}
          slot="actions" class="dialog-button" type="button"
          data-emphasis=${removing ? "danger" : "primary"}
          ?disabled=${this.pending || disabled} title=${label}
          @click=${() => this.save(id)}
        >${inlineIcon(icon, "", "icon")}<span>${label}</span></button>
      </caffold-form-dialog>
    `;
  }

  private formFields(title: string, target?: Workspace) {
    if (this.form === "move") return this.moveFields(title, target);
    if (this.form === "remove") {
      return html`
        <p slot="description" class="bot-name"><bdi>${title}</bdi></p>
        <p slot="description">${message(copy.workspaceWarning)}</p>
      `;
    }

    const label = message(copy.workspace);
    return html`
      <p slot="description">${message(copy.workspaceRenameEffect)}</p>
      <form class="field" @submit=${this.rename}>
        <label for="workspace-name">${label}</label>
        <input
          ${this.hints.textbox({ id: "workspace:name", label, action: ACTION_HINT_ACTION.DIALOG_TEXTBOX_FOCUS })}
          id="workspace-name" type="text" dir="auto" autofocus
          autocomplete="off" spellcheck="false"
          .value=${liveValue(this.draft)} ?disabled=${this.pending}
          @input=${this.updateDraft}
        >
      </form>
    `;
  }

  private rename(event: SubmitEvent) {
    event.preventDefault();
    if (this.workspace && this.draft.trim())
      void this.save(this.workspace.workspaceId);
  }

  private moveFields(title: string, target?: Workspace) {
    const label = message(copy.destination);
    const schedules = this.preview?.schedules ?? [];

    return html`
      <p slot="description" class="bot-name"><bdi>${title}</bdi></p>
      <dl class="summary">
        <div>
          <dt>${message(copy.workspace)}</dt>
          <dd><bdi>${this.currentWorkspace?.name}</bdi></dd>
        </div>
      </dl>
      <div class="field">
        <label for="move-to">${label}</label>
        <caffold-select ${drawn(this.destination)}>
          <select
            ${this.hints.select({ id: "workspace:target", label, action: ACTION_HINT_ACTION.CONTROL_SELECT_OPEN })}
            id="move-to" autofocus ?disabled=${this.pending}
            @change=${this.updateDraft}
          >
            ${target ? nothing : html`<option disabled selected value=""></option>`}
            ${this.destinations.map(
              (group) => html`
            <option value=${group.workspaceId} ?selected=${this.draft === group.workspaceId}>${group.name}</option>
          `,
            )}</select>
        </caffold-select>
      </div>
      <section class="impact">
        ${target ? html`<p>${message(copy.workspaceEffect, { name: directionalValue(target.name) })}</p>` : nothing}
        ${
          schedules.length
            ? html`
          <h3>${message(copy.workspaceUnlink)} · ${schedules.length}</h3>
          ${schedules.map(([, name]) => html`<p><bdi>${name}</bdi></p>`)}
        `
            : nothing
        }
      </section>
    `;
  }

  private updateDraft(event: Event) {
    this.draft = (event.target as HTMLInputElement | HTMLSelectElement).value;
  }

  private async save(id: string) {
    if (this.pending) return;
    const request = ++this.request;
    const form = this.form;
    this.pending = true;
    this.error = "";

    try {
      if (form === "rename") await renameWorkspace(id, this.draft);
      if (form === "move" && this.preview)
        await moveBot(id, this.draft, this.preview);
      if (form === "remove") await deleteWorkspace(id);

      if (request !== this.request || !this.isConnected) return;
      this.dialog.value?.close();
      if (form === "remove") this.returnToList();
    } catch (error) {
      if (request !== this.request) return;
      this.error = (error as Error).message;
      if (form === "move" && this.bot) {
        this.preview = null;
        await this.readImpact(this.bot, request);
      }
    } finally {
      if (request === this.request) this.pending = false;
    }
  }

  private askDelete() {
    this.request++;
    this.form = "delete";
    this.performUpdate();
    this.error = "";
    this.hideInfo();
    this.dialog.value?.show({ opener: this.trigger.value });
  }

  private get upcoming() {
    return (
      this.schedules?.schedules.filter((row) => row.botId === this.bot?.botId)
        .length ?? 0
    );
  }

  private deleteConfirmation(id: string, title: string, busy: boolean) {
    const label = message(
      this.pending ? copy.deleting : copy.deletePermanently,
    );
    return html`<caffold-form-dialog
      ${drawn(this.dialog)}
      danger
      .busy=${this.pending}
      .heading=${message(copy.deleteQuestion)}
      .keyboardId=${`bot-delete:${id}`}
      @cancel=${this.cancelDialog}
    >
      <p slot="description" class="bot-name"><bdi>${title}</bdi></p>
      <p slot="description">${message(copy.workspaceDeleteBot)}<br>${message(copy.itCannotBeRestored)}</p>
      <p slot="description">${message(copy.preserved)}</p>
      ${this.upcoming ? html`<p slot="description">${message(copy.workspaceUpcoming)} · ${this.upcoming}<br>${message(copy.workspaceTransfer)}</p>` : nothing}
      ${this.error ? html`<p role="alert">${this.error}</p>` : nothing}
      <button
        ${this.hints.button({ id: "dialog:cancel", label: message(copy.cancel), action: ACTION_HINT_ACTION.DIALOG_BUTTON })}
        slot="actions" type="button" value="cancel" class="dialog-button" autofocus
        ?disabled=${this.pending}
      >${inlineIcon("X", "", "icon")}${message(copy.cancel)}</button>
      <button
        ${this.hints.button({ id: "dialog:remove", label, action: ACTION_HINT_ACTION.DIALOG_BUTTON })}
        slot="actions" type="button" class="dialog-button" data-emphasis="danger"
        ?disabled=${this.pending || busy}
        @click=${this.confirmDelete}
      >${inlineIcon("Trash2", "", "icon")}${label}</button>
    </caffold-form-dialog>`;
  }

  private cancelDialog(event: Event) {
    if (this.pending) event.preventDefault();
  }

  private async confirmDelete() {
    const id = this.bot?.botId;
    if (!id || this.pending) return;

    this.pending = true;
    this.error = "";
    try {
      await deleteBot(id);
    } catch (error) {
      if (this.bot?.botId === id) {
        this.pending = false;
        this.error = error instanceof Error ? error.message : String(error);
      }
      return;
    }

    if (!this.isConnected || this.bot?.botId !== id) return;
    this.close();
    this.returnToList();
  }

  private returnToList() {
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
