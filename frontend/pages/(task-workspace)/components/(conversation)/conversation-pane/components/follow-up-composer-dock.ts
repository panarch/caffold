import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { AgentCommand, TaskDetail } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { closestAcrossShadowRoots } from "#app/shadow-roots.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./follow-up-composer-dock.locale.js";
import "#app/pages/(task-workspace)/components/(conversation)/composer.js";
import type {
  CaffoldComposer,
  ComposerContext,
} from "#app/pages/(task-workspace)/components/(conversation)/composer.js";

import styles from "./follow-up-composer-dock.css.js";

const CLEAN_INACTIVE_LIMIT = 6;

/** Keeps each Task's own input below the conversation and places its Current Plan above it. */
@customElement("caffold-follow-up-composer-dock")
export class CaffoldFollowUpComposerDock extends CaffoldElement {
  static override styles = styles;

  @property({ attribute: false })
  accessor workspaceAccess: TaskDetail["workspaceAccess"];

  @property({ attribute: false })
  accessor unavailableReason = "";

  // Detail owns prompt requests and messages whose delivery is still unknown.
  submissionState: (threadId: string) => "pending" | "outcomeUnknown" | null =
    () => null;

  // In visit order, oldest first. Only the displayed Composer is mounted.
  private readonly composers = new Map<string, CaffoldComposer>();
  private readonly mount = new DrawnRef<HTMLDivElement>(this);
  private readonly hints = new ActionHints(this);

  get activeComposer() {
    return (this.mount.value?.firstElementChild ??
      null) as CaffoldComposer | null;
  }

  show(
    context: Partial<ComposerContext> & Pick<ComposerContext, "threadId">,
    usage: TaskDetail["context"],
    commands: readonly AgentCommand[],
    releaseOverrides: boolean,
    bot = false,
  ) {
    // The caller can immediately hand a newly created Task its first prompt.
    this.performUpdate();
    const mount = this.mount.value;
    if (!mount) return;
    const { threadId } = context;
    const composer =
      this.composers.get(threadId) ??
      document.createElement("caffold-composer");
    composer.setContext({
      ...context,
      mode: "follow-up",
      className: "task-follow-up-form",
      placeholder: bot ? copy.sendBotPrompt : copy.sendAnotherPromptTask,
      ariaLabel: copy.followUpPrompt,
      submitLabel: copy.sendPrompt,
      unavailableReason: this.unavailableReason,
    });
    if (releaseOverrides) composer.resetOverrides();
    composer.setContextUsage(usage ?? null);
    composer.setCommands(commands);

    const previous = this.activeComposer;
    if (previous !== composer) {
      if (previous) this.endEditing(previous);
      composer.dataset.threadId = threadId;
      this.composers.delete(threadId);
      this.composers.set(threadId, composer);
      mount.replaceChildren(composer);
    }
    this.prune();
  }

  deactivate({ retainComposerDom = false } = {}) {
    const composer = this.activeComposer;
    if (!composer) return;
    this.endEditing(composer);
    if (!retainComposerDom) {
      composer.remove();
      this.prune();
    }
  }

  submissionFinished(composer: CaffoldComposer) {
    if (this.composers.get(composer.context.threadId) !== composer) return;
    if (this.activeComposer !== composer) this.endEditing(composer);
    this.prune();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.activeComposer?.remove();
    this.composers.clear();
  }

  private endEditing(composer: CaffoldComposer) {
    const { threadId } = composer.context;
    if (
      composer.endEditingLifetime({
        preserveOptions: this.submissionState(threadId) === "pending",
      })
    ) {
      this.forgetOptions(threadId);
    }
  }

  private prune() {
    const active = this.activeComposer;
    const clean = [];
    for (const [threadId, composer] of this.composers) {
      if (
        composer !== active &&
        !composer.hasRestorableState() &&
        !this.submissionState(threadId)
      ) {
        clean.push(threadId);
      }
    }
    for (const threadId of clean.slice(0, -CLEAN_INACTIVE_LIMIT)) {
      this.composers.delete(threadId);
      this.forgetOptions(threadId);
    }
  }

  private forgetOptions(threadId: string) {
    this.dispatchEvent(
      new CustomEvent("caffold:composer-options-ended", {
        bubbles: true,
        composed: true,
        detail: { threadId },
      }),
    );
  }

  composerForEvent(event: Event) {
    const composer = this.activeComposer;
    return composer &&
      closestAcrossShadowRoots(
        event.composedPath()[0] as Node,
        "caffold-composer",
      ) === composer
      ? composer
      : null;
  }

  actionHintScope(pull: ActionHintPull) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      this.activeComposer?.actionHintScope(pull),
    );
  }

  keyboardNavigationContexts(scopeId: string) {
    return this.activeComposer?.keyboardNavigationContexts({ scopeId }) ?? [];
  }

  override render() {
    const access = this.workspaceAccess;
    const notice =
      access?.mode === "readOnly"
        ? html`${message(copy.readOnlyWorktree)} <a ${this.hints.link({ id: "workspace-owner", label: message(copy.openCurrentWorkspaceOwner), action: ACTION_HINT_ACTION.LINK_OPEN })} href=${`/tasks/${encodeURIComponent(access.ownerTaskId ?? "")}`}>${message(copy.openCurrentTask)}</a>`
        : access?.mode === "unavailable"
          ? access.reason
          : this.unavailableReason;
    return html`${notice ? html`<p class="task-follow-up-composer-notice" role="status">${notice}</p>` : nothing}
      <slot name="current-plan"></slot>
      <div ${drawn(this.mount)} class="task-follow-up-composer-slot"></div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-follow-up-composer-dock": CaffoldFollowUpComposerDock;
  }
  interface HTMLElementEventMap {
    "caffold:composer-options-ended": CustomEvent<{ threadId: string }>;
  }
}
