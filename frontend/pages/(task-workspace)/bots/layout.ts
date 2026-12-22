import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import { mergeActionHintScopes } from "#app/action-hints.js";
import { type ActiveBot, createBot } from "#app/api.js";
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
  taskStoreBlocksTaskOperations,
  taskStoreOperationsPresentation,
} from "../task-store-status.js";
import type { CaffoldBotNavigator } from "./components/navigator.js";
import "./new/page.js";
import type { CaffoldBotNew } from "./new/page.js";
import "./(detail)/layout.js";
import type { CaffoldBotDetail } from "./(detail)/layout.js";
import { copy } from "./layout.locale.js";

import styles from "./layout.css.js";

/** The public URL selects a bot. Only its registered conversation ID may
 * open a detail subscription or receive the first prompt. */
@customElement("caffold-bots-page")
export class CaffoldBotsPage extends CaffoldElement {
  static override styles = styles;

  private readonly fresh = new DrawnRef<CaffoldBotNew>(this);
  private readonly detail = new DrawnRef<CaffoldBotDetail>(this);
  private readonly preview = new DrawnRef<CaffoldImagePreviewDialog>(this);

  private selected: ParsedRoute | null = null;
  private navigator: CaffoldBotNavigator | null = null;
  private store: TaskStoreStatusSnapshot | null = null;
  private live: WorkspaceLiveUpdates | null = null;
  private opening = false;

  constructor() {
    super();
    this.addEventListener(TASK_IMAGE_PREVIEW_EVENT, (event) => {
      event.stopPropagation();
      this.preview.value?.openImage(event.detail);
    });
  }

  connect(navigator: CaffoldBotNavigator, live: WorkspaceLiveUpdates) {
    this.navigator = navigator;
    this.live = live;
    this.requestUpdate();
  }

  setStore(snapshot: TaskStoreStatusSnapshot) {
    this.store = snapshot;
    this.requestUpdate();
    if (this.selected && !this.selected.botId)
      this.fresh.value?.open(taskStoreBlocksTaskOperations(snapshot));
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

  private linkNavigation?: symbol;
  prepareRoute(route: ParsedRoute, linkNavigation?: symbol) {
    this.linkNavigation = linkNavigation;
    if (this.selected?.botId !== route.botId) {
      this.preview.value?.dismiss();
      if (this.selected?.botId && route.botId) this.detail.value?.deactivate();
    }
    this.selected = route;
    this.requestUpdate();
    this.performUpdate();
    if (!route.botId) {
      this.detail.value?.deactivate();
      this.fresh.value?.open(taskStoreBlocksTaskOperations(this.store));
    }
  }

  openRoute(route: ParsedRoute) {
    if (!this.live || !this.navigator) return;
    this.navigator.activate(this.live);
    if (!route.botId) return;
    this.fresh.value?.deactivate();
    this.opening = true;
    const rows = this.navigator.snapshot;
    if (rows) this.listChanged(rows);
  }

  listChanged(rows: ActiveBot[]) {
    const route = this.selected;
    if (!route?.botId) return;
    const bot = rows.find((row) => row.botId === route.botId);
    if (!bot) {
      this.opening = true;
      this.detail.value?.unavailable();
    } else if (this.opening) {
      this.opening = false;
      void this.detail.value?.open(bot, route, this.linkNavigation);
    } else this.detail.value?.updateBot(bot);
  }

  deactivate() {
    this.selected = null;
    this.preview.value?.dismiss();
    this.detail.value?.deactivate();
    this.fresh.value?.deactivate();
  }

  suspendForeground() {
    this.detail.value?.suspend();
  }

  async recoverForeground() {
    if (this.selected?.botId) await this.detail.value?.recover();
  }

  actionHintScope() {
    return mergeActionHintScopes(
      this.selected?.botId
        ? this.detail.value?.actionHintScope()
        : this.fresh.value?.actionHintScope(),
    );
  }

  scrollSurfaceScope() {
    return mergeScrollSurfaceScopes(
      this.selected?.botId
        ? this.detail.value?.scrollSurfaceScope()
        : this.fresh.value?.scrollSurfaceScope(),
    );
  }

  keyboardNavigationContexts() {
    return mergeKeyboardNavigationContexts(
      this.preview.value?.keyboardNavigationContexts() ?? [],
      this.selected?.botId
        ? (this.detail.value?.keyboardNavigationContexts() ?? [])
        : (this.fresh.value?.keyboardNavigationContexts() ?? []),
    );
  }

  editingEscapeTarget(editable: Element | null) {
    return this.detail.value?.editingEscapeTarget(editable) ?? null;
  }

  override render() {
    // Keep each visited composer mounted while the workspace shows another tab.
    if (!this.selected && !this.detail.value) return nothing;
    const existing = Boolean(this.selected?.botId);
    const operations = taskStoreOperationsPresentation(this.store);
    return html`
      <caffold-bot-new ${drawn(this.fresh)} ?hidden=${existing} .create=${this.create}></caffold-bot-new>
      <caffold-bot-detail ${drawn(this.detail)} ?hidden=${!existing}
        .taskBlockedTitle=${operations.blocked ? operations.title : null}
        .live=${this.live} .create=${this.create}
      ></caffold-bot-detail>
      <caffold-image-preview-dialog ${drawn(this.preview)}></caffold-image-preview-dialog>`;
  }

  private readonly create = async (submission: Partial<ComposerSubmission>) => {
    const route = this.selected;
    const { detail } = await createBot({
      titleSource: submission.prompt,
      ...submission.options,
    });
    const task = detail.task;
    if (!task?.botId || !task.taskId || this.selected !== route)
      throw localizedError(copy.checkList);

    const bot: ActiveBot = {
      botId: task.botId,
      taskId: task.taskId,
      title: task.title ?? "",
      threadStatus: task.threadStatus,
      backgroundWork: Boolean(task.backgroundWork),
      unseen: Boolean(task.unseen),
      lastCompletedMs: task.lastCompletedMs ?? null,
      updatedMs: task.updatedMs ?? Date.now(),
    };

    this.navigator?.created(bot);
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
