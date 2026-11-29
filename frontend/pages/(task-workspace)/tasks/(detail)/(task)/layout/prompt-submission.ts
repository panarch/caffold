import {
  discardTaskUploads,
  sendTaskPrompt,
  type TaskEvent,
} from "#app/api.js";
import type {
  ComposerSubmission,
  SubmissionResult,
} from "#tasks/components/composer.js";
import {
  classifyPromptFailure,
  PROMPT_SUBMISSION_STATE,
  withPromptSubmissionState,
} from "#tasks/runtime-state.js";
import {
  appendOptimisticEvent,
  eventIdentityKey,
  handoffOptimisticSubmission,
  optimisticUserMessageEvent,
} from "#tasks/task-events.js";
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

type PromptToSend = Pick<
  ComposerSubmission,
  "threadId" | "prompt" | "attachments"
> & {
  options: ComposerSubmission["options"] & { activeTurnId: string | null };
};

interface PendingPrompt {
  threadId: string;
  eventId: string;
  node: PromptSubmissionNode;
  upload: PromptUpload | null;
  accepted: Awaited<ReturnType<typeof sendTaskPrompt>> | null;
  detailPositions: Set<string>;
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
        error: new Error("A prompt is already being submitted for this task."),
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
      node,
      upload,
      accepted: null,
      detailPositions: new Set(),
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

  // Detail may already have placed the accepted item before the prompt
  // response names it. A live item can also confirm the same identity.
  observe(threadId: string, events: TaskEvent[], source: "detail" | "stream") {
    const request = this.pending.get(threadId);
    if (!request) return;
    if (source === "detail") {
      for (const event of events) {
        if (event?.type !== "user_message" || event.payload?.optimistic)
          continue;
        const key = eventIdentityKey(event);
        if (key) request.detailPositions.add(key);
      }
    }
    this.confirm(request, events);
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
    let accepted: NonNullable<PendingPrompt["accepted"]>;
    try {
      const response = await sendTaskPrompt(
        threadId,
        text,
        options,
        upload?.imagePaths,
      );
      if (response?.threadId !== threadId) {
        throw new Error("The agent accepted the prompt for a different task.");
      }
      const userMessageId = `${response.userMessageId ?? ""}`;
      if (!userMessageId) {
        throw new Error(
          "The agent accepted the prompt without identifying its user message.",
        );
      }
      accepted = { ...response, userMessageId };
    } catch (error) {
      this.promptFailed(request, error as Error);
      return;
    }

    if (!this.transition(request, EVENT.PROMPT_ACCEPTED)) return;
    request.accepted = accepted;
    this.confirm(request, this.conversations.events(threadId));
    this.updateMessage(request, (message) =>
      withPromptSubmissionState(message, PROMPT_SUBMISSION_STATE.ACCEPTED),
    );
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

  private confirm(request: PendingPrompt, events: TaskEvent[]) {
    const { accepted, threadId, eventId } = request;
    if (!accepted) return;
    const confirmed = events.find(
      (event) =>
        event?.type === "user_message" &&
        !event.payload?.optimistic &&
        event.payload?.itemId === accepted.userMessageId,
    );
    if (!confirmed || !this.transition(request, EVENT.CANONICAL_CONFIRMED))
      return;
    const current = this.conversations.events(threadId);
    this.conversations.setEvents(
      threadId,
      request.detailPositions.has(eventIdentityKey(confirmed))
        ? current.filter((event) => event.id !== eventId)
        : handoffOptimisticSubmission(current, eventId, confirmed),
    );
    if (!accepted.steered)
      this.host.holdTurnChoices(threadId, accepted.revision);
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
