import {
  discardTaskUploads,
  sendTaskPrompt,
  type TaskEvent,
  type TaskSettings,
} from "#app/api.js";
import { localizedError } from "#app/localization.js";
import type {
  ComposerSubmission,
  SubmissionResult,
} from "#app/pages/(task-workspace)/components/(conversation)/composer.js";
import {
  classifyPromptFailure,
  PROMPT_SUBMISSION_STATE,
  withPromptSubmissionState,
} from "#app/pages/(task-workspace)/runtime-state.js";
import {
  appendOptimisticEvent,
  confirmedPromptEvent,
  eventIdentityKey,
  handoffOptimisticSubmission,
  optimisticUserMessageEvent,
} from "#app/pages/(task-workspace)/task-events.js";
import type { TaskConversations } from "./conversation.js";
import { UploadDiscards } from "./prompt-submission/discards.js";
import {
  PROMPT_SUBMISSION_EVENT as EVENT,
  PROMPT_SUBMISSION_NODE as NODE,
  nextPromptSubmissionNode,
  type PromptSubmissionEvent,
  type PromptSubmissionNode,
} from "./prompt-submission/state.js";
import { PromptUpload } from "./prompt-submission/upload.js";
import { copy } from "./prompt-submission.locale.js";

type PromptToSend = Pick<
  ComposerSubmission,
  "taskId" | "prompt" | "attachments"
> & {
  options: ComposerSubmission["options"] & {
    activeTurnId: string | null;
    workspaceId?: string;
    expected?: TaskSettings;
  };
};

interface PendingPrompt
  extends Pick<ComposerSubmission, "prompt" | "attachments"> {
  taskId: string;
  eventId: string;
  node: PromptSubmissionNode;
  upload: PromptUpload | null;
  accepted: Awaited<ReturnType<typeof sendTaskPrompt>> | null;
  visibleUserItems: Set<string> | null;
  resolve: (result: SubmissionResult) => void;
}

interface SubmissionHost {
  progress(eventId: string, progress: PromptUpload["progress"] | null): void;
  changed(taskId: string, change: "submitted" | "updated" | "withdrawn"): void;
  holdTurnChoices(taskId: string, revision: number | null): void;
  reportFailure(taskId: string, error: unknown): void;
}

/** One pending prompt per Task, from Send until the agent's history holds it. */
export class PromptSubmissions {
  private readonly pending = new Map<string, PendingPrompt>();
  private sequence = 0;
  private readonly discards = new UploadDiscards({
    discard: discardTaskUploads,
  });

  constructor(
    private readonly conversations: Pick<
      TaskConversations,
      "events" | "setEvents"
    >,
    private readonly host: SubmissionHost,
  ) {}

  async submit(
    { taskId, prompt, attachments, options }: PromptToSend,
    resolve: PendingPrompt["resolve"],
  ) {
    const node = nextPromptSubmissionNode(
      this.pending.get(taskId)?.node ?? NODE.IDLE,
      attachments.length ? EVENT.SUBMIT_WITH_FILES : EVENT.SUBMIT,
    );
    if (!node) {
      resolve({
        status: "rejected",
        error: localizedError(copy.promptAlreadyBeingSubmittedForTask),
      });
      return;
    }

    const upload = attachments.length
      ? new PromptUpload(prompt, attachments, options.workspaceId)
      : null;
    const text = upload?.text ?? prompt;
    const event = optimisticUserMessageEvent(
      taskId,
      text,
      attachments.filter((file) => file.imageInput),
      ++this.sequence,
      upload?.paths,
    );
    const request: PendingPrompt = {
      taskId,
      eventId: event.id,
      prompt,
      attachments,
      node,
      upload,
      accepted: null,
      visibleUserItems: null,
      resolve,
    };

    this.pending.set(taskId, request);
    this.conversations.setEvents(
      taskId,
      appendOptimisticEvent(this.conversations.events(taskId), event),
    );
    this.host.changed(taskId, "submitted");

    if (upload && !(await this.uploadFiles(request, upload))) return;
    await this.sendPrompt(request, text, options);
  }

  stopUpload(taskId: string) {
    const request = this.pending.get(taskId);
    if (!request?.upload || !this.transition(request, EVENT.STOP)) return;
    request.upload.stop();
    this.withdraw(request, null);
  }

  visibleEvents(taskId: string) {
    const events = this.conversations.events(taskId);
    const request = this.pending.get(taskId);
    const visible = request?.visibleUserItems;
    if (request?.node !== NODE.SENDING || !visible) return events;
    // The POST names this browser's message. Until then a new user item
    // could be its echo. Keep receiving the full projection in the meantime.
    return events.filter(
      (event) =>
        event.type !== "user_message" ||
        !event.payload?.itemId ||
        event.promptRowId ||
        visible.has(eventIdentityKey(event)),
    );
  }

  observe(taskId: string, events: TaskEvent[]) {
    const request = this.pending.get(taskId);
    const accepted = request?.accepted;
    if (!request || !accepted) return;
    if (!confirmedPromptEvent(events, accepted)) return;
    if (
      this.transition(request, EVENT.CANONICAL_CONFIRMED) &&
      !accepted.steered
    ) {
      this.host.holdTurnChoices(taskId, accepted.revision);
    }
  }

  queuedTurn(taskId: string) {
    const accepted = this.pending.get(taskId)?.accepted;
    return accepted?.queued ? accepted.turnId : null;
  }

  reclaim(taskId: string, turnId: string) {
    const request = this.pending.get(taskId);
    if (
      !request ||
      this.queuedTurn(taskId) !== turnId ||
      !this.transition(request, EVENT.QUEUE_RECLAIMED)
    )
      return [];
    const events = this.conversations.events(taskId);
    // The admitted unqueue guarantees the turn will never read its files.
    // Restore browser files, not the prompt decorated with upload paths.
    if (request.upload)
      this.discards.discard(
        taskId,
        request.upload.folder,
        request.upload.workspaceId,
      );
    this.conversations.setEvents(
      taskId,
      events.filter((event) => event.id !== request.eventId),
    );
    this.host.changed(taskId, "withdrawn");
    return [{ prompt: request.prompt, attachments: request.attachments }];
  }

  hasPending(taskId: string) {
    return this.pending.has(taskId);
  }

  isUploading(taskId: string) {
    return this.pending.get(taskId)?.node === NODE.UPLOADING;
  }

  originReachable() {
    this.discards.reachable();
  }

  private transition(request: PendingPrompt, event: PromptSubmissionEvent) {
    const current = this.pending.get(request.taskId);
    if (current !== request) return false;
    const next = nextPromptSubmissionNode(request.node, event);
    if (!next) return false;
    request.node = next;
    if (next === NODE.IDLE) this.pending.delete(request.taskId);
    return true;
  }

  private async uploadFiles(request: PendingPrompt, upload: PromptUpload) {
    try {
      return await upload.send(
        request.taskId,
        (progress) => this.host.progress(request.eventId, progress),
        (last) => this.fileUploaded(request, upload, last),
      );
    } catch (error) {
      if (this.transition(request, EVENT.UPLOAD_FAILED)) {
        this.host.reportFailure(request.taskId, error);
        this.withdraw(request, error as Error);
      }
      return false;
    }
  }

  private fileUploaded(
    request: PendingPrompt,
    upload: PromptUpload,
    last: boolean,
  ) {
    if (
      !this.transition(
        request,
        last ? EVENT.FILES_UPLOADED : EVENT.FILE_UPLOADED,
      )
    )
      return false;
    this.host.progress(request.eventId, last ? null : upload.progress);
    this.updateMessage(request, (message) => {
      const { upload: _lines, ...payload } = message.payload ?? {};
      return {
        ...message,
        payload: last
          ? { ...payload, submissionState: PROMPT_SUBMISSION_STATE.SENDING }
          : { ...payload, upload: { lines: upload.lines } },
      };
    });
    this.host.changed(request.taskId, "updated");
    return true;
  }

  private async sendPrompt(
    request: PendingPrompt,
    text: string,
    options: PromptToSend["options"],
  ) {
    const { taskId, upload } = request;
    request.visibleUserItems = new Set(
      this.conversations
        .events(taskId)
        .filter((event) => event.type === "user_message")
        .map(eventIdentityKey),
    );

    let accepted: NonNullable<PendingPrompt["accepted"]>;
    try {
      const response = await sendTaskPrompt(
        taskId,
        text,
        options,
        upload?.imagePaths,
      );
      if (response?.taskId !== taskId) {
        throw localizedError(copy.agentAcceptedPromptForDifferentTask);
      }
      const userMessageId = `${response.userMessageId ?? ""}`;
      if (!userMessageId) {
        throw localizedError(
          copy.agentAcceptedPromptWithoutIdentifyingUserMessage,
        );
      }
      accepted = { ...response, userMessageId };
    } catch (error) {
      this.promptFailed(request, error as Error);
      return;
    }

    if (!this.transition(request, EVENT.PROMPT_ACCEPTED)) return;
    request.accepted = accepted;
    const events = handoffOptimisticSubmission(
      this.conversations.events(taskId),
      request.eventId,
      accepted,
    );
    this.conversations.setEvents(taskId, events);
    this.observe(taskId, events);
    request.resolve({ status: "accepted" });
    this.host.changed(taskId, "updated");
  }

  private promptFailed(request: PendingPrompt, error: Error) {
    const failure = classifyPromptFailure(error);
    const unknown = failure === PROMPT_SUBMISSION_STATE.OUTCOME_UNKNOWN;
    if (
      !this.transition(
        request,
        unknown ? EVENT.PROMPT_OUTCOME_UNKNOWN : EVENT.PROMPT_REJECTED,
      )
    )
      return;
    this.host.reportFailure(request.taskId, error);
    if (unknown) {
      // The agent may have the message and already be reading its files.
      this.updateMessage(request, (message) =>
        withPromptSubmissionState(message, failure),
      );
      request.resolve({ status: "outcome-unknown", error });
      this.host.changed(request.taskId, "updated");
    } else {
      this.withdraw(request, error);
    }
  }

  private withdraw(request: PendingPrompt, error: Error | null) {
    const { taskId, eventId, upload } = request;
    if (upload) {
      this.host.progress(eventId, null);
      this.discards.discard(taskId, upload.folder, upload.workspaceId);
    }
    this.conversations.setEvents(
      taskId,
      this.conversations.events(taskId).filter((event) => event.id !== eventId),
    );
    request.resolve({ status: "rejected", error });
    this.host.changed(taskId, "withdrawn");
  }

  private updateMessage(
    request: PendingPrompt,
    update: (event: TaskEvent) => TaskEvent,
  ) {
    const events = this.conversations.events(request.taskId);
    this.conversations.setEvents(
      request.taskId,
      events.map((event) =>
        event.id === request.eventId ? update(event) : event,
      ),
    );
  }
}
