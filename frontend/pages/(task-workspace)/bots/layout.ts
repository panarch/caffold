import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import { mergeActionHintScopes } from "#app/action-hints.js";
import {
  type ActiveBot,
  type BotDestination,
  createBot,
  type Workspace,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { localizedError } from "#app/localization.js";
import type { ParsedRoute } from "#app/navigation-routes.js";
import { mergeScrollSurfaceScopes } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import type { ComposerSubmission } from "../components/(conversation)/composer.js";
import {
  type CaffoldImagePreviewDialog,
  TASK_IMAGE_PREVIEW_EVENT,
} from "../components/(conversation)/image-preview-dialog.js";
import type { WorkspaceLiveUpdates } from "../live-updates.js";
import {
  type TaskStoreStatusSnapshot,
  taskStoreOperationsPresentation,
} from "../task-store-status.js";
import type { CaffoldBotNavigator } from "./components/navigator.js";
import "./calendar/page.js";
import "./voice-chat/page.js";
import type { CaffoldBotCalendar } from "./calendar/page.js";
import type { CaffoldCallList } from "./voice-chat/page.js";
import "./new/page.js";
import type { CaffoldBotNew } from "./new/page.js";
import "./(detail)/layout.js";
import type { CaffoldBotDetail } from "./(detail)/layout.js";
import { copy } from "./layout.locale.js";

import styles from "./layout.css.js";

/** A workspace opens without a recipient. Only a selected bot can open
 * a conversation or receive a prompt. The calendar is every Bot's. */
@customElement("caffold-bots-page")
export class CaffoldBotsPage extends CaffoldElement {
  static override styles = styles;

  private readonly fresh = new DrawnRef<CaffoldBotNew>(this);
  private readonly calls = new DrawnRef<CaffoldCallList>(this);
  private readonly calendar = new DrawnRef<CaffoldBotCalendar>(this);
  private readonly detail = new DrawnRef<CaffoldBotDetail>(this);
  private readonly preview = new DrawnRef<CaffoldImagePreviewDialog>(this);

  private selected: ParsedRoute | null = null;
  private navigator: CaffoldBotNavigator | null = null;
  private store: TaskStoreStatusSnapshot | null = null;
  private live: WorkspaceLiveUpdates | null = null;
  private opening = false;
  private linkNavigation?: symbol;

  constructor() {
    super();
    this.addEventListener(TASK_IMAGE_PREVIEW_EVENT, (event) => {
      event.stopPropagation();
      this.preview.value?.openImage(event.detail);
    });
  }

  connect(navigator: CaffoldBotNavigator, live: WorkspaceLiveUpdates) {
    this.navigator = navigator;
    this.updateNavigator();
    this.live = live;
    this.requestUpdate();
  }

  setStore(snapshot: TaskStoreStatusSnapshot) {
    this.store = snapshot;
    this.updateNavigator();
    this.requestUpdate();
  }

  private updateNavigator() {
    if (!this.navigator) return;
    const operations = taskStoreOperationsPresentation(this.store);
    this.navigator.taskBlockedTitle = operations.blocked
      ? operations.title
      : null;
  }

  // A browser URL alone does not guarantee that the bot is still available.
  get browserOpen() {
    return this.detail.value?.browserOpen ?? false;
  }

  get filesOpen() {
    return this.detail.value?.filesOpen ?? false;
  }

  sidePane() {
    return this.detail.value?.sidePane() ?? null;
  }

  get boardOpen() {
    return this.detail.value?.boardOpen ?? false;
  }

  prepareRoute(route: ParsedRoute, linkNavigation?: symbol) {
    this.linkNavigation = linkNavigation;
    if (this.selected?.botId !== route.botId) {
      this.preview.value?.dismiss();
      if (
        this.selected?.botId &&
        route.botId &&
        !(route.board && route.workspaceId === this.selected.workspaceId)
      ) {
        this.detail.value?.deactivate();
      }
    }
    this.selected = route;
    this.requestUpdate();
    this.performUpdate();
    if (!route.voiceChat) this.calls.value?.deactivate();
    if (!route.calendar) this.calendar.value?.deactivate();
    if (route.botId || route.workspaceId) return;

    this.detail.value?.deactivate();
    if (route.calendar || route.voiceChat) this.fresh.value?.deactivate();
    else
      this.fresh.value?.choose(
        this.navigator?.snapshot ?? null,
        this.navigator?.takeSelection(),
      );
  }

  openRoute(route: ParsedRoute) {
    if (!this.live || !this.navigator) return;
    this.navigator.activate(this.live);
    if (route.voiceChat) {
      this.calls.value?.activate(this.navigator.snapshot ?? []);
      return;
    }
    if (route.calendar) {
      this.calendar.value?.updateGroups(this.navigator.snapshot ?? []);
      this.calendar.value?.activate(this.live);
      return;
    }
    if (!route.botId && !route.workspaceId) return;

    this.fresh.value?.deactivate();
    this.opening = true;
    const rows = this.navigator.snapshot;
    if (rows) this.listChanged(rows);
  }

  historyChanged() {
    void this.calls.value?.refresh();
  }

  listChanged(groups: Workspace[]) {
    this.fresh.value?.updateGroups(groups);
    this.calendar.value?.updateGroups(groups);
    if (this.calls.value) this.calls.value.groups = groups;
    const detail = this.detail.value;
    if (detail) detail.groups = groups;

    const route = this.selected;
    if (!route) return;

    if (route.workspaceId && !route.botId) {
      const group = groups.find((w) => w.workspaceId === route.workspaceId);
      if (group) {
        this.opening = false;
        detail?.openWorkspace(group, route, this.linkNavigation);
      } else if (this.opening) {
        detail?.unavailable("workspace");
      } else {
        // Deletion can reach the live list before the DELETE response.
        this.correctRoute({ kind: "bots" });
      }
      return;
    }

    if (!route.botId) return;
    const bot = groups
      .flatMap((group) => group.bots)
      .find((row) => row.botId === route.botId);
    if (route.workspaceId && bot?.workspaceId !== route.workspaceId) {
      // An open bot follows its move. A saved workspace URL keeps its
      // board or file and drops a recipient that no longer belongs there.
      const next =
        !this.opening && bot
          ? {
              kind: "bots",
              workspaceId: bot.workspaceId,
              botId: bot.botId,
              board: route.board,
              files: route.files,
            }
          : { ...route, botId: undefined };
      this.correctRoute(next);
      return;
    }

    if (!bot) {
      this.opening = true;
      this.detail.value?.unavailable();
    } else if (this.opening) {
      this.opening = false;
      void this.detail.value?.open(bot, route, this.linkNavigation);
    } else {
      detail?.updateBot(bot);
    }
  }

  private correctRoute(route: ParsedRoute) {
    this.dispatchEvent(
      new CustomEvent("caffold:request-tasks-route", {
        bubbles: true,
        composed: true,
        detail: { route, correction: true },
      }),
    );
  }

  deactivate() {
    this.selected = null;
    this.preview.value?.dismiss();
    this.detail.value?.deactivate();
    this.fresh.value?.deactivate();
    this.calendar.value?.deactivate();
    this.calls.value?.deactivate();
  }

  suspendForeground() {
    this.detail.value?.suspend();
  }

  async recoverForeground() {
    if (this.selected?.botId || this.selected?.workspaceId)
      await this.detail.value?.recover();
  }

  private get page() {
    const route = this.selected;
    if (route?.botId || route?.workspaceId) return this.detail.value;
    if (route?.voiceChat) return this.calls.value;
    return route?.calendar ? this.calendar.value : this.fresh.value;
  }

  actionHintScope() {
    return mergeActionHintScopes(this.page?.actionHintScope());
  }

  scrollSurfaceScope() {
    return mergeScrollSurfaceScopes(this.page?.scrollSurfaceScope());
  }

  keyboardNavigationContexts() {
    return mergeKeyboardNavigationContexts(
      this.navigator?.keyboardNavigationContexts() ?? [],
      this.preview.value?.keyboardNavigationContexts() ?? [],
      this.page?.keyboardNavigationContexts() ?? [],
    );
  }

  ownsEditingEscape(editable: Element | null) {
    return this.fresh.value?.ownsEditingEscape(editable) ?? false;
  }

  editingEscapeTarget(editable: Element | null) {
    return this.detail.value?.editingEscapeTarget(editable) ?? null;
  }

  override render() {
    // Keep each visited composer mounted while the workspace shows another tab.
    if (!this.selected && !this.detail.value) return nothing;
    const existing = Boolean(
      this.selected?.botId || this.selected?.workspaceId,
    );
    const calendar = Boolean(this.selected?.calendar);
    const operations = taskStoreOperationsPresentation(this.store);
    return html`
      <caffold-bot-new ${drawn(this.fresh)} ?hidden=${existing || calendar || this.selected?.voiceChat}
        .disabled=${operations.blocked} .create=${this.create}
      ></caffold-bot-new>
      <caffold-call-list ${drawn(this.calls)} ?hidden=${!this.selected?.voiceChat}></caffold-call-list>
      <caffold-bot-calendar ${drawn(this.calendar)} ?hidden=${!calendar}></caffold-bot-calendar>
      <caffold-bot-detail ${drawn(this.detail)} ?hidden=${!existing}
        .taskBlockedTitle=${operations.blocked ? operations.title : null}
        .live=${this.live} .create=${this.create}
      ></caffold-bot-detail>
      <caffold-image-preview-dialog ${drawn(this.preview)}></caffold-image-preview-dialog>`;
  }

  private readonly create = async (
    submission: Partial<ComposerSubmission>,
    destination?: BotDestination,
  ) => {
    const route = this.selected;
    const original = this.navigator?.snapshot
      ?.flatMap((w) => w.bots)
      .find((b) => b.botId === route?.botId);
    if (!destination && !original) throw localizedError(copy.checkList);
    const { detail, workspaceId } = await createBot({
      ...(destination ?? {
        workspaceId: original?.workspaceId,
        sourceBotId: original?.botId,
      }),
      titleSource: submission.prompt,
      ...submission.options,
    });
    const task = detail.task;
    if (!task?.botId || !task.taskId || this.selected !== route)
      throw localizedError(copy.checkList);

    const bot: ActiveBot = {
      workspaceId,
      botId: task.botId,
      taskId: task.taskId,
      title: task.title ?? "",
      threadStatus: task.threadStatus,
      backgroundWork: Boolean(task.backgroundWork),
      unseen: Boolean(task.unseen),
      lastCompletedMs: task.lastCompletedMs ?? null,
      updatedMs: task.updatedMs ?? Date.now(),
    };

    this.navigator?.created(
      bot,
      destination && "workspaceName" in destination
        ? destination.workspaceName
        : "",
    );
    this.prepareRoute({ kind: "bots", botId: bot.botId });
    if (!this.detail.value?.adopt(bot, detail, submission))
      throw localizedError(copy.checkList);
    this.dispatchEvent(
      new CustomEvent("caffold:request-tasks-route", {
        bubbles: true,
        composed: true,
        detail: { route: this.selected, correction: true },
      }),
    );
  };
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-bots-page": CaffoldBotsPage;
  }
}
