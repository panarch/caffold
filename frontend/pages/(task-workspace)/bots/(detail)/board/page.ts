import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { type BotBoard, type BotScheduleList, getIssue } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "#components/loading-text.js";
import type {
  LiveSubscription,
  WorkspaceLiveUpdates,
} from "#app/pages/(task-workspace)/live-updates.js";
import "./components/graph.js";
import type { CaffoldIssueGraph } from "./components/graph.js";
import "./components/issue-dialog.js";
import type { CaffoldIssueDialog } from "./components/issue-dialog.js";
import "./components/tools.js";
import type { CaffoldBoardTools } from "./components/tools.js";
import type { BoardTarget, Point, ViewPreset } from "./geometry.js";
import { copy } from "./page.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./page.css.js";

@customElement("caffold-bot-board")
export class CaffoldBotBoard extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".retry"),
    scopedStyle(actionIcon, ".icon"),
    styles,
  ];
  @property({ attribute: false }) accessor botId = "";
  @property({ attribute: false }) accessor live!: WorkspaceLiveUpdates;
  @property({ attribute: false }) accessor issue = "";
  @property({ attribute: false }) accessor box = "";
  @property({ attribute: false }) accessor navigation: symbol | undefined =
    undefined;
  @property({ attribute: false }) accessor schedules: BotScheduleList | null =
    null;
  @property({ attribute: false }) accessor schedulesFailed = false;
  @property({ attribute: false }) accessor blockedTitle: string | null = null;
  @state() private accessor data: BotBoard | null = null;
  @state() private accessor zoom = 1;
  @state() private accessor selected: ViewPreset | "" = "";
  @state() private accessor failed = false;
  @state() private accessor missing: BoardTarget["kind"] | null = null;
  @state() private accessor jump: BoardTarget | null = null;
  @state() private accessor minimap = true;
  @state() private accessor suspended = false;
  private readonly noSchedules: BotScheduleList["schedules"] = [];
  private readonly hints = new ActionHints(this);
  private readonly graph = new DrawnRef<CaffoldIssueGraph>(this);
  private readonly dialog = new DrawnRef<CaffoldIssueDialog>(this);
  private readonly tools = new DrawnRef<CaffoldBoardTools>(this);
  private subscription?: LiveSubscription;
  private lookup?: AbortController;
  private pending: BoardTarget | null = null;
  private current = false;

  override disconnectedCallback() {
    this.suspend();
    super.disconnectedCallback();
  }

  suspend() {
    this.suspended = true;
    this.subscription?.close();
    this.subscription = undefined;
    this.current = false;
    this.cancelJump();
    this.tools.value?.close();
    this.dialog.value?.dismiss();
  }

  recover() {
    if (!this.subscription && this.botId) this.subscribe();
  }

  protected override updated(changed: PropertyValues<this>) {
    if (changed.has("botId")) {
      this.suspend();
      this.data = null;
      this.zoom = 1;
      this.selected = "";
      this.failed = false;
      this.missing = null;
      try {
        this.minimap = localStorage.getItem(this.mapKey) !== "closed";
      } catch {
        this.minimap = true;
      }
      this.subscribe();
    }
    if (
      changed.has("botId") ||
      changed.has("issue") ||
      changed.has("box") ||
      changed.has("navigation")
    ) {
      this.cancelJump();
      this.dialog.value?.dismiss();
      this.tools.value?.close();
      this.missing = null;
      if (this.issue) this.pending = { kind: "issue", id: this.issue };
      else if (this.box) this.pending = { kind: "box", id: this.box };
      this.resolveLink();
    }
  }

  private subscribe() {
    this.suspended = false;
    const bot = this.botId;
    this.subscription = this.live.subscribeBotBoard(bot, {
      onEvent: (type, payload) => {
        const data = payload as BotBoard;
        if (bot !== this.botId || data?.botId !== bot) return;
        if (type === "bot-board-invalidated") {
          const task = (payload as { taskId?: string }).taskId;
          if (!task) this.tools.value?.refresh();
          this.dialog.value?.refresh(task);
          return;
        }
        if (type !== "bot-board-snapshot") return;
        const taskId = this.current
          ? (payload as { changedTaskId?: string }).changedTaskId
          : undefined;
        this.data = data;
        this.failed = false;
        if (!taskId) this.tools.value?.refresh();
        this.current = true;
        this.dialog.value?.refresh(taskId);
        this.resolveLink();
      },
      onError: (_, options) => {
        this.current = false;
        if (options?.closed || options?.exhausted) this.failed = true;
      },
    });
  }

  private resolveLink() {
    const target = this.pending;
    if (!target || !this.current || !this.data) return;
    const { id } = target;
    if (target.kind === "box") {
      if (this.dialog.value?.showing) return;
      if (!this.data.boxes.some((b) => b.boxId === id)) {
        this.cancelJump();
        this.missing = "box";
      } else if (this.data.issues.some((i) => i.boxId === id)) {
        this.jump = target;
      } else {
        this.jump = null;
        void this.showEmptyBox(target);
      }
      return;
    }
    if (this.data.issues.some((i) => i.issueId === id)) {
      this.lookup?.abort();
      this.lookup = undefined;
      this.jump = target;
      return;
    }
    this.jump = null;
    if (!this.lookup) void this.checkClosed(id);
  }
  private async showEmptyBox(target: BoardTarget) {
    await this.updateComplete;
    if (this.pending !== target || this.jump || !this.current) return;
    this.cancelJump();
    this.tools.value?.showBox(target.id);
  }

  private async checkClosed(id: string) {
    const request = new AbortController();
    this.lookup = request;
    try {
      const detail = await getIssue(this.botId, id, request.signal);
      if (this.lookup !== request) return;
      this.lookup = undefined;
      if (detail.botId !== this.botId || detail.issues[0]?.issueId !== id) {
        this.notFound();
        return;
      }
      if (detail.issues[0].closedAt) {
        this.cancelJump();
        this.dialog.value?.open(id, undefined, detail);
      } else this.jump = this.pending;
    } catch {
      if (this.lookup === request) this.notFound();
    }
  }
  private readonly cancelJump = () => {
    this.lookup?.abort();
    this.lookup = undefined;
    this.pending = null;
    this.jump = null;
  };
  private readonly notFound = () => {
    this.cancelJump();
    this.missing = "issue";
  };
  private readonly locate = (id: string) => {
    this.cancelJump();
    this.missing = null;
    this.pending = { kind: "issue", id };
    this.resolveLink();
  };
  private readonly locateBox = (id: string) => {
    this.cancelJump();
    this.missing = null;
    this.tools.value?.close();
    this.dialog.value?.dismiss();
    this.pending = { kind: "box", id };
    this.resolveLink();
  };
  private readonly select = (id: string, opener: HTMLElement) => {
    this.cancelJump();
    this.missing = null;
    this.dialog.value?.open(id, opener);
  };
  private readonly removed = () => {
    this.tools.value?.refresh();
  };
  private readonly zoomChanged = (zoom: number, selected: ViewPreset | "") => {
    this.zoom = zoom;
    this.selected = selected;
  };

  private readonly adjust = (value: number | ViewPreset) =>
    this.graph.value?.adjust(value);

  // Scrolling in another window can save the view but must never write
  // this choice. Only an explicit toggle or dismissal writes it.
  private get mapKey() {
    return `caffold:bot-board-minimap:${this.botId}`;
  }

  private get hasGraph() {
    return Boolean(
      this.data?.issues.length && (this.schedules || this.schedulesFailed),
    );
  }

  private toggleMap() {
    if (!this.hasGraph || this.suspended) return;
    this.minimap = !this.minimap;
    try {
      localStorage.setItem(this.mapKey, this.minimap ? "open" : "closed");
    } catch {
      /* The choice still applies to this board. */
    }
  }

  private focusMapButton() {
    this.tools.value?.focusMinimap();
  }

  private dismissMap(event: KeyboardEvent) {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.isComposing ||
      event.repeat ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !this.minimap ||
      this.suspended ||
      !this.hasGraph ||
      this.tools.value?.panelOpen
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    this.toggleMap();
    this.focusMapButton();
  }

  private pan(event: CustomEvent<Point>) {
    this.graph.value?.pan(event.detail);
  }

  actionHintScope(pull: ActionHintPull) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      this.graph.value?.actionHintScope(pull),
      this.tools.value?.actionHintScope(pull),
    );
  }
  keyboardNavigationContexts(scopeId: string) {
    return mergeKeyboardNavigationContexts(
      this.dialog.value?.keyboardNavigationContexts() ?? [],
      this.tools.value?.keyboardNavigationContexts(scopeId) ?? [],
    );
  }
  scrollSurfaceScope() {
    return this.graph.value?.scrollSurfaceScope();
  }
  private notice(schedule: boolean) {
    const retry = message(copy.retry);
    return html`<div class="notice" role="alert">${message(schedule ? copy.scheduleError : copy.unavailable)}
     <button class="retry" type="button" ${this.hints.button({ id: schedule ? "schedule:retry" : "board:retry", label: retry, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
      @click=${() => this.retry(schedule)}>${inlineIcon("RefreshCw", "", "icon")}${retry}</button></div>`;
  }
  private retry(schedule: boolean) {
    if (schedule) {
      this.dispatchEvent(
        new CustomEvent("caffold:retry-bot-schedules", {
          bubbles: true,
          composed: true,
        }),
      );
      return;
    }
    this.live.retry();
    if (this.subscription?.retry()) this.failed = false;
  }

  private canvas() {
    const data = this.data;
    if (!data || (data.issues.length && !this.hasGraph)) {
      if (this.failed) return nothing;
      return html`<caffold-loading-text>${message(copy.loading)}</caffold-loading-text>`;
    }
    if (!data.issues.length)
      return html`<div class="empty" role="status"><strong>${message(copy.empty)}</strong><p>${message(copy.description)}</p><p>${message(copy.example)}</p></div>`;
    return html`<caffold-issue-graph ${drawn(this.graph)} .data=${data} .jump=${this.jump}
     .minimap=${this.minimap && !this.suspended}
     @keydown=${this.dismissMap} @caffold:minimap-start=${this.focusMapButton}
     .select=${this.select} .locateBox=${this.locateBox} .zoomChanged=${this.zoomChanged} .cancelJump=${this.cancelJump} .arrived=${this.cancelJump}
     .schedules=${this.schedules?.schedules ?? this.noSchedules}></caffold-issue-graph>`;
  }

  override render() {
    return html`<caffold-board-tools ${drawn(this.tools)} .data=${this.data} .botId=${this.botId}
      .minimap=${this.hasGraph && !this.suspended ? this.minimap : null}
      @caffold:minimap-toggle=${this.toggleMap} @caffold:minimap-pan=${this.pan} @keydown=${this.dismissMap}
      .zoom=${this.zoom} .selected=${this.selected} .adjust=${this.adjust} .locateBox=${this.locateBox} .select=${this.select}></caffold-board-tools>
     <div class="alerts">
       ${this.failed ? this.notice(false) : nothing}
       ${this.schedulesFailed ? this.notice(true) : nothing}
       ${this.missing ? html`<div class="notice" role="status">${message(this.missing === "box" ? copy.missingBox : copy.missing)}</div>` : nothing}
     </div>
     ${this.canvas()}
     <caffold-issue-dialog ${drawn(this.dialog)} @close=${this.resolveLink} .botId=${this.botId} .schedules=${this.schedules?.schedules ?? []}
      .blockedTitle=${this.blockedTitle} .locate=${this.locate} .board=${this.data} .locateBox=${this.locateBox} .missing=${this.notFound} .removed=${this.removed}></caffold-issue-dialog>`;
  }
}
