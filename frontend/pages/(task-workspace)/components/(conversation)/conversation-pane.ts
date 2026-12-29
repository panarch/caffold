import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { mergeActionHintScopes } from "#app/action-hints.js";
import type { TaskDetail, TaskSettingChange } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { localizedError, message } from "#app/localization.js";
import type {
  CaffoldComposer,
  ComposerIntentDetail,
  ComposerSubmission,
  ComposerSubmitDetail,
  SubmissionResult,
} from "#app/pages/(task-workspace)/components/(conversation)/composer.js";
import { NORMAL_SPEED } from "#app/pages/(task-workspace)/components/(conversation)/turn-options.js";
import type { WorkspaceLiveUpdates } from "#app/pages/(task-workspace)/live-updates.js";
import {
  isTaskActivelyWorking,
  isTaskTransportStale,
  type TaskTransportState,
} from "#app/pages/(task-workspace)/runtime-state.js";
import { cleanLogicalPath } from "#app/pages/(task-workspace)/task-format.js";
import {
  emptyScrollSurfaceScope,
  hasScrollLayoutBox,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./conversation-pane.locale.js";
import "./conversation-pane/components/conversation.js";
import type {
  CaffoldConversation,
  ConversationIntent,
  ConversationSnapshot,
} from "./conversation-pane/components/conversation.js";
import "./conversation-pane/components/current-plan.js";
import type { CaffoldCurrentPlan } from "./conversation-pane/components/current-plan.js";
import "./conversation-pane/components/follow-up-composer-dock.js";
import type { CaffoldFollowUpComposerDock } from "./conversation-pane/components/follow-up-composer-dock.js";

import styles from "./conversation-pane.css.js";

export type ConversationUpdateKind = ConversationSnapshot["updateKind"];

export interface FollowUpComposerState {
  taskId: string;
  cwd: string;
  detail: TaskDetail;
  transportState: TaskTransportState;
  turnChoices: "none" | "hold" | "release";
  allowHandoff: boolean;
  uploading: boolean;
  interrupting: boolean;
  updatingSettings?: boolean;
  interruptError: string;
  unavailableReason: string;
}

interface ConversationPaneSnapshot {
  active: boolean;
  transcript: ConversationSnapshot | null;
  composer: FollowUpComposerState | null;
  workspaceRoot: string;
  liveUpdates: WorkspaceLiveUpdates | null;
  submissionState: CaffoldFollowUpComposerDock["submissionState"];
}

export { ConversationState } from "./conversation-pane/state.js";

export type ConversationPaneIntent =
  | Extract<ComposerIntentDetail, { type: "handoff" }>
  | { type: "setting"; change: TaskSettingChange }
  | Exclude<ConversationIntent, { type: "suggested-prompt" }>
  | { type: "interrupt" }
  | {
      type: "submit";
      submission: ComposerSubmitDetail;
      resolve: (result: SubmissionResult) => void;
    };

/** The Task's transcript and input share one column on the Conversation screen and in the floating card. */
@customElement("caffold-conversation-pane")
export class CaffoldConversationPane extends CaffoldElement {
  static override styles = styles;

  private readonly transcript = new DrawnRef<CaffoldConversation>(this);
  private readonly dock = new DrawnRef<CaffoldFollowUpComposerDock>(this);
  private readonly plan = new DrawnRef<CaffoldCurrentPlan>(this);

  override render() {
    return html`<section class="task-conversation-pane" aria-label=${message(copy.taskConversation)}>
      <caffold-conversation
        ${drawn(this.transcript)}
        @caffold:conversation-intent=${this.conversationIntent}
      ></caffold-conversation>
      <caffold-follow-up-composer-dock
        ${drawn(this.dock)}
        @caffold:turn-options-setting=${this.settingPicked}
        @caffold:composer-submit=${this.composerSubmit}
        @caffold:composer-intent=${this.composerIntent}
        @caffold:composer-layout-change=${this.composerResized}
      >
        <caffold-current-plan slot="current-plan" ${drawn(this.plan)}></caffold-current-plan>
      </caffold-follow-up-composer-dock>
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
        taskId: transcript.taskId,
        cwd,
        rootPath: workspaceRoot || cwd,
        showRootPath: !transcript.task.botId,
      });
    } else {
      this.plan.value?.deactivate();
    }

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
        taskId: state.taskId,
        cwd: state.cwd,
        readOnly,
        disabled:
          Boolean(state.updatingSettings) ||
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
      Boolean(detail.task?.botId),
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
    this.dock.value?.deactivate({ retainComposerDom });
    this.plan.value?.deactivate();
  }

  adoptSubmission(taskId: string, submission: Partial<ComposerSubmission>) {
    const composer = this.dock.value?.activeComposer;
    if (!composer || composer.context.taskId !== taskId) return false;
    const adopted = composer.adoptSubmission({
      ...submission,
      taskId,
    });
    if (!adopted) return false;
    this.submit(composer, adopted);
    return true;
  }

  restoreCancelledPrompts(
    taskId: string,
    prompts: Parameters<CaffoldComposer["restoreCancelledPrompts"]>[0],
  ) {
    const composer = this.dock.value?.activeComposer;
    if (composer?.context.taskId === taskId) {
      composer.restoreCancelledPrompts(prompts);
    }
  }

  setPromptUploadProgress(
    eventId: string,
    progress: Parameters<CaffoldConversation["setPromptUploadProgress"]>[1],
  ) {
    this.transcript.value?.setPromptUploadProgress(eventId, progress);
  }

  setApprovalError(approvalId: string, error: Error | null) {
    this.transcript.value?.setApprovalError(approvalId, error);
  }

  hasScrollSnapshot(taskId: string) {
    return this.transcript.value?.hasScrollSnapshot(taskId) ?? false;
  }

  reconcileViewportResize() {
    this.transcript.value?.reconcileViewportResize();
  }

  actionHintScope(scopeId: string, parent: Element) {
    const clipRoots = [parent, this];
    return mergeActionHintScopes(
      { mutationRoots: [this, this.renderRoot] },
      this.dock.value?.actionHintScope({ scopeId, clipRoots }),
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

  private settingPicked(event: CustomEvent<TaskSettingChange>) {
    event.stopPropagation();
    if (this.dock.value?.composerForEvent(event))
      this.request({ type: "setting", change: event.detail });
  }

  setRequestError(error: string | Error) {
    this.dock.value?.activeComposer?.setRequestError(error);
  }

  private composerIntent(event: CustomEvent<ComposerIntentDetail>) {
    event.stopPropagation();
    const dock = this.dock.value;
    const composer = dock?.composerForEvent(event);
    if (!composer || !dock) return;
    if (event.detail.type === "handoff") {
      const { taskId, allowHandoff, provider } = composer.context;
      if (taskId && allowHandoff && event.detail.provider !== provider)
        this.request(event.detail);
    }
    if (event.detail.type === "interrupt") this.request({ type: "interrupt" });
  }

  private composerSubmit(event: CustomEvent<ComposerSubmitDetail>) {
    event.stopPropagation();
    const composer = this.dock.value?.composerForEvent(event);
    if (composer) this.submit(composer, event.detail);
  }

  private submit(composer: CaffoldComposer, submission: ComposerSubmitDetail) {
    const { submissionId, taskId } = submission;
    if (
      composer.context.taskId !== taskId ||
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
        "caffold:conversation-pane-intent",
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
    "caffold-conversation-pane": CaffoldConversationPane;
  }

  interface HTMLElementEventMap {
    "caffold:conversation-pane-intent": CustomEvent<ConversationPaneIntent>;
  }
}
