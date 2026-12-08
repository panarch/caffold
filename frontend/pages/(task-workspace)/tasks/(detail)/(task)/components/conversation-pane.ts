import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { mergeActionHintScopes } from "#app/action-hints.js";
import type { TaskDetail } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { localizedError, message } from "#app/localization.js";
import type { WorkspaceLiveUpdates } from "#app/pages/(task-workspace)/live-updates.js";
import {
  emptyScrollSurfaceScope,
  hasScrollLayoutBox,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import type {
  CaffoldTaskComposer,
  ComposerIntentDetail,
  ComposerSubmission,
  ComposerSubmitDetail,
  SubmissionResult,
} from "#tasks/components/composer.js";
import { NORMAL_SPEED } from "#tasks/components/task-turn-options.js";
import {
  isTaskActivelyWorking,
  isTaskTransportStale,
  type TaskTransportState,
} from "#tasks/runtime-state.js";
import { cleanLogicalPath } from "#tasks/task-format.js";
import { copy } from "./conversation-pane.locale.js";
import "./conversation-pane/components/conversation.js";
import type {
  CaffoldTaskConversation,
  ConversationIntent,
  ConversationSnapshot,
} from "./conversation-pane/components/conversation.js";
import "./conversation-pane/components/current-plan.js";
import type { CaffoldTaskCurrentPlan } from "./conversation-pane/components/current-plan.js";
import "./conversation-pane/components/follow-up-composer-dock.js";
import type { CaffoldTaskFollowUpComposerDock } from "./conversation-pane/components/follow-up-composer-dock.js";
import "./conversation-pane/components/handoff-dialog.js";
import type { CaffoldTaskHandoffDialog } from "./conversation-pane/components/handoff-dialog.js";

import styles from "./conversation-pane.css.js";

export type ConversationUpdateKind = ConversationSnapshot["updateKind"];

export interface FollowUpComposerState {
  threadId: string;
  cwd: string;
  detail: TaskDetail;
  transportState: TaskTransportState;
  turnChoices: "none" | "hold" | "release";
  allowHandoff: boolean;
  uploading: boolean;
  interrupting: boolean;
  interruptError: string;
  unavailableReason: string;
}

interface ConversationPaneSnapshot {
  active: boolean;
  transcript: ConversationSnapshot | null;
  composer: FollowUpComposerState | null;
  workspaceRoot: string;
  liveUpdates: WorkspaceLiveUpdates | null;
  submissionState: CaffoldTaskFollowUpComposerDock["submissionState"];
}

export type ConversationPaneIntent =
  | Exclude<ConversationIntent, { type: "suggested-prompt" }>
  | { type: "interrupt" }
  | {
      type: "submit";
      submission: ComposerSubmitDetail;
      resolve: (result: SubmissionResult) => void;
    };

/** The Task's transcript and input share one column on the Conversation screen and in the floating card. */
@customElement("caffold-task-conversation-pane")
export class CaffoldTaskConversationPane extends CaffoldElement {
  static override styles = styles;

  private readonly transcript = new DrawnRef<CaffoldTaskConversation>(this);
  private readonly dock = new DrawnRef<CaffoldTaskFollowUpComposerDock>(this);
  private readonly plan = new DrawnRef<CaffoldTaskCurrentPlan>(this);
  private readonly handoffDialog = new DrawnRef<CaffoldTaskHandoffDialog>(this);

  override render() {
    return html`<section class="task-conversation-pane" aria-label=${message(copy.taskConversation)}>
      <caffold-task-conversation
        ${drawn(this.transcript)}
        @caffold:task-conversation-intent=${this.conversationIntent}
      ></caffold-task-conversation>
      <caffold-task-follow-up-composer-dock
        ${drawn(this.dock)}
        @caffold:task-composer-submit=${this.composerSubmit}
        @caffold:task-composer-intent=${this.composerIntent}
        @caffold:task-composer-layout-change=${this.composerResized}
      >
        <caffold-task-current-plan slot="current-plan" ${drawn(this.plan)}></caffold-task-current-plan>
      </caffold-task-follow-up-composer-dock>
      <caffold-task-handoff-dialog ${drawn(this.handoffDialog)}></caffold-task-handoff-dialog>
    </section>`;
  }

  setSnapshot({
    active,
    transcript,
    composer,
    workspaceRoot,
    liveUpdates,
    submissionState,
  }: ConversationPaneSnapshot) {
    // New Task hands its first prompt to the mounted input in this same turn.
    this.performUpdate();
    const dock = this.dock.value;
    if (dock) dock.submissionState = submissionState;
    this.setLiveUpdates(liveUpdates);
    if (transcript?.task) {
      const cwdPath = transcript.task.cwdPath;
      const cwd =
        typeof cwdPath === "string" ? cleanLogicalPath(cwdPath) || "." : "";
      this.plan.value?.setContext({
        threadId: transcript.threadId,
        cwd,
        rootPath: workspaceRoot || cwd,
      });
    } else {
      this.plan.value?.deactivate();
    }
    this.handoffDialog.value?.retainFor(
      active ? composer?.threadId : undefined,
    );
    this.setComposer(composer);
    this.transcript.value?.setActive(active);
    if (transcript) this.transcript.value?.setSnapshot(transcript);
  }

  setComposer(state: FollowUpComposerState | null) {
    const dock = this.dock.value;
    if (!dock) return;
    dock.workspaceAccess = state?.detail.workspaceAccess;
    dock.unavailableReason = state?.unavailableReason ?? "";
    if (!state) {
      dock.deactivate();
      return;
    }
    const { detail, turnChoices } = state;
    const access = detail.workspaceAccess;
    const readOnly = access?.mode === "readOnly";
    const turnActive =
      isTaskActivelyWorking(detail.task) ||
      detail.worktreeContinuation?.status === "pending";
    dock.show(
      {
        threadId: state.threadId,
        cwd: state.cwd,
        readOnly,
        disabled:
          isTaskTransportStale(state.transportState) ||
          Boolean(access && access.mode !== "readWrite"),
        settingsLocked: turnActive || readOnly || turnChoices === "hold",
        allowHandoff: state.allowHandoff,
        turnActive,
        uploading: state.uploading,
        interrupting: state.interrupting,
        interruptError: state.interruptError,
        provider: `${detail.provider ?? ""}`.trim(),
        model: `${detail.model ?? ""}`.trim(),
        effort: `${detail.reasoningEffort ?? ""}`.trim(),
        speed: detail.speed ?? NORMAL_SPEED,
        permissionMode: `${detail.permissionMode ?? ""}`.trim(),
      },
      detail.context,
      detail.commands ?? [],
      turnChoices === "release",
    );
  }

  setLiveUpdates(liveUpdates: WorkspaceLiveUpdates | null) {
    this.plan.value?.setLiveUpdates(liveUpdates);
  }

  pauseReading() {
    this.transcript.value?.setActive(false);
  }

  deactivate({ retainComposerDom = false } = {}) {
    this.pauseReading();
    this.handoffDialog.value?.deactivate();
    this.dock.value?.deactivate({ retainComposerDom });
    this.plan.value?.deactivate();
  }

  adoptSubmission(threadId: string, submission: Partial<ComposerSubmission>) {
    const composer = this.dock.value?.activeComposer;
    if (!composer || composer.context.threadId !== threadId) return false;
    const adopted = composer.adoptSubmission({ ...submission, threadId });
    if (!adopted) return false;
    this.submit(composer, adopted);
    return true;
  }

  restoreCancelledPrompts(
    threadId: string,
    prompts: Parameters<CaffoldTaskComposer["restoreCancelledPrompts"]>[0],
  ) {
    const composer = this.dock.value?.activeComposer;
    if (composer?.context.threadId === threadId) {
      composer.restoreCancelledPrompts(prompts);
    }
  }

  setPromptUploadProgress(
    eventId: string,
    progress: Parameters<CaffoldTaskConversation["setPromptUploadProgress"]>[1],
  ) {
    this.transcript.value?.setPromptUploadProgress(eventId, progress);
  }

  setApprovalError(approvalId: string, error: Error | null) {
    this.transcript.value?.setApprovalError(approvalId, error);
  }

  hasScrollSnapshot(threadId: string) {
    return this.transcript.value?.hasScrollSnapshot(threadId) ?? false;
  }

  reconcileViewportResize() {
    this.transcript.value?.reconcileViewportResize();
  }

  actionHintScope(scopeId: string, parent: Element) {
    const clipRoots = [parent, this];
    return mergeActionHintScopes(
      { mutationRoots: [this, this.renderRoot] },
      this.dock.value?.actionHintScope({ scopeId, clipRoots }),
      this.handoffDialog.value?.actionHintScope(),
      this.transcript.value?.actionHintScope({
        scopeId: `${scopeId}:conversation`,
        clipRoots,
      }),
      this.plan.value?.actionHintScope({
        scopeId: `${scopeId}:current-plan`,
        clipRoots,
      }),
    );
  }

  keyboardNavigationContexts(scopeId: string) {
    return mergeKeyboardNavigationContexts(
      this.handoffDialog.value?.keyboardNavigationContexts() ?? [],
      this.dock.value?.keyboardNavigationContexts(scopeId) ?? [],
      this.plan.value?.keyboardNavigationContexts() ?? [],
      this.transcript.value?.keyboardNavigationContexts() ?? [],
    );
  }

  scrollSurfaceScope() {
    const transcript = this.transcript.value;
    return transcript && hasScrollLayoutBox(transcript)
      ? transcript.scrollSurfaceScope()
      : emptyScrollSurfaceScope();
  }

  private conversationIntent(event: CustomEvent<ConversationIntent>) {
    event.stopPropagation();
    const intent = event.detail;
    if (intent.type === "suggested-prompt") {
      this.dock.value?.activeComposer?.appendSuggestedPrompt(intent.prompt);
    } else {
      this.request(intent);
    }
  }

  private composerResized(event: Event) {
    event.stopPropagation();
    if (this.dock.value?.composerForEvent(event))
      this.reconcileViewportResize();
  }

  private composerIntent(event: CustomEvent<ComposerIntentDetail>) {
    event.stopPropagation();
    const dock = this.dock.value;
    const composer = dock?.composerForEvent(event);
    if (!composer || !dock) return;
    if (event.detail.type === "handoff") {
      const { threadId, cwd, allowHandoff, provider } = composer.context;
      if (!threadId || !allowHandoff || event.detail.provider === provider)
        return;
      void this.handoffDialog.value?.open(
        {
          taskId: threadId,
          cwd,
          managed: dock.workspaceAccess?.ownerTaskId === threadId,
          targetProvider: event.detail.provider,
        },
        event.detail.opener,
      );
    }
    if (event.detail.type === "interrupt") this.request({ type: "interrupt" });
  }

  private composerSubmit(event: CustomEvent<ComposerSubmitDetail>) {
    event.stopPropagation();
    const composer = this.dock.value?.composerForEvent(event);
    if (composer) this.submit(composer, event.detail);
  }

  private submit(
    composer: CaffoldTaskComposer,
    submission: ComposerSubmitDetail,
  ) {
    const { submissionId, threadId } = submission;
    if (
      composer.context.threadId !== threadId ||
      this.dock.value?.activeComposer !== composer
    ) {
      composer.resolveSubmission(submissionId, {
        status: "rejected",
        error: localizedError(copy.promptBelongsTaskThatNoLongerSelected),
      });
      return;
    }
    this.request({
      type: "submit",
      submission,
      // Delivery can finish after another Task's input is on screen.
      resolve: (result) => {
        composer.resolveSubmission(submissionId, result);
        this.dock.value?.submissionFinished(composer);
      },
    });
  }

  private request(intent: ConversationPaneIntent) {
    this.dispatchEvent(
      new CustomEvent<ConversationPaneIntent>(
        "caffold:task-conversation-pane-intent",
        {
          bubbles: true,
          composed: true,
          detail: intent,
        },
      ),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-conversation-pane": CaffoldTaskConversationPane;
  }
  interface HTMLElementEventMap {
    "caffold:task-conversation-pane-intent": CustomEvent<ConversationPaneIntent>;
  }
}
