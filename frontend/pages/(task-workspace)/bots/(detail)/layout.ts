import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
  withActionHintOcclusionRoots,
} from "#app/action-hints.js";
import {
  type ActiveBot,
  type BotDestination,
  type BotScheduleList,
  type BotTaskList,
  type TaskDetail,
  type TaskResponseError,
  taskAbsence,
  taskResponseError,
  type Workspace,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { localizedError, message } from "#app/localization.js";
import {
  botFilesRoute,
  type ParsedRoute,
  routeUrl,
} from "#app/navigation-routes.js";
import { CAFFOLD_ORIGIN_REACHABLE_EVENT } from "#app/origin-reachability.js";
import { scopedStyle } from "#app/scoped-style.js";
import { mergeScrollSurfaceScopes } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "#components/loading-text.js";
import {
  isTaskActivelyWorking,
  isTaskTransportStale,
} from "#app/pages/(task-workspace)/runtime-state.js";
import type { ComposerSubmission } from "../../components/(conversation)/composer.js";
import {
  type CaffoldConversationPane,
  type ConversationPaneIntent,
  ConversationState,
} from "../../components/(conversation)/conversation-pane.js";
import { TaskDetailSession } from "../../conversation-session.js";
import type {
  LiveSubscription,
  WorkspaceLiveUpdates,
} from "../../live-updates.js";
import "../../components/(conversation)/floating-conversation.js";
import type { CaffoldFloatingConversation } from "../../components/(conversation)/floating-conversation.js";
import "../../components/browser-view.js";
import type { CaffoldBrowserView } from "../../components/browser-view.js";
import "../new/page.js";
import type { CaffoldBotNew } from "../new/page.js";
import "./components/bot-header.js";
import type { CaffoldBotHeader } from "./components/bot-header.js";
import "./components/handoff-dialog.js";
import type { CaffoldBotHandoffDialog } from "./components/handoff-dialog.js";
import "./board/page.js";
import type { CaffoldBotBoard } from "./board/page.js";
import "./files/page.js";
import type { CaffoldBotFiles } from "./files/page.js";
import { copy } from "./layout.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import clippedName from "#app/pages/(task-workspace)/component-styles/clipped-name.css.js";
import styles from "./layout.css.js";

const NO_BOTS: ActiveBot[] = [];
const BOT_MISSING = localizedError(copy.botNotFound);
const WORKSPACE_MISSING = localizedError(copy.workspaceNotFound);

@customElement("caffold-bot-detail")
export class CaffoldBotDetail extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".retry"),
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(clippedName, ".absence-title"),
    styles,
  ];

  private readonly header = new DrawnRef<CaffoldBotHeader>(this);
  private readonly pane = new DrawnRef<CaffoldConversationPane>(this);
  @property({ attribute: false }) accessor groups: Workspace[] = [];
  @state() private accessor workspace: Workspace | null = null;
  private readonly fresh = new DrawnRef<CaffoldBotNew>(this);
  private readonly board = new DrawnRef<CaffoldBotBoard>(this);
  @state() private accessor boardRoute: ParsedRoute | null = null;
  private boardLink?: symbol;
  private readonly files = new DrawnRef<CaffoldBotFiles>(this);
  private readonly card = new DrawnRef<CaffoldFloatingConversation>(this);
  private readonly viewer = new DrawnRef<CaffoldBrowserView>(this);
  private readonly handoff = new DrawnRef<CaffoldBotHandoffDialog>(this);
  private readonly hints = new ActionHints(this);

  private bot: ActiveBot | null = null;
  @state() private accessor browser = false;
  @state() private accessor fileRoute: ParsedRoute | null = null;
  private request = "";
  private error: TaskResponseError | null = null;
  @property({ attribute: false }) accessor taskBlockedTitle: string | null =
    null;
  @state() private accessor subscribed: BotTaskList | null = null;
  @state() private accessor tasksFailed = false;
  @state() private accessor schedules: BotScheduleList | null = null;
  @state() private accessor schedulesFailed = false;
  private scheduleList: LiveSubscription | null = null;
  private taskList: LiveSubscription | null = null;
  live!: WorkspaceLiveUpdates;
  create?: (
    submission: Partial<ComposerSubmission>,
    destination?: BotDestination,
  ) => Promise<void>;

  private readonly conversation: ConversationState = new ConversationState({
    pane: () => this.pane.value,
    workspaceId: () => this.bot?.workspaceId,
    fileHref: (taskId, { taskRelativePath }) => {
      if (
        !this.bot ||
        taskId !== this.bot.taskId ||
        !taskRelativePath.startsWith("files/")
      )
        return null;
      const route = botFilesRoute(this.bot.workspaceId, {
        botId: this.bot.botId,
        path: taskRelativePath.slice("files/".length),
      });
      return route.path ? routeUrl(route) : null;
    },
    draw: () => this.draw(),
    received: (_detail, error) => {
      this.error = error ? taskResponseError(error) : null;
    },
    reportAbsence: (taskId, error) => {
      const absence = taskAbsence(error);
      if (absence) this.session.subjectGone(taskId, absence);
      return Boolean(absence);
    },
    retry: () => void this.retry(),
    visible: () => this.visible,
    cwd: () => "",
    transport: () => this.session.state,
    detailError: () => this.error,
    unavailableReason: () => "",
    allowHandoff: () => this.canHandoff(),
  });

  private readonly session: TaskDetailSession = new TaskDetailSession({
    subscribe: (id, listener) => this.live.subscribeTaskDetail(id, listener),
    onTaskSync: (message) => this.conversation.applyTaskStreamSync(message),
    onTaskState: (message) => this.conversation.applyTaskStreamState(message),
    onTaskEvent: (message) => this.conversation.applyTaskStreamEvent(message),
    onFallbackDetail: (detail, context) =>
      this.conversation.applyTaskFallbackDetail(detail, context),
    onStateChange: () => this.draw(),
    onSubjectAbsent: () => this.unavailable(),
  });

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener(
      CAFFOLD_ORIGIN_REACHABLE_EVENT,
      this.conversation.originReachable,
    );
  }

  override disconnectedCallback() {
    window.removeEventListener(
      CAFFOLD_ORIGIN_REACHABLE_EVENT,
      this.conversation.originReachable,
    );
    this.deactivate();
    this.conversation.disconnect();
    super.disconnectedCallback();
  }

  private get detail() {
    const detail = this.conversation.metadata.current;
    return this.bot &&
      detail?.task?.botId === this.bot.botId &&
      detail.task.taskId === this.bot.taskId
      ? detail
      : null;
  }

  private get creating() {
    return Boolean(this.workspace && !this.boardRoute && !this.fileRoute);
  }

  private get boardBots() {
    const id = this.boardRoute?.workspaceId;
    return this.groups.find((w) => w.workspaceId === id)?.bots ?? NO_BOTS;
  }

  get boardOpen() {
    return Boolean(this.boardRoute);
  }

  get filesOpen() {
    return Boolean(this.fileRoute);
  }

  get browserOpen() {
    return this.browser;
  }

  private get visible(): boolean {
    return Boolean(
      this.bot && !this.hidden && (!this.floating || this.card.value?.open),
    );
  }

  // Board, Files and the browser keep the conversation in the floating card.
  private get floating() {
    return Boolean(this.browser || this.boardRoute || this.fileRoute);
  }

  private canHandoff(): boolean {
    const task = this.detail?.task;
    return Boolean(
      task &&
        !isTaskActivelyWorking(task) &&
        !isTaskTransportStale(this.session.state),
    );
  }

  sidePane() {
    return this.fileRoute ? this.files.value?.sidePane() : null;
  }

  async open(bot: ActiveBot, route: ParsedRoute, linkNavigation?: symbol) {
    const same =
      bot.botId === this.bot?.botId &&
      bot.taskId === this.bot?.taskId &&
      bot.workspaceId === this.bot?.workspaceId;
    if (!same)
      this.deactivate(
        Boolean(
          route.board && this.boardRoute?.workspaceId === bot.workspaceId,
        ),
      );
    this.bot = bot;

    if (this.fileRoute && !route.files) this.files.value?.deactivate();
    const files = route.files ? route : null;
    // A Files route always names its file and view, if only as "", so entering
    // or leaving Files changes them too.
    const moved =
      Boolean(route.board && (route.issue || route.list || route.box)) ||
      files?.path !== this.fileRoute?.path ||
      files?.view !== this.fileRoute?.view;
    if (moved && this.card.value?.sheet) this.card.value.fold();

    this.boardRoute = route.board ? route : null;
    this.boardLink = linkNavigation;
    this.browser = Boolean(route.browser);
    this.request = route.request ?? "";
    this.fileRoute = files;

    if (!same) this.activate(bot);
    if (this.fileRoute) {
      // Capture the visible list before the phone header yields its height to the file.
      if (!this.files.value) this.performUpdate();
      this.files.value?.open(this.fileRoute);
      this.draw();
    } else if (route.board || this.session.taskId === bot.taskId) {
      this.visibleChanged();
    } else {
      await this.load(bot);
    }
  }

  openWorkspace(group: Workspace, route: ParsedRoute, link?: symbol) {
    if (group.workspaceId !== this.workspace?.workspaceId) {
      this.deactivate(
        Boolean(
          route.board && this.boardRoute?.workspaceId === group.workspaceId,
        ),
      );
      this.followSchedules(group.workspaceId);
    }

    if (this.creating && !route.new) this.fresh.value?.deactivate();

    this.workspace = group;
    if (this.fileRoute && !route.files) this.files.value?.deactivate();
    const changed = this.fileRoute !== route;
    this.fileRoute = route.files ? route : null;
    this.boardRoute = route.board ? route : null;
    this.boardLink = link;

    this.draw();
    if (changed && this.fileRoute) this.files.value?.open(this.fileRoute);
  }

  private changeView(
    event: HTMLElementEventMap["caffold:segmented-control-intent"],
  ) {
    event.stopPropagation();
    const id = this.bot?.botId;
    const view = event.detail.value;
    const workspaceId = this.bot?.workspaceId ?? this.workspace?.workspaceId;
    if (!workspaceId) return;

    let route: ParsedRoute;
    if (view === "files") {
      route = botFilesRoute(workspaceId, { botId: id });
    } else if (view === "board") {
      route = { kind: "bots", workspaceId, botId: id, board: true };
    } else if (this.workspace) {
      route = { kind: "bots", workspaceId, new: true };
    } else {
      route = { kind: "bots", botId: id };
    }

    this.dispatchEvent(
      new CustomEvent("caffold:request-tasks-route", {
        bubbles: true,
        composed: true,
        detail: { route },
      }),
    );
  }

  // Keep the conversation on a list refresh unless the bot changed workspaces.
  updateBot(bot: ActiveBot) {
    if (this.bot?.botId !== bot.botId) return;
    if (bot.workspaceId !== this.bot.workspaceId) {
      void this.open(bot, {
        kind: "bots",
        botId: bot.botId,
        browser: this.browser,
      });
      return;
    }
    this.bot = bot;
    this.draw();
  }

  private async load(bot: ActiveBot) {
    this.error = null;
    this.conversation.beginRead(bot.taskId);
    this.draw();
    const outcome = await this.session.open(bot.taskId);
    if (outcome.stale || this.bot?.botId !== bot.botId || outcome.absence)
      return;
    if (!outcome.ok) this.error = taskResponseError(outcome.error);
    else if (!this.detail) this.error = BOT_MISSING;
    if (!this.detail?.historyLoading)
      this.conversation.finishInitialConversationLoad(bot.taskId);
    this.draw();
  }

  adopt(
    bot: ActiveBot,
    detail: TaskDetail,
    submission: Partial<ComposerSubmission>,
  ) {
    this.deactivate();
    this.bot = bot;
    this.activate(bot);

    if (
      !this.conversation.applyCanonicalTaskDetail(bot.taskId, detail, {
        resetRevision: true,
        updateKind: "bottom",
      })
    )
      return false;
    if (!this.pane.value?.adoptSubmission(bot.taskId, submission)) return false;
    void this.session.attach(bot.taskId);
    return true;
  }

  // Both lists follow the Bot across views, even on a direct visit to Files
  // where the conversation session may never open.
  private activate(bot: ActiveBot) {
    this.conversation.activate(bot.taskId);

    this.taskList = this.live.subscribeBotTaskList(bot.botId, {
      onEvent: (type, payload) => {
        if (type !== "bot-task-list-snapshot") return;
        const list = payload as BotTaskList;
        if (list?.botId !== bot.botId || this.bot?.botId !== bot.botId) return;
        this.subscribed = list;
        this.tasksFailed = false;
      },
      onError: (_, options) => {
        if (options?.closed || options?.exhausted) this.tasksFailed = true;
      },
    });

    this.followSchedules(bot.workspaceId);
  }

  private followSchedules(workspaceId: string) {
    if (this.scheduleList) return;
    this.scheduleList = this.live.subscribeWorkspaceScheduleList(workspaceId, {
      onEvent: (type, payload) => {
        if (type !== "workspace-schedule-list-snapshot") return;
        const list = payload as BotScheduleList;
        if (
          list?.workspaceId !== workspaceId ||
          workspaceId !== (this.bot?.workspaceId ?? this.workspace?.workspaceId)
        )
          return;
        this.schedules = list;
        this.schedulesFailed = false;
      },
      onError: (_, options) => {
        if (options?.closed || options?.exhausted) this.schedulesFailed = true;
      },
    });
  }

  private retrySchedules() {
    this.live.retry();
    if (this.scheduleList?.retry()) this.schedulesFailed = false;
  }

  private retryTasks() {
    this.live.retry();
    if (this.taskList?.retry()) this.tasksFailed = false;
  }

  unavailable(subject: "bot" | "workspace" = "bot") {
    this.deactivate();
    this.error = subject === "workspace" ? WORKSPACE_MISSING : BOT_MISSING;
    this.draw();
  }

  deactivate(keepBoard = false) {
    this.fresh.value?.deactivate();
    this.files.value?.deactivate();
    this.fileRoute = null;
    if (!keepBoard) this.boardRoute = null;
    this.boardLink = undefined;
    if (!keepBoard) {
      this.scheduleList?.close();
      this.scheduleList = null;
      this.schedules = null;
      this.schedulesFailed = false;
    }

    this.taskList?.close();
    this.taskList = null;
    this.subscribed = null;
    this.tasksFailed = false;
    this.bot = null;
    this.workspace = null;
    this.browser = false;
    this.request = "";
    this.error = null;
    this.header.value?.close();
    this.handoff.value?.deactivate();
    this.conversation.leave();
    this.session.deactivate();
    this.pane.value?.deactivate();
    this.draw();
  }

  suspend() {
    this.board.value?.suspend();
    this.files.value?.deactivate();
    this.conversation.suspend();
    this.session.suspend();
  }

  async recover() {
    if (!this.bot && !this.workspace) return;
    this.board.value?.recover();
    if (this.fileRoute) this.files.value?.open(this.fileRoute);
    if (!this.session.taskId) return;
    const outcome = await this.session.recover();
    if (!outcome.ok && !outcome.stale && !outcome.absence) throw outcome.error;
    this.visibleChanged();
  }

  private async retry() {
    if (!this.bot) return;
    this.live.retry();
    await this.load(this.bot);
  }

  private visibleChanged() {
    this.draw();
    if (!this.visible || !this.bot) return;
    // Files opens without the conversation, which its card reads when first
    // opened.
    if (this.session.taskId !== this.bot.taskId) {
      void this.load(this.bot);
      return;
    }
    this.pane.value?.reconcileViewportResize();
    this.conversation.markDisplayedTaskSeen(this.bot.taskId, this.detail?.task);
  }

  private paneIntent(event: CustomEvent<ConversationPaneIntent>) {
    const intent = event.detail;
    if (intent.type === "handoff") {
      event.stopPropagation();
      if (this.bot && this.canHandoff())
        void this.handoff.value?.open(
          { botId: this.bot.botId, targetProvider: intent.provider },
          intent.opener,
        );
      return;
    }
    this.conversation.paneIntent(event);
  }

  private get scopeId() {
    return this.workspace
      ? `workspace:${this.workspace.workspaceId}`
      : `bot:${this.bot?.botId}`;
  }

  actionHintScope() {
    const { scopeId } = this;
    const pull = { scopeId, clipRoots: [this] };
    return mergeActionHintScopes(
      { mutationRoots: [this, this.renderRoot] },
      this.hints.scope(pull),
      this.header.value?.actionHintScope(pull),
      this.creating ? this.fresh.value?.actionHintScope() : null,
      withActionHintOcclusionRoots(
        this.board.value?.actionHintScope(pull),
        this.card.value?.actionHintOcclusionRoots() ?? [],
      ),
      this.fileRoute ? this.files.value?.actionHintScope(scopeId) : null,
      this.card.value?.actionHintScope(pull),
      this.viewer.value?.actionHintScope(pull),
      this.handoff.value?.actionHintScope(),
      this.visible ? this.pane.value?.actionHintScope(scopeId, this) : null,
    );
  }

  keyboardNavigationContexts() {
    const { scopeId } = this;
    return mergeKeyboardNavigationContexts(
      this.header.value?.keyboardNavigationContexts(scopeId) ?? [],
      this.creating
        ? (this.fresh.value?.keyboardNavigationContexts() ?? [])
        : [],
      this.board.value?.keyboardNavigationContexts(scopeId) ?? [],
      this.handoff.value?.keyboardNavigationContexts() ?? [],
      this.fileRoute
        ? (this.files.value?.keyboardNavigationContexts(scopeId) ?? [])
        : [],
      this.viewer.value?.keyboardNavigationContexts() ?? [],
      this.visible
        ? (this.pane.value?.keyboardNavigationContexts(scopeId) ?? [])
        : [],
    );
  }

  editingEscapeTarget(editable: Element | null) {
    return this.card.value?.editingEscapeTarget(editable) ?? null;
  }

  scrollSurfaceScope() {
    return mergeScrollSurfaceScopes(
      this.creating ? this.fresh.value?.scrollSurfaceScope() : null,
      this.fileRoute ? this.files.value?.scrollSurfaceScope() : null,
      this.board.value?.scrollSurfaceScope(),
      this.viewer.value?.scrollSurfaceScope(),
      this.visible ? this.pane.value?.scrollSurfaceScope() : null,
    );
  }

  private draw() {
    if (!this.isConnected) return;
    this.requestUpdate();
    this.performUpdate();
    const bot = this.bot;
    this.card.value?.setSnapshot({
      subjectKey: bot?.botId ?? "",
      presentation: bot ? (this.floating ? "floating" : "docked") : "hidden",
      // Files may not have read the conversation yet. The Bot list row
      // carries the same Task's state.
      unseen: Boolean((this.detail?.task ?? bot)?.unseen),
    });
    if (bot) this.conversation.present(Boolean(this.detail), "", this.live);
    this.handoff.value?.retainFor(this.visible ? bot?.botId : undefined);
  }

  private browserAccepted(
    event: HTMLElementEventMap["caffold:browser-request-accepted"],
  ) {
    const { taskId, requestId } = event.detail;
    if (
      !this.browser ||
      this.bot?.taskId !== taskId ||
      this.request !== requestId
    )
      return;
    this.dispatchEvent(
      new CustomEvent("caffold:request-tasks-route", {
        bubbles: true,
        composed: true,
        detail: {
          route: { kind: "bots", botId: this.bot.botId, browser: true },
          correction: true,
        },
      }),
    );
  }

  protected override updated(changed: PropertyValues) {
    if (
      changed.has("boardRoute") ||
      changed.has("browser") ||
      changed.has("fileRoute")
    ) {
      this.dispatchEvent(
        new CustomEvent("caffold:bots-presentation-change", {
          bubbles: true,
          composed: true,
        }),
      );
    }
  }

  // Keep a draft across Board and Files, scoped to the workspace that
  // would receive the first prompt.
  private newBot() {
    const group = this.workspace;
    if (!group || (!this.creating && !this.fresh.value)) return nothing;

    return keyed(
      group.workspaceId,
      html`<caffold-bot-new
        ${drawn(this.fresh)}
        .workspace=${group}
        .create=${this.create}
        .disabled=${this.taskBlockedTitle !== null}
        ?hidden=${!this.creating}
      ></caffold-bot-new>`,
    );
  }

  override render() {
    const bot = this.bot;
    const detail = this.detail;
    const loading =
      bot && !this.error && (!detail || this.conversation.waitingForHistory);
    const workspaceMissing = this.error === WORKSPACE_MISSING;
    const missing =
      !this.fileRoute &&
      !detail &&
      (workspaceMissing || this.error === BOT_MISSING);
    const retry = bot
      ? html`<button type="button" class="retry" ${this.hints.button({ id: "retry", label: message(copy.retry), action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })} @click=${this.retry}>${inlineIcon("RefreshCw", "", "icon")}${message(copy.retry)}</button>`
      : nothing;

    let header: TemplateResult | typeof nothing = nothing;
    let notice: TemplateResult | typeof nothing = nothing;
    if (missing) {
      const heading = message(
        workspaceMissing ? copy.workspaceNotFound : copy.botNotFound,
      );
      const title = workspaceMissing
        ? message(copy.unavailableWorkspace)
        : bot?.title.trim() || message(copy.unavailableBot);
      const record = workspaceMissing ? copy.noWorkspaceRecord : copy.noRecord;

      header = html`<header class="absence-header"><h2 title=${title}><bdi class="absence-title">${title}</bdi></h2></header>`;
      notice = html`<section class="absence">
        <div class="absence-content">
          <div class="absence-heading" role="status">
            <span class="absence-icon-slot">${inlineIcon("TriangleAlert", heading, "absence-icon")}</span>
            <h3>${heading}</h3>
          </div>
          <div class="absence-description">
            <p>${message(record)}</p>
            <p>${message(copy.deletedOrWrongLink)}</p>
          </div>
          ${retry}
        </div>
      </section>`;
    } else {
      if ((bot || this.workspace) && !this.browser)
        header = html`<caffold-bot-header ${drawn(this.header)}
          .workspace=${this.workspace} .groups=${this.groups}
          .files=${Boolean(this.fileRoute)}
          .board=${this.boardOpen}
          .taskBlockedTitle=${this.taskBlockedTitle}
          .schedules=${this.schedules}
          .schedulesFailed=${this.schedulesFailed}
          .live=${this.live}
          @caffold:retry-bot-schedules=${this.retrySchedules}
          .subscribed=${this.subscribed}
          .tasksFailed=${this.tasksFailed}
          @caffold:retry-bot-tasks=${this.retryTasks}
          ?data-file-open=${Boolean(this.fileRoute?.path)}
          @caffold:segmented-control-intent=${this.changeView}
          .bot=${detail?.task ? { ...bot, ...detail.task } : bot}
          .previewCount=${detail?.previewCount ?? 0}
          .browserPrepared=${Boolean(detail?.browserPrepared)}></caffold-bot-header>`;

      if (!this.fileRoute && !this.boardRoute && this.error && !detail)
        notice = html`<section class="load-error" role="alert">
          <p>${message(copy.conversationUnavailable)}</p>
          <p class="reason">${this.error.message}</p>
          ${retry}
        </section>`;
    }

    return html`
      ${header}
      <div class="body" ?data-browser=${this.browser} ?data-board=${this.boardOpen} ?data-files=${this.filesOpen}>
        ${this.newBot()}
        ${
          this.boardRoute
            ? html`<caffold-bot-board
                ${drawn(this.board)}
                .workspaceId=${this.boardRoute.workspaceId}
                .bots=${this.boardBots}
                .fromBot=${Boolean(bot)}
                .live=${this.live}
                .issue=${this.boardRoute.issue ?? ""}
                .list=${this.boardRoute.list ?? ""}
                .box=${this.boardRoute.box ?? ""}
                .navigation=${this.boardLink}
                .schedules=${this.schedules}
                .schedulesFailed=${this.schedulesFailed}
                .blockedTitle=${this.taskBlockedTitle}
                @caffold:retry-bot-schedules=${this.retrySchedules}
              ></caffold-bot-board>`
            : nothing
        }
        ${this.browser && bot ? html`<caffold-browser-view ${drawn(this.viewer)} .session=${{ taskId: bot.taskId, request: this.request }} @caffold:browser-request-accepted=${this.browserAccepted}></caffold-browser-view>` : nothing}
        ${
          (bot || this.workspace) && (this.fileRoute || this.files.value)
            ? html`<caffold-bot-files
          ${drawn(this.files)} .live=${this.live} ?hidden=${!this.fileRoute}
        ></caffold-bot-files>`
            : nothing
        }
        <caffold-floating-conversation ${drawn(this.card)} @caffold:floating-conversation-change=${this.visibleChanged}>
          <caffold-conversation-pane ${drawn(this.pane)} ?hidden=${!detail}
            @caffold:conversation-pane-intent=${this.paneIntent}
            @caffold:composer-options-ended=${(event: HTMLElementEventMap["caffold:composer-options-ended"]) => this.conversation.composerOptionsEnded(event)}
          ></caffold-conversation-pane>
          ${loading ? html`<caffold-loading-text>${message(copy.loadingConversation)}</caffold-loading-text>` : nothing}
        </caffold-floating-conversation>
        ${notice}
      </div>
      <caffold-bot-handoff-dialog ${drawn(this.handoff)} .create=${this.create}></caffold-bot-handoff-dialog>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-bot-detail": CaffoldBotDetail;
  }
}
