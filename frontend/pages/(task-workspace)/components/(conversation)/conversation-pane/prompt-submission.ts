import {
  discardTaskUploads,
  sendTaskPrompt,
  type TaskEvent,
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
  "threadId" | "prompt" | "attachments"
> & {
  options: ComposerSubmission["options"] & { activeTurnId: string | null };
};

interface PendingPrompt
  extends Pick<ComposerSubmission, "prompt" | "attachments"> {
  threadId: string;
  eventId: string;
  node: PromptSubmissionNode;
  upload: PromptUpload | null;
  accepted: Awaited<ReturnType<typeof sendTaskPrompt>> | null;
  visibleUserItems: Set<string> | null;
  resolve: (result: SubmissionResult) => void;
}

interface SubmissionHost {
  progress(eventId: string, progress: PromptUpload["progress"] | null): void;
  changed(
    threadId: string,
    change: "submitted" | "updated" | "withdrawn",
  ): void;
  holdTurnChoices(threadId: string, revision: number | null): void;
  reportFailure(threadId: string, error: unknown): void;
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
    { threadId, prompt, attachments, options }: PromptToSend,
    resolve: PendingPrompt["resolve"],
  ) {
    const node = nextPromptSubmissionNode(
      this.pending.get(threadId)?.node ?? NODE.IDLE,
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
      ? new PromptUpload(prompt, attachments)
      : null;
    const text = upload?.text ?? prompt;
    const event = optimisticUserMessageEvent(
      threadId,
      text,
      attachments.filter((file) => file.imageInput),
      ++this.sequence,
      upload?.paths,
    );
    const request: PendingPrompt = {
      threadId,
      eventId: event.id,
      prompt,
      attachments,
      node,
      upload,
      accepted: null,
      visibleUserItems: null,
      resolve,
    };
    this.pending.set(threadId, request);
    this.conversations.setEvents(
      threadId,
      appendOptimisticEvent(this.conversations.events(threadId), event),
    );
    this.host.changed(threadId, "submitted");

    if (upload && !(await this.uploadFiles(request, upload))) return;
    await this.sendPrompt(request, text, options);
  }

  stopUpload(threadId: string) {
    const request = this.pending.get(threadId);
    if (!request?.upload || !this.transition(request, EVENT.STOP)) return;
    request.upload.stop();
    this.withdraw(request, null);
  }

  visibleEvents(threadId: string) {
    const events = this.conversations.events(threadId);
    const request = this.pending.get(threadId);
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

  observe(threadId: string, events: TaskEvent[]) {
    const request = this.pending.get(threadId);
    const accepted = request?.accepted;
    if (!request || !accepted) return;
    if (!confirmedPromptEvent(events, accepted)) return;
    if (
      this.transition(request, EVENT.CANONICAL_CONFIRMED) &&
      !accepted.steered
    ) {
      this.host.holdTurnChoices(threadId, accepted.revision);
    }
  }

  queuedTurn(threadId: string) {
    const accepted = this.pending.get(threadId)?.accepted;
    return accepted?.queued ? accepted.turnId : null;
  }

  reclaim(threadId: string, turnId: string) {
    const request = this.pending.get(threadId);
    if (
      !request ||
      this.queuedTurn(threadId) !== turnId ||
      !this.transition(request, EVENT.QUEUE_RECLAIMED)
    )
      return [];
    const events = this.conversations.events(threadId);
    // The admitted unqueue guarantees the turn will never read its files.
    // Restore browser files, not the prompt decorated with upload paths.
    if (request.upload) this.discards.discard(threadId, request.upload.folder);
    this.conversations.setEvents(
      threadId,
      events.filter((event) => event.id !== request.eventId),
    );
    this.host.changed(threadId, "withdrawn");
    return [{ prompt: request.prompt, attachments: request.attachments }];
  }

  hasPending(threadId: string) {
    return this.pending.has(threadId);
  }

  isUploading(threadId: string) {
    return this.pending.get(threadId)?.node === NODE.UPLOADING;
  }

  originReachable() {
    this.discards.reachable();
  }

  private transition(request: PendingPrompt, event: PromptSubmissionEvent) {
    const current = this.pending.get(request.threadId);
    if (current !== request) return false;
    const next = nextPromptSubmissionNode(request.node, event);
    if (!next) return false;
    request.node = next;
    if (next === NODE.IDLE) this.pending.delete(request.threadId);
    return true;
  }

  private async uploadFiles(request: PendingPrompt, upload: PromptUpload) {
    try {
      return await upload.send(
        request.threadId,
        (progress) => this.host.progress(request.eventId, progress),
        (last) => this.fileUploaded(request, upload, last),
      );
    } catch (error) {
      if (this.transition(request, EVENT.UPLOAD_FAILED)) {
        this.host.reportFailure(request.threadId, error);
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
    this.host.changed(request.threadId, "updated");
    return true;
  }

  private async sendPrompt(
    request: PendingPrompt,
    text: string,
    options: PromptToSend["options"],
  ) {
    const { threadId, upload } = request;
    request.visibleUserItems = new Set(
      this.conversations
        .events(threadId)
        .filter((event) => event.type === "user_message")
        .map(eventIdentityKey),
    );
    let accepted: NonNullable<PendingPrompt["accepted"]>;
    try {
      const response = await sendTaskPrompt(
        threadId,
        text,
        options,
        upload?.imagePaths,
      );
      if (response?.threadId !== threadId) {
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
      this.conversations.events(threadId),
      request.eventId,
      accepted,
    );
    this.conversations.setEvents(threadId, events);
    this.observe(threadId, events);
    request.resolve({ status: "accepted" });
    this.host.changed(threadId, "updated");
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
    this.host.reportFailure(request.threadId, error);
    if (unknown) {
      // The agent may have the message and already be reading its files.
      this.updateMessage(request, (message) =>
        withPromptSubmissionState(message, failure),
      );
      request.resolve({ status: "outcome-unknown", error });
      this.host.changed(request.threadId, "updated");
    } else {
      this.withdraw(request, error);
    }
  }

  private withdraw(request: PendingPrompt, error: Error | null) {
    const { threadId, eventId, upload } = request;
    if (upload) {
      this.host.progress(eventId, null);
      this.discards.discard(threadId, upload.folder);
    }
    this.conversations.setEvents(
      threadId,
      this.conversations
        .events(threadId)
        .filter((event) => event.id !== eventId),
    );
    request.resolve({ status: "rejected", error });
    this.host.changed(threadId, "withdrawn");
  }

  private updateMessage(
    request: PendingPrompt,
    update: (event: TaskEvent) => TaskEvent,
  ) {
    const events = this.conversations.events(request.threadId);
    this.conversations.setEvents(
      request.threadId,
      events.map((event) =>
        event.id === request.eventId ? update(event) : event,
      ),
    );
  }
}
