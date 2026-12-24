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
  type BotBoard,
  type BotScheduleList,
  getIssue,
  taskResponseError,
} from "#app/api.js";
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
import {
  type BoardTarget,
  boxLayers,
  type Point,
  type ViewPreset,
} from "./geometry.js";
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

  @property({ attribute: false }) accessor workspaceId = "";
  @property({ attribute: false }) accessor bots: ActiveBot[] = [];
  @property({ attribute: false }) accessor fromBot = false;
  @property({ attribute: false }) accessor live!: WorkspaceLiveUpdates;
  @property({ attribute: false }) accessor issue = "";
  @property({ attribute: false }) accessor list = "";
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
  @state() private accessor lookupFailed = false;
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
  private layers?: ReturnType<typeof boxLayers>;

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
    this.graph.value?.cancelPinch();
    this.tools.value?.close();
    this.dialog.value?.dismiss();
  }

  recover() {
    if (!this.subscription && this.workspaceId) this.subscribe();
  }

  protected override updated(changed: PropertyValues<this>) {
    if (changed.has("workspaceId")) {
      this.suspend();
      this.data = null;
      this.layers = undefined;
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
      changed.has("workspaceId") ||
      changed.has("issue") ||
      changed.has("list") ||
      changed.has("box") ||
      changed.has("navigation")
    ) {
      this.cancelJump();
      this.dialog.value?.dismiss();
      this.tools.value?.close();
      this.missing = null;
      if (this.issue) this.pending = { kind: "issue", id: this.issue };
      else if (this.list) this.pending = { kind: "list", id: this.list };
      else if (this.box) this.pending = { kind: "box", id: this.box };
      this.resolveLink();
    }
  }

  private subscribe() {
    this.suspended = false;
    const workspaceId = this.workspaceId;
    this.subscription = this.live.subscribeWorkspaceBoard(workspaceId, {
      onEvent: (type, payload) => {
        const data = payload as BotBoard;
        if (
          workspaceId !== this.workspaceId ||
          data?.workspaceId !== workspaceId
        )
          return;

        if (type === "workspace-board-invalidated") {
          const task = (payload as { taskId?: string }).taskId;
          if (!task) this.tools.value?.refresh();
          this.dialog.value?.refresh(task);
          return;
        }

        if (type !== "workspace-board-snapshot") return;
        const taskId = this.current
          ? (payload as { changedTaskId?: string }).changedTaskId
          : undefined;
        this.data = data;
        this.layers = boxLayers(data);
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

    if (target.kind === "list") {
      if (this.dialog.value?.showing) return;
      if (this.data.lists.some((l) => l.listId === id)) this.jump = target;
      else {
        this.cancelJump();
        this.missing = "list";
      }
      return;
    }

    if (target.kind === "box") {
      if (this.dialog.value?.showing) return;
      if (!this.data.boxes.some((b) => b.boxId === id)) {
        this.cancelJump();
        this.missing = "box";
      } else if (this.layers?.counts.has(id)) {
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
      this.lookupFailed = false;
      this.jump = target;
      return;
    }
    this.jump = null;
    if (!this.lookup && !this.lookupFailed) void this.checkClosed(id);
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
      const detail = await getIssue(this.workspaceId, id, request.signal);
      if (this.lookup !== request) return;
      this.lookup = undefined;
      if (
        detail.workspaceId !== this.workspaceId ||
        detail.issues[0]?.issueId !== id
      ) {
        this.notFound();
        return;
      }
      if (detail.issues[0].closedAt) {
        this.cancelJump();
        this.dialog.value?.open(id, undefined, detail);
      } else this.jump = this.pending;
    } catch (error) {
      if (this.lookup !== request) return;
      this.lookup = undefined;
      if (taskResponseError(error).status === 404) this.notFound();
      else this.lookupFailed = true;
    }
  }

  private readonly cancelJump = () => {
    this.lookup?.abort();
    this.lookup = undefined;
    this.lookupFailed = false;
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
    this.pending = { kind: "issue", id, locateOnly: true };
    this.resolveLink();
  };

  private readonly showList = (id: string, opener: HTMLElement) => {
    this.cancelJump();
    this.missing = null;
    this.dialog.value?.openList(
      id,
      opener,
      this.graph.value?.listFallback(opener),
    );
  };

  private readonly locateBox = (id: string) => this.findLayer("box", id);

  private readonly locateList = (id: string) => this.findLayer("list", id);

  private findLayer(kind: "list" | "box", id: string) {
    this.cancelJump();
    this.missing = null;
    this.tools.value?.close();
    this.dialog.value?.dismiss();
    this.pending = { kind, id };
    this.resolveLink();
  }

  private readonly select = (id: string, opener: HTMLElement) => {
    this.cancelJump();
    this.missing = null;
    this.dialog.value?.open(
      id,
      opener,
      undefined,
      this.graph.value?.listFallback(opener),
    );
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
    return `caffold:bot-board-minimap:${this.workspaceId}`;
  }

  private get hasGraph() {
    return Boolean(
      (this.data?.issues.length || this.data?.lists.length) &&
        (this.schedules || this.schedulesFailed),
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

  private readonly focusTools = () => this.tools.value?.focusLayers();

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

  override render() {
    return html`
      <caffold-board-tools
        ${drawn(this.tools)}
        .data=${this.data}
        .boxCounts=${this.layers?.counts}
        .workspaceId=${this.workspaceId}
        .minimap=${this.hasGraph && !this.suspended ? this.minimap : null}
        .zoom=${this.zoom}
        .selected=${this.selected}
        .adjust=${this.adjust}
        .locateBox=${this.locateBox}
        .locateList=${this.locateList}
        .select=${this.select}
        @caffold:minimap-toggle=${this.toggleMap}
        @caffold:minimap-pan=${this.pan}
        @keydown=${this.dismissMap}
      ></caffold-board-tools>
      <div class="alerts">
        ${this.failed ? this.notice(false) : nothing}
        ${this.schedulesFailed ? this.notice(true) : nothing}
        ${this.lookupFailed ? this.lookupNotice() : nothing}
        ${
          this.missing
            ? html`<div class="notice" role="status">${message(this.missingCopy)}</div>`
            : nothing
        }
      </div>
      ${this.canvas()}
      <caffold-issue-dialog
        ${drawn(this.dialog)}
        @close=${this.resolveLink}
        .workspaceId=${this.workspaceId}
        .bots=${this.bots}
        .schedules=${this.schedules?.schedules ?? []}
        .blockedTitle=${this.blockedTitle}
        .locate=${this.locate}
        .board=${this.data}
        .locateBox=${this.locateBox}
        .locateList=${this.locateList}
        .missing=${this.notFound}
        .removed=${this.removed}
      ></caffold-issue-dialog>
    `;
  }

  private get missingCopy() {
    if (this.missing === "list") return copy.missingList;
    if (this.missing === "box") return copy.missingBox;
    return copy.missing;
  }

  private lookupNotice() {
    const label = message(copy.retry);

    return html`
      <div class="notice" role="alert">
        ${message(copy.unavailable)}
        <button
          class="retry"
          type="button"
          ${this.hints.button({
            id: "issue:retry",
            label,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          @click=${() => {
            this.lookupFailed = false;
            this.resolveLink();
          }}
        >${inlineIcon("RefreshCw", "", "icon")}${label}</button>
      </div>
    `;
  }

  private notice(schedule: boolean) {
    const retry = message(copy.retry);

    return html`
      <div class="notice" role="alert">
        ${message(schedule ? copy.scheduleError : copy.unavailable)}
        <button
          class="retry"
          type="button"
          ${this.hints.button({
            id: schedule ? "schedule:retry" : "board:retry",
            label: retry,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          @click=${() => this.retry(schedule)}
        >${inlineIcon("RefreshCw", "", "icon")}${retry}</button>
      </div>
    `;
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
    if (
      !data ||
      ((data.issues.length || data.lists.length) && !this.hasGraph)
    ) {
      if (this.failed) return nothing;
      return html`<caffold-loading-text>${message(copy.loading)}</caffold-loading-text>`;
    }

    if (!data.issues.length && !data.lists.length) {
      return html`
        <div class="empty" role="status">
          <strong>${message(copy.empty)}</strong>
          ${
            this.fromBot
              ? html`
                  <p>${message(copy.description)}</p>
                  <p>${message(copy.example)}</p>
                `
              : html`<p>${message(copy.sharedBoard)}</p>`
          }
        </div>
      `;
    }

    return html`
      <caffold-issue-graph
        ${drawn(this.graph)}
        .data=${data}
        .bots=${this.bots}
        .layers=${this.layers?.order}
        .jump=${this.jump}
        .minimap=${this.minimap && !this.suspended}
        @keydown=${this.dismissMap}
        @caffold:minimap-start=${this.focusMapButton}
        .select=${this.select}
        .showList=${this.showList}
        .focusTools=${this.focusTools}
        .locateBox=${this.locateBox}
        .locateList=${this.locateList}
        .zoomChanged=${this.zoomChanged}
        .cancelJump=${this.cancelJump}
        .arrived=${this.cancelJump}
        .schedules=${this.schedules?.schedules ?? this.noSchedules}
      ></caffold-issue-graph>
    `;
  }
}
