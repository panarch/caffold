import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
  withActionHintOcclusionRoots,
} from "#app/action-hints.js";
import type { ActiveTask, BotTaskList } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import { directionalValue, message } from "#app/localization.js";
import "#app/pages/(task-workspace)/components/(conversation)/conversation-status-chip.js";
import {
  taskStatusKey,
  taskStatusView,
} from "#app/pages/(task-workspace)/runtime-state.js";
import {
  formatRelativeAgePresentation,
  sectionLabel,
} from "#app/pages/(task-workspace)/task-format.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "#components/loading-text.js";
import { copy } from "./subscribed-tasks.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import detailsPopover from "#app/component-styles/details-popover.css.js";
import clippedName from "#app/pages/(task-workspace)/component-styles/clipped-name.css.js";
import styles from "./subscribed-tasks.css.js";

// Bot detail keeps the subscription live even while this popover is closed.
@customElement("caffold-bot-subscribed-tasks")
export class CaffoldBotSubscribedTasks extends CaffoldElement {
  static override styles = [
    scopedStyle(compactIconButton, ".tool"),
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(detailsPopover, ".popover"),
    scopedStyle(buttonStyle, ".retry"),
    scopedStyle(clippedName, ".task-title"),
    styles,
  ];

  @property({ attribute: false }) accessor botId = "";
  @property({ attribute: false }) accessor list: BotTaskList | null = null;
  @property({ attribute: false }) accessor failed = false;
  @property({ attribute: false }) accessor blockedTitle: string | null = null;
  @state() private accessor tasksOpen = false;

  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly trigger = new DrawnRef<HTMLButtonElement>(this);
  private readonly tasks = new DrawnRef<HTMLElement>(this);
  private readonly heading = new DrawnRef<HTMLElement>(this);
  private clock?: number;

  override disconnectedCallback() {
    this.stopClock();
    super.disconnectedCallback();
  }

  close() {
    if (this.tasks.value?.matches(":popover-open"))
      this.tasks.value.hidePopover();
  }

  actionHintScope(pull: ActionHintPull) {
    return this.hints.scope(pull);
  }

  keyboardNavigationContexts(scopeId: string) {
    return this.keyboard.contexts({
      scopeId,
      actionHints: (pull) =>
        mergeActionHintScopes(
          withActionHintOcclusionRoots(
            this.hints.scope(pull),
            this.heading.value ? [this.heading.value] : [],
          ),
        ),
    });
  }

  protected override update(changes: PropertyValues<this>) {
    // Return to the opener if the focused row or retry button disappears.
    const focus = this.shadowRoot?.activeElement;
    const inside = focus && this.tasks.value?.contains(focus);
    super.update(changes);
    if (inside && !focus.isConnected && this.tasksOpen)
      this.trigger.value?.focus({ preventScroll: true });
  }

  override render() {
    const tasks = message(copy.subscribedTasks);
    return html`
      <button
        ${drawn(this.trigger)}
        ${this.hints.button({
          id: `${this.botId}:tasks:open`,
          label: tasks,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        })}
        type="button" class="tool" popovertarget="tasks"
        aria-label=${tasks} title=${tasks}
      >${inlineIcon("ListTodo", "", "icon")}</button>
      <div
        ${drawn(this.tasks)}
        ${this.keyboard.popover({ id: `${this.botId}:tasks`, label: tasks, sessionBound: true })}
        class="popover tasks" id="tasks" popover="auto" aria-label=${tasks}
        @beforetoggle=${this.toggleTasks}
        @caffold:keyboard-session-dismiss=${this.close}
      >
        <div class="heading" ${drawn(this.heading)}><h3>${tasks}</h3></div>
        ${this.tasksOpen && this.failed ? this.taskError() : nothing}
        ${this.tasksOpen ? this.taskContent() : nothing}
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </div>
    `;
  }

  private taskError() {
    const label = message(copy.retry);
    return html`<div class="task-notice">
      <span role="alert">${message(copy.tasksUnavailable)}</span>
      <button
        ${this.hints.button({ id: "tasks:retry", label, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
        type="button" class="retry"
        @click=${() => this.dispatchEvent(new CustomEvent("caffold:retry-bot-tasks", { bubbles: true, composed: true }))}
      >${inlineIcon("RefreshCw", "", "icon")}${label}</button>
    </div>`;
  }

  private taskContent() {
    const list = this.list;
    if (!list)
      return this.failed
        ? nothing
        : html`<caffold-loading-text>${message(copy.loadingTasks)}</caffold-loading-text>`;
    if (!list.sections.length && !list.unsectioned.length)
      return html`<div class="task-notice" role="status">${message(copy.emptyTasks)}</div>`;
    return html`
      ${repeat(
        list.sections,
        (section) => section.id,
        (section) => this.taskSection(section.name, section.tasks),
      )}
      ${list.unsectioned.length ? this.taskSection(message(copy.sectionRecovery), list.unsectioned, true) : nothing}
    `;
  }

  private taskSection(name: string, tasks: ActiveTask[], recovery = false) {
    return html`<section>
      <h4 title=${name}><bdi>${sectionLabel(name)}</bdi></h4>
      ${repeat(
        tasks,
        (task) => task.taskId,
        (task) => this.taskButton(task, recovery),
      )}
    </section>`;
  }

  private taskButton(task: ActiveTask, recovery: boolean) {
    return html`<button
      ${this.hints.button({
        id: `task:${task.taskId}`,
        label: message(
          recovery ? copy.openTaskRecoveryTitle : copy.openTaskTitle,
          {
            title: directionalValue(task.title),
          },
        ),
        action: recovery
          ? ACTION_HINT_ACTION.TASK_OPEN_RECOVERY
          : ACTION_HINT_ACTION.TASK_OPEN,
        clipRoots: () => [this.tasks.value],
      })}
      type="button" class="subscribed-task"
      title=${this.blockedTitle ?? task.title}
      aria-busy=${taskStatusKey(task) === "running" ? "true" : nothing}
      ?disabled=${this.blockedTitle !== null}
      @click=${() => this.selectTask(task.taskId, recovery)}
    >
      <bdi class="task-title">${task.title}</bdi>
      <span class="task-indicators">
        ${task.worktree ? inlineIcon("GitBranch", message(copy.linkedWorktree), "task-worktree") : nothing}
        <span class="task-meta">${this.taskMeta(task, recovery)}</span>
      </span>
    </button>`;
  }

  private taskMeta(task: ActiveTask, recovery: boolean) {
    if (recovery) {
      const label = message(copy.sectionPlacementPending);
      return html`<span title=${label}>${inlineIcon("TriangleAlert", label, "task-recovery")}</span>`;
    }
    if (taskStatusView(task)) {
      return html`<caffold-conversation-status-chip .task=${task} staggered></caffold-conversation-status-chip>`;
    }
    if (task.unseen) {
      const label = message(copy.completedNotViewed);
      return html`<span class="task-unseen" role="img" title=${label} aria-label=${label}></span>`;
    }
    const ms = task.lastCompletedMs ?? task.recencyMs ?? task.updatedMs;
    const date = new Date(ms);
    const age = formatRelativeAgePresentation(ms);
    return html`<time
      dir="ltr"
      datetime=${Number.isNaN(date.getTime()) ? "" : date.toISOString()}
      aria-label=${age.label}
    >${age.text}</time>`;
  }

  private toggleTasks(event: ToggleEvent) {
    returnPopoverFocus(event);
    this.tasksOpen = event.newState === "open";
    if (this.tasksOpen) {
      this.clock = window.setInterval(() => this.requestUpdate(), 60_000);
    } else {
      this.stopClock();
    }
  }

  private stopClock() {
    window.clearInterval(this.clock);
    this.clock = undefined;
  }

  private selectTask(taskId: string, recovery: boolean) {
    this.close();
    this.dispatchEvent(
      new CustomEvent("caffold:bot-task-select", {
        bubbles: true,
        composed: true,
        detail: { taskId, recovery },
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-bot-subscribed-tasks": CaffoldBotSubscribedTasks;
  }
}
