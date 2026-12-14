import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type ActiveBot,
  type TaskDetail,
  type TaskResponseError,
  taskAbsence,
  taskResponseError,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { localizedError, message } from "#app/localization.js";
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
import type { WorkspaceLiveUpdates } from "../../live-updates.js";
import "../../components/(conversation)/floating-conversation.js";
import type { CaffoldFloatingConversation } from "../../components/(conversation)/floating-conversation.js";
import "../../components/browser-view.js";
import type { CaffoldBrowserView } from "../../components/browser-view.js";
import "./components/bot-header.js";
import type { CaffoldBotHeader } from "./components/bot-header.js";
import "./components/handoff-dialog.js";
import type { CaffoldBotHandoffDialog } from "./components/handoff-dialog.js";
import { copy } from "./layout.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./layout.css.js";

const BOT_MISSING = localizedError(copy.botNotFound);

@customElement("caffold-bot-detail")
export class CaffoldBotDetail extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".retry"),
    scopedStyle(actionIcon, ".icon"),
    styles,
  ];
  private readonly header = new DrawnRef<CaffoldBotHeader>(this);
  private readonly pane = new DrawnRef<CaffoldConversationPane>(this);
  private readonly card = new DrawnRef<CaffoldFloatingConversation>(this);
  private readonly viewer = new DrawnRef<CaffoldBrowserView>(this);
  private readonly handoff = new DrawnRef<CaffoldBotHandoffDialog>(this);
  private readonly hints = new ActionHints(this);
  private bot: ActiveBot | null = null;
  @state() private accessor browser = false;
  private request = "";
  private error: TaskResponseError | null = null;
  live!: WorkspaceLiveUpdates;
  create?: (submission: Partial<ComposerSubmission>) => Promise<void>;

  private readonly conversation: ConversationState = new ConversationState({
    pane: () => this.pane.value,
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
      detail.task.threadId === this.bot.threadId
      ? detail
      : null;
  }

  get browserOpen() {
    return this.browser;
  }

  private get visible(): boolean {
    return Boolean(
      this.bot && !this.hidden && (!this.browser || this.card.value?.open),
    );
  }

  private canHandoff(): boolean {
    const task = this.detail?.task;
    return Boolean(
      task &&
        !isTaskActivelyWorking(task) &&
        !isTaskTransportStale(this.session.state),
    );
  }

  async open(bot: ActiveBot, browser: boolean, request: string) {
    const same =
      bot.botId === this.bot?.botId && bot.threadId === this.bot?.threadId;
    if (!same) this.deactivate();
    this.bot = bot;
    this.browser = browser;
    this.request = request;
    if (same) {
      this.draw();
      this.visibleChanged();
      return;
    }
    this.conversation.activate(bot.threadId);
    await this.load(bot);
  }

  // A list refresh changes the header, never the detail subscription.
  updateBot(bot: ActiveBot) {
    if (this.bot?.botId !== bot.botId) return;
    this.bot = bot;
    this.draw();
  }

  private async load(bot: ActiveBot) {
    this.error = null;
    this.conversation.beginRead(bot.threadId);
    this.draw();
    const outcome = await this.session.open(bot.threadId);
    if (outcome.stale || this.bot?.botId !== bot.botId || outcome.absence)
      return;
    if (!outcome.ok) this.error = taskResponseError(outcome.error);
    else if (!this.detail) this.error = BOT_MISSING;
    if (!this.detail?.historyLoading)
      this.conversation.finishInitialConversationLoad(bot.threadId);
    this.draw();
  }

  adopt(
    bot: ActiveBot,
    detail: TaskDetail,
    submission: Partial<ComposerSubmission>,
  ) {
    this.deactivate();
    this.bot = bot;
    this.conversation.activate(bot.threadId);
    if (
      !this.conversation.applyCanonicalTaskDetail(bot.threadId, detail, {
        resetRevision: true,
        updateKind: "bottom",
      })
    )
      return false;
    if (!this.pane.value?.adoptSubmission(bot.threadId, submission))
      return false;
    void this.session.attach(bot.threadId);
    return true;
  }

  unavailable() {
    this.deactivate();
    this.error = BOT_MISSING;
    this.draw();
  }

  deactivate() {
    this.bot = null;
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
    this.conversation.suspend();
    this.session.suspend();
  }

  async recover() {
    if (!this.bot) return;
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
    this.pane.value?.reconcileViewportResize();
    this.conversation.markDisplayedTaskSeen(
      this.bot.threadId,
      this.detail?.task,
    );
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

  actionHintScope() {
    const scopeId = `bot:${this.bot?.botId}`;
    const pull = { scopeId, clipRoots: [this] };
    return mergeActionHintScopes(
      { mutationRoots: [this, this.renderRoot] },
      this.hints.scope(pull),
      this.header.value?.actionHintScope(pull),
      this.card.value?.actionHintScope(pull),
      this.viewer.value?.actionHintScope(pull),
      this.handoff.value?.actionHintScope(),
      this.visible ? this.pane.value?.actionHintScope(scopeId, this) : null,
    );
  }

  keyboardNavigationContexts() {
    const scopeId = `bot:${this.bot?.botId}`;
    return mergeKeyboardNavigationContexts(
      this.header.value?.keyboardNavigationContexts(scopeId) ?? [],
      this.handoff.value?.keyboardNavigationContexts() ?? [],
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
      presentation: bot ? (this.browser ? "floating" : "docked") : "hidden",
      unseen: Boolean(this.detail?.task?.unseen),
    });
    if (bot) this.conversation.present(Boolean(this.detail), "", this.live);
    this.handoff.value?.retainFor(this.visible ? bot?.botId : undefined);
  }

  private browserAccepted(
    event: HTMLElementEventMap["caffold:browser-request-accepted"],
  ) {
    const { threadId: taskId, requestId } = event.detail;
    if (
      !this.browser ||
      this.bot?.threadId !== taskId ||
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
    if (changed.has("browser")) {
      this.dispatchEvent(
        new CustomEvent("caffold:bots-presentation-change", {
          bubbles: true,
          composed: true,
        }),
      );
    }
  }

  override render() {
    const bot = this.bot;
    const detail = this.detail;
    const loading =
      bot && !this.error && (!detail || this.conversation.waitingForHistory);
    const missing = this.error === BOT_MISSING && !detail;
    const retry = bot
      ? html`<button type="button" class="retry" ${this.hints.button({ id: "retry", label: message(copy.retry), action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })} @click=${this.retry}>${inlineIcon("RefreshCw", "", "icon")}${message(copy.retry)}</button>`
      : nothing;
    const heading = message(copy.botNotFound);
    const title = bot?.title.trim() || message(copy.unavailableBot);
    let header: TemplateResult | typeof nothing = nothing;
    let notice: TemplateResult | typeof nothing = nothing;
    if (missing) {
      header = html`<header class="absence-header"><h2 title=${title}><bdi>${title}</bdi></h2></header>`;
      notice = html`<section class="absence">
        <div class="absence-content">
          <div class="absence-heading" role="status">
            <span class="absence-icon-slot">${inlineIcon("TriangleAlert", heading, "absence-icon")}</span>
            <h3>${heading}</h3>
          </div>
          <div class="absence-description">
            <p>${message(copy.noRecord)}</p>
            <p>${message(copy.deletedOrWrongLink)}</p>
          </div>
          ${retry}
        </div>
      </section>`;
    } else {
      if (bot && !this.browser)
        header = html`<caffold-bot-header ${drawn(this.header)}
          .bot=${detail?.task ? { ...bot, ...detail.task } : bot}
          .browserPrepared=${Boolean(detail?.browserPrepared)}></caffold-bot-header>`;
      if (this.error && !detail)
        notice = html`<section class="load-error" role="alert">
          <p>${message(copy.conversationUnavailable)}</p>
          <p class="reason">${this.error.message}</p>
          ${retry}
        </section>`;
    }
    return html`
      ${header}
      <div class="body" ?data-browser=${this.browser}>
        ${this.browser && bot ? html`<caffold-browser-view ${drawn(this.viewer)} .session=${{ threadId: bot.threadId, request: this.request }} @caffold:browser-request-accepted=${this.browserAccepted}></caffold-browser-view>` : nothing}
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
