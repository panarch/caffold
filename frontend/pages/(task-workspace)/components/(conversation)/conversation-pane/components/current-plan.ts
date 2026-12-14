import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { getCurrentPlan } from "#app/api.js";
import {
  KeyboardContexts,
  mergeKeyboardNavigationContexts,
} from "#app/keyboard-navigation.js";
import { directionalValue, message } from "#app/localization.js";
import { copy } from "./current-plan.locale.js";
import "#app/keyboard-navigation/components/presentation.js";
import type { WorkspaceLiveUpdates } from "#app/pages/(task-workspace)/live-updates.js";
import { subscribeToWatch, watchChangeAffectsPath } from "#app/watch.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "./current-plan/components/document-dialog.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import {
  containsAcrossShadowRoots,
  focusedElement,
} from "#app/shadow-roots.js";
import type { CaffoldCurrentPlanDocumentDialog } from "./current-plan/components/document-dialog.js";
import {
  CURRENT_PLAN_NODE,
  type CurrentPlanNode,
  type CurrentPlanProjection,
  currentPlanDocumentDisplayPath,
  currentPlanDocumentPaths,
  currentPlanPresentation,
  currentPlanTransitionAllowed,
  normalizeCurrentPlanProjection,
} from "./current-plan/model.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./current-plan.css.js";

// The Task the plan belongs to: its thread, the folder its plan files are
// read from, and the root its document paths are shown from.
export interface CurrentPlanContext {
  threadId: string;
  cwd: string;
  rootPath: string;
  showRootPath: boolean;
}

let currentPlanInstanceId = 0;

/**
 * A Task's current plan above its Composer: the plan's title and checklist
 * progress, each opening its file, and a status that explains a plan that
 * cannot be read. It reads the plan again whenever its files change.
 */
@customElement("caffold-current-plan")
export class CaffoldCurrentPlan extends CaffoldElement {
  @state()
  private accessor node: CurrentPlanNode = CURRENT_PLAN_NODE.INACTIVE;
  @state()
  private accessor context: CurrentPlanContext | null = null;
  @state()
  private accessor projection: CurrentPlanProjection | null = null;
  @state()
  private accessor readError: Error | null = null;
  @state()
  private accessor watchError: Error | null = null;

  static override styles = [
    scopedStyle(actionIcon, ".task-action-icon"),
    scopedStyle(buttonStyle, ".task-secondary-button"),
    styles,
  ];

  private readonly statusPopoverId =
    `task-current-plan-status-${++currentPlanInstanceId}`;
  private contextGeneration = 0;
  private requestId = 0;
  private requestController: AbortController | null = null;
  private liveUpdates: WorkspaceLiveUpdates | null = null;
  private watchPath = "";
  private watchUnsubscribe: (() => void) | null = null;
  // Whether focus sat on the status controls before a drawing hid them.
  private statusHadFocus = false;
  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly strip = new DrawnRef<HTMLElement>(this);
  private readonly planAction = new DrawnRef<HTMLButtonElement>(this);
  private readonly statusAction = new DrawnRef<HTMLButtonElement>(this);
  private readonly statusPopover = new DrawnRef<HTMLDivElement>(this);
  private readonly documentDialog =
    new DrawnRef<CaffoldCurrentPlanDocumentDialog>(this);

  override connectedCallback() {
    super.connectedCallback();
    if (this.context) {
      this.requestRead();
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
  }

  setLiveUpdates(liveUpdates: WorkspaceLiveUpdates | null) {
    if (this.liveUpdates === liveUpdates) {
      return;
    }
    this.liveUpdates = liveUpdates;
    this.releaseWatch();
    if (this.context && this.isConnected) {
      this.requestRead();
    }
  }

  setContext({
    threadId: taskId,
    cwd,
    rootPath,
    showRootPath,
  }: CurrentPlanContext) {
    const next = {
      threadId: taskId.trim(),
      cwd: cwd.trim(),
      rootPath: (rootPath || cwd).trim(),
      showRootPath,
    };
    if (!next.threadId || !next.cwd) {
      this.deactivate();
      return;
    }
    if (
      this.context?.threadId === next.threadId &&
      this.context.cwd === next.cwd &&
      this.context.rootPath === next.rootPath &&
      this.context.showRootPath === next.showRootPath
    ) {
      return;
    }

    this.clearActivation();
    this.context = next;
    if (this.node !== CURRENT_PLAN_NODE.INACTIVE) {
      this.transition(CURRENT_PLAN_NODE.INACTIVE);
    }
    if (this.isConnected) {
      this.requestRead();
    }
  }

  deactivate() {
    this.clearActivation();
    this.context = null;
    if (this.node !== CURRENT_PLAN_NODE.INACTIVE) {
      this.transition(CURRENT_PLAN_NODE.INACTIVE);
    }
  }

  actionHintScope({ scopeId = "", ...pull }: ActionHintPull = {}) {
    const taskId = this.context?.threadId ?? "";
    return this.hints.scope({
      ...pull,
      scopeId: scopeId || `task:${taskId}:current-plan`,
    });
  }

  keyboardNavigationContexts() {
    return mergeKeyboardNavigationContexts(
      this.keyboard.contexts({ actionHints: (pull) => this.hints.scope(pull) }),
      this.documentDialog.value?.keyboardNavigationContexts() ?? [],
    );
  }

  override render() {
    const presentation = currentPlanPresentation({
      projection: this.projection,
      readError: this.readError,
      watchError: this.watchError,
    });
    const plan =
      presentation.presentation === "ready" ? this.projection?.plan : null;
    const attention = presentation.issues.length > 0;
    const popoverId = this.statusPopoverId;
    const documentIcon = inlineIcon(
      "FileText",
      "",
      "task-current-plan-segment-icon-svg",
    );
    const statusIcon = inlineIcon(
      "TriangleAlert",
      "",
      "task-current-plan-segment-icon-svg",
    );
    const planLabel = plan
      ? message(copy.openPlanTitle, { title: directionalValue(plan.title) })
      : message(copy.openPlan);
    const checklistLabel = !plan
      ? message(copy.openChecklist)
      : plan.total === 0
        ? message(copy.openChecklistNoItems)
        : message(copy.openChecklistCompletedTotalComplete, {
            completed: plan.completed,
            total: plan.total,
          });
    const statusLabel = message(copy.planStatusLabel, {
      label: presentation.label,
    });
    const refreshLabel =
      this.node === CURRENT_PLAN_NODE.READING
        ? message(copy.refreshing)
        : message(copy.refresh);
    // The status popover opens out of the strip, so only the strip's own
    // controls are clipped by it.
    const stripClipRoots = () => [this, this.strip.value];
    const taskId = this.context?.threadId ?? "";
    return html`
      <section
        ${drawn(this.strip)}
        class="task-current-plan-strip"
        aria-label=${message(copy.currentPlan)}
        data-presentation=${presentation.presentation || nothing}
        data-complete=${
          plan ? `${plan.total > 0 && plan.completed === plan.total}` : nothing
        }
        ?hidden=${!presentation.visible}
      >
        <div class="task-current-plan-main">
          <button
            ${drawn(this.planAction)}
            ${this.hints.button({
              id: "plan",
              label: planLabel,
              action: ACTION_HINT_ACTION.CURRENT_PLAN_DOCUMENT_OPEN,
              when: Boolean(plan?.planDocument?.path),
              clipRoots: stripClipRoots,
            })}
            type="button"
            class="task-current-plan-segment task-current-plan-plan-action"
            data-current-plan-action="plan"
            aria-label=${planLabel}
            ?hidden=${!plan}
            @click=${this.openPlan}
          >
            <span
              class="task-current-plan-segment-icon"
              data-current-plan-document-icon
              aria-hidden="true"
            >${documentIcon}</span>
            <strong
              class="task-current-plan-title"
              data-current-plan-title
              title=${plan?.title ?? ""}
            >${plan?.title ?? ""}</strong>
          </button>
          <button
            ${this.hints.button({
              id: "checklist",
              label: checklistLabel,
              action: ACTION_HINT_ACTION.CURRENT_PLAN_DOCUMENT_OPEN,
              when: Boolean(plan?.checklistDocument?.path),
              clipRoots: stripClipRoots,
            })}
            type="button"
            class="task-current-plan-segment task-current-plan-checklist-action"
            data-current-plan-action="checklist"
            aria-label=${checklistLabel}
            ?hidden=${!plan}
            @click=${this.openChecklist}
          >
            <span class="task-current-plan-progress" data-current-plan-progress
              >${progressText(plan)}</span
            >
          </button>
          <button
            ${drawn(this.statusAction)}
            ${this.hints.button({
              id: "status",
              label: statusLabel,
              action: ACTION_HINT_ACTION.CURRENT_PLAN_STATUS_OPEN,
              when: attention,
              clipRoots: stripClipRoots,
            })}
            type="button"
            class="task-current-plan-segment task-current-plan-status-action"
            data-current-plan-action="status"
            popovertarget=${popoverId}
            aria-label=${attention ? statusLabel : nothing}
            title=${attention ? presentation.label : nothing}
            ?hidden=${!attention}
          >
            <span
              class="task-current-plan-segment-icon
                task-current-plan-status-icon"
              data-current-plan-status-icon
              aria-hidden="true"
            >${statusIcon}</span>
            <span
              class="task-current-plan-status-label"
              data-current-plan-status-label
              ?hidden=${Boolean(plan)}
            >${presentation.label}</span>
          </button>
        </div>
      </section>
      <div
        ${drawn(this.statusPopover)}
        ${this.keyboard.popover({
          id: `task:${taskId}:current-plan:status`,
          label: message(copy.planStatus),
          sessionBound: presentation.refreshAvailable,
        })}
        id=${popoverId}
        class="task-current-plan-popover"
        popover="auto"
        @beforetoggle=${returnPopoverFocus}
        @caffold:keyboard-session-dismiss=${this.handleDismiss}
        aria-label=${message(copy.planStatus)}
      >
        <dl data-current-plan-issues>${presentation.issues.map(
          ({ label, detail }) =>
            html`<div><dt>${label}</dt><dd>${detail}</dd></div>`,
        )}</dl>
        <div
          class="task-current-plan-refresh"
          data-current-plan-refresh
          ?hidden=${!presentation.refreshAvailable}
        >
          <button
            ${this.hints.button({
              id: "refresh",
              label: refreshLabel,
              action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              badgeAt: "top-end",
            })}
            type="button"
            class="task-secondary-button"
            data-current-plan-action="refresh"
            @click=${this.requestRead}
          >${inlineIcon("RefreshCw", "", "task-action-icon")}${refreshLabel}</button>
        </div>
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </div>
      <caffold-current-plan-document-dialog
        ${drawn(this.documentDialog)}
      ></caffold-current-plan-document-dialog>
    `;
  }

  override willUpdate() {
    const focused = focusedElement();
    const popover = this.statusPopover.value;
    this.statusHadFocus = Boolean(
      focused &&
        (focused === this.statusAction.value ||
          (popover && containsAcrossShadowRoots(popover, focused))),
    );
  }

  // A plan with nothing to explain closes its status. Only a ready plan has
  // no issues, so its title segment takes focus from the status controls the
  // drawing just hid.
  override updated() {
    if (this.dataset.lifecycle !== this.node) {
      this.dataset.lifecycle = this.node;
    }
    const strip = this.strip.value;
    const status = this.statusAction.value;
    if (!strip?.hidden && status?.hidden && this.statusHadFocus) {
      this.planAction.value?.focus({ preventScroll: true });
    }
    if (strip?.hidden || status?.hidden) {
      this.hideStatusPopover();
    }
  }

  private clearActivation() {
    this.contextGeneration += 1;
    this.invalidateRequest();
    this.releaseWatch();
    this.documentDialog.value?.deactivate();
    this.hideStatusPopover();
    this.projection = null;
    this.readError = null;
    this.watchError = null;
  }

  private requestRead() {
    if (!this.context || !this.isConnected) {
      return;
    }
    if (this.transition(CURRENT_PLAN_NODE.READING)) {
      void this.readProjection();
    }
  }

  private async readProjection() {
    const context = this.context;
    if (!context) {
      return;
    }
    const generation = this.contextGeneration;
    const requestId = ++this.requestId;
    this.requestController?.abort();
    const controller = new AbortController();
    this.requestController = controller;
    let projection: CurrentPlanProjection | null = null;
    let readError: Error | null = null;
    try {
      projection = normalizeCurrentPlanProjection(
        await getCurrentPlan(context.cwd, controller.signal),
      );
    } catch (error) {
      if ((error as Error | null)?.name === "AbortError") {
        return;
      }
      readError = error instanceof Error ? error : new Error(`${error}`);
    }
    if (!this.acceptRead(generation, requestId, context)) {
      return;
    }
    this.requestController = null;
    if (readError || !projection) {
      this.readError = readError;
      // Without a subscribed Watch, the Task cwd supplies the ready, reconnect,
      // and change events that retry a failed read.
      if (!this.watchUnsubscribe) {
        this.bindWatch(context.cwd, generation);
      }
    } else {
      this.projection = projection;
      this.readError = null;
      this.bindWatch(projection.watchPath, generation);
    }
    this.transition(CURRENT_PLAN_NODE.SETTLED);
  }

  private acceptRead(
    generation: number,
    requestId: number,
    context: CurrentPlanContext,
  ) {
    return (
      this.isConnected &&
      this.node === CURRENT_PLAN_NODE.READING &&
      generation === this.contextGeneration &&
      requestId === this.requestId &&
      context === this.context
    );
  }

  private bindWatch(path: string, generation: number) {
    if (this.watchUnsubscribe && this.watchPath === path) {
      return;
    }
    // A reported interruption stays until the replacement Watch is ready.
    this.releaseWatch();
    this.watchPath = path;
    let readyObserved = false;
    this.watchUnsubscribe = subscribeToWatch(this.liveUpdates, path, {
      onReady: ({ recovered }) => {
        if (!this.acceptWatch(generation, path)) {
          return;
        }
        const closesRegistrationGap = !readyObserved;
        readyObserved = true;
        const interrupted = Boolean(this.watchError);
        this.watchError = null;
        if (
          closesRegistrationGap ||
          recovered ||
          interrupted ||
          this.readError
        ) {
          this.requestRead();
        }
      },
      onRecover: () => {
        if (this.acceptWatch(generation, path)) {
          this.requestRead();
        }
      },
      onChange: (change) => {
        if (!this.acceptWatch(generation, path)) {
          return;
        }
        const documents = currentPlanDocumentPaths(this.projection);
        if (
          documents.length === 0 ||
          documents.some((document) => watchChangeAffectsPath(change, document))
        ) {
          this.documentDialog.value?.refreshOpenDocument();
          this.requestRead();
        }
      },
      onError: (error) => {
        if (!this.acceptWatch(generation, path)) {
          return;
        }
        this.watchError =
          error instanceof Error ? error : new Error(`${error}`);
      },
    });
  }

  private acceptWatch(generation: number, path: string) {
    return (
      this.isConnected &&
      generation === this.contextGeneration &&
      this.watchPath === path
    );
  }

  private releaseWatch() {
    this.watchUnsubscribe?.();
    this.watchUnsubscribe = null;
    this.watchPath = "";
  }

  private invalidateRequest() {
    this.requestId += 1;
    this.requestController?.abort();
    this.requestController = null;
  }

  private transition(next: CurrentPlanNode) {
    if (!currentPlanTransitionAllowed(this.node, next)) {
      return false;
    }
    this.node = next;
    return true;
  }

  private openPlan(event: Event) {
    this.openDocument("plan", event.currentTarget as HTMLElement);
  }

  private openChecklist(event: Event) {
    this.openDocument("checklist", event.currentTarget as HTMLElement);
  }

  private openDocument(kind: "plan" | "checklist", opener: HTMLElement) {
    const plan = this.projection?.plan;
    const document =
      kind === "plan" ? plan?.planDocument : plan?.checklistDocument;
    if (!document) {
      return;
    }
    const rootPath = this.context?.rootPath ?? "";
    this.documentDialog.value?.openDocument({
      label: kind === "plan" ? message(copy.plan) : message(copy.checklist),
      document,
      displayPath: currentPlanDocumentDisplayPath(document.path, rootPath),
      pathTitle: this.context?.showRootPath ? document.path : "",
      rootPath,
      opener,
    });
  }

  private handleDismiss(event: Event) {
    if (event.target === this.statusPopover.value) {
      this.hideStatusPopover();
    }
  }

  private hideStatusPopover() {
    const popover = this.statusPopover.value;
    if (!popover?.matches(":popover-open")) {
      return;
    }
    try {
      popover.hidePopover();
    } catch {
      // The component may have been detached during a parent transition.
    }
  }
}

function progressText(
  plan: { completed: number; total: number } | null | undefined,
) {
  if (!plan) {
    return "";
  }
  return plan.total === 0
    ? message(copy.noChecklistItems)
    : `${plan.completed} / ${plan.total}`;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-current-plan": CaffoldCurrentPlan;
  }
}
