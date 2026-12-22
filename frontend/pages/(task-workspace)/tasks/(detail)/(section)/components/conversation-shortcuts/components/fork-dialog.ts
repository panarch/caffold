import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import {
  AGENT_PROVIDERS,
  type AgentProvider,
  agentDisplayName,
  type CreatedTask,
  createTaskFork,
  isAgentProvider,
  previewTaskForkSource,
  type TaskForkSourcePreview,
  type TaskResponseError,
} from "#app/api.js";
import {
  directionalValue,
  localizedError,
  message as translate,
} from "#app/localization.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./fork-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import "#components/loading-text.js";
import "#components/select.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { formatTaskStatus } from "#app/pages/(task-workspace)/runtime-state.js";
import { formatDate } from "#app/pages/(task-workspace)/task-format.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";
import type { TaskCreatedHandoff } from "#tasks/layout.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./fork-dialog.css.js";

type ForkNode = "closed" | "editing" | "previewing" | "ready" | "forking";
type ForkEvent =
  | "open"
  | "edit"
  | "preview"
  | "previewed"
  | "fork"
  | "failed"
  | "closed"
  | "deactivate";

// See PLAN's control graph. There is no edit, dismiss or duplicate submit
// edge while creation is in flight; deactivation invalidates its completion.
const FORK_EDGES: Record<ForkNode, Partial<Record<ForkEvent, ForkNode>>> = {
  closed: { open: "editing", closed: "closed", deactivate: "closed" },
  editing: {
    open: "editing",
    edit: "editing",
    preview: "previewing",
    closed: "closed",
    deactivate: "closed",
  },
  previewing: {
    open: "editing",
    edit: "editing",
    previewed: "ready",
    failed: "editing",
    closed: "closed",
    deactivate: "closed",
  },
  ready: {
    open: "editing",
    edit: "editing",
    preview: "previewing",
    fork: "forking",
    closed: "closed",
    deactivate: "closed",
  },
  forking: { failed: "ready", closed: "closed", deactivate: "closed" },
};

const CODEX_THREAD_URI_PREFIX = "codex://threads/";
const DESCRIPTION = copy.previewSourceThenCreateTaskWithConversationHistory;
const NO_HISTORY = copy.noRecentConversationMessagesWereAvailable;
const HISTORY_ROLES = new Set(["user", "assistant", "failure"]);
const HISTORY_HEADINGS: Record<string, string> = {
  get user() {
    return translate(copy.you);
  },
  get assistant() {
    return translate(copy.agent);
  },
  get failure() {
    return translate(copy.failed);
  },
};

// A fork the server refused because the source moved on: its preview no
// longer says what would be forked.
const STALE_SOURCE_CODES = [
  "task_fork_source_not_idle",
  "task_fork_source_changed",
  "task_fork_source_unresolved",
];

/**
 * Starts a Task in a Section from a native conversation. Provider selection
 * identifies the source; it never converts history to another provider.
 */
@customElement("caffold-conversation-fork-dialog")
export class CaffoldConversationForkDialog extends CaffoldElement {
  @state()
  private accessor context: { sectionId: string; sectionPath: string } = {
    sectionId: "",
    sectionPath: "",
  };
  @state()
  private accessor threadIdText = "";
  @state()
  private accessor preview: TaskForkSourcePreview | null = null;
  @state()
  private accessor node: ForkNode = "closed";
  @state()
  private accessor provider: AgentProvider = "codex";
  @state()
  private accessor created: CreatedTask | null = null;
  @state()
  private accessor createdTaskId = "";
  @state()
  private accessor error: TaskResponseError | null = null;

  static override styles = [
    scopedStyle(buttonStyle, ".conversation-fork-button"),
    scopedStyle(actionIcon, ".conversation-fork-button-icon"),
    styles,
  ];

  private get previewPending() {
    return this.node === "previewing";
  }

  private get forkPending() {
    return this.node === "forking";
  }

  private get sourceId() {
    return this.provider === "codex"
      ? normalizeCodexThreadId(this.threadIdText)
      : this.threadIdText.trim();
  }

  private get idLabel() {
    return this.provider === "codex"
      ? translate(copy.threadID)
      : translate(copy.sessionID);
  }

  private get forkLabel() {
    return this.forkPending
      ? translate(copy.forking)
      : this.created
        ? translate(copy.openForkedTask)
        : translate(copy.forkTask);
  }

  // The sole writer of control state; request identities and provider status
  // remain separate data. Callers carry the effects of accepted edges.
  private move(event: ForkEvent) {
    const next = FORK_EDGES[this.node][event];
    if (!next) return false;
    this.node = next;
    return true;
  }

  private previewRequestId = 0;
  private forkRequestId = 0;
  private previewController: AbortController | null = null;

  private readonly hints = new ActionHints(this);
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);
  private readonly threadIdInput = new DrawnRef<HTMLInputElement>(this);
  private readonly cancelButton = new DrawnRef<HTMLButtonElement>(this);

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
  }

  keyboardNavigationContexts() {
    const editing = {
      // Escape in the Thread ID cancels rather than closing the dialog.
      escapeTarget: (editable: Element) =>
        editable === this.threadIdInput.value
          ? (this.cancelButton.value ?? null)
          : null,
    };
    return (
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.hints.scope(pull),
        editing,
      }) ?? []
    );
  }

  open({
    sectionId,
    sectionPath = "",
    opener,
  }: {
    sectionId?: string | null;
    sectionPath?: string | null;
    opener?: Element | null;
  } = {}) {
    const normalizedSectionId = `${sectionId ?? ""}`.trim();
    if (!normalizedSectionId || this.forkPending) {
      return false;
    }
    this.abortPreview();
    this.context = {
      sectionId: normalizedSectionId,
      sectionPath: `${sectionPath ?? ""}`,
    };
    this.preview = null;
    this.move("open");
    this.created = null;
    this.createdTaskId = "";
    this.error = null;
    this.threadIdText = "";

    const dialog = this.dialog.value;
    if (!dialog) {
      return false;
    }
    dialog.show({ opener });
    return true;
  }

  deactivate() {
    this.abortPreview();
    this.forkRequestId += 1;
    this.move("deactivate");
    this.created = null;
    this.createdTaskId = "";
    this.error = null;
    this.dialog.value?.close(undefined, { focusOpener: false });
  }

  override render() {
    const busy = this.previewPending || this.forkPending;
    // While no preview is shown its section is hidden and reads as empty.
    const preview = this.preview;
    const status = preview ? threadStatusLabel(preview) : "";
    const activity = preview?.lastActivityMs
      ? formatDate(preview.lastActivityMs)
      : translate(copy.unknown);
    const history = preview?.recentHistory ?? [];
    const unavailable = preview ? forkUnavailableReason(preview) : "";

    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        divided
        .heading=${translate(copy.forkConversation)}
        .keyboardId=${`conversation-fork:${encodeURIComponent(this.context.sectionId)}`}
        .busy=${busy}
        @cancel=${this.handleCancel}
        @close=${this.handleClose}
      >
        <p slot="description">${translate(DESCRIPTION)}</p>
        <dl class="conversation-fork-target">
          <div>
            <dt>${translate(copy.targetSection)}</dt>
            <dd>${this.context.sectionPath.trim() || translate(copy.projectRoot)}</dd>
          </div>
        </dl>
        <div class="conversation-fork-source-control">
          <label for="conversation-fork-provider">${translate(copy.agent)}</label>
          <caffold-select>
            <select
              ${this.hints.select({ id: "provider", label: translate(copy.chooseSourceAgent), action: ACTION_HINT_ACTION.CONTROL_SELECT_OPEN })}
              id="conversation-fork-provider"
              .value=${live(this.provider)}
              ?disabled=${this.forkPending || Boolean(this.created || this.createdTaskId)}
              @change=${this.providerChanged}
            >${AGENT_PROVIDERS.map((id) => html`<option value=${id}>${agentDisplayName(id)}</option>`)}</select>
          </caffold-select>
        </div>
        <form class="conversation-fork-source-control" @submit=${this.handleSubmit}>
          <label for="conversation-fork-thread-id">${this.idLabel}</label>
          <div>
            <input
              ${drawn(this.threadIdInput)}
              ${this.hints.textbox({
                id: "thread-id",
                label: translate(copy.focusIdLabel, {
                  idLabel: this.idLabel,
                }),
                action: ACTION_HINT_ACTION.DIALOG_TEXTBOX_FOCUS,
              })}
              id="conversation-fork-thread-id"
              name="threadId"
              type="text"
              dir="ltr"
              autocomplete="off"
              spellcheck="false"
              autofocus
              .value=${live(this.threadIdText)}
              ?disabled=${this.forkPending || Boolean(this.created || this.createdTaskId)}
              placeholder=${
                this.provider === "codex"
                  ? translate(copy.threadIDOrCodexThreads, {
                      threadLink: directionalValue("codex://threads/…", "ltr"),
                    })
                  : translate(copy.sessionUUID)
              }
              @input=${this.threadIdChanged}
            >
            <button
              ${this.hints.button({
                id: "preview",
                label: this.previewPending
                  ? translate(copy.loading)
                  : translate(copy.previewConversation),
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              type="submit"
              class="conversation-fork-button"
              data-fork-dialog-action="preview"
              ?disabled=${busy || Boolean(this.created || this.createdTaskId) || !this.sourceId}
            >${inlineIcon("Eye", "", "conversation-fork-button-icon")}${this.previewPending ? translate(copy.loading) : translate(copy.previewConversation)}</button>
          </div>
        </form>
        <caffold-loading-text
          class="conversation-fork-loading"
          ?hidden=${!this.previewPending}
        >${translate(copy.loadingConversation)}</caffold-loading-text>
        <section
          class="conversation-fork-preview"
          aria-label=${translate(copy.conversationPreview)}
          ?hidden=${!preview}
        >
          <dl class="conversation-fork-metadata">
            <div>
              <dt>${translate(copy.provider)}</dt>
              <dd data-fork-preview="provider">${agentDisplayName(this.provider)}</dd>
            </div>
            <div>
              <dt>${translate(copy.name)}</dt>
              <dd data-fork-preview="name">${
                preview?.displayName || translate(copy.unknown)
              }</dd>
            </div>
            <div>
              <dt>${translate(copy.status)}</dt>
              <dd data-fork-preview="status">${status}</dd>
            </div>
            <div>
              <dt>${translate(copy.lastActivity)}</dt>
              <dd data-fork-preview="activity">${activity}</dd>
            </div>
            <div>
              <dt>${translate(copy.sourceProject)}</dt>
              <dd data-fork-preview="cwd">${preview?.cwd || translate(copy.unknown)}</dd>
            </div>
          </dl>
          <div
            class="conversation-fork-summary"
            ?hidden=${!preview?.summary}
          >
            <h3>${translate(copy.summary)}</h3>
            <p>${preview?.summary || ""}</p>
          </div>
          <div class="conversation-fork-history">
            <h3>${translate(copy.recentHistory)}</h3>
            <div class="conversation-fork-history-list">${
              history.length
                ? history.map(
                    (message) => html`<article data-role=${message.role}
                      ><h4>${
                        message.role === "assistant"
                          ? agentDisplayName(this.provider)
                          : (HISTORY_HEADINGS[message.role] ??
                            translate(copy.conversation))
                      }</h4
                      ><p>${message.text}</p></article
                    >`,
                  )
                : html`<p class="conversation-fork-history-empty"
                    >${translate(NO_HISTORY)}</p
                  >`
            }</div>
          </div>
          <p
            class="conversation-fork-unavailable-reason"
            ?hidden=${!unavailable}
          >${unavailable}</p>
        </section>
        <div class="conversation-fork-error" aria-live="assertive">${
          this.error
            ? html`<p role="alert">${this.error.message}</p>
                ${
                  this.error.createdTaskId
                    ? html`<a
                  ${this.hints.link({ id: "open-created", label: translate(copy.openForkedTask), action: ACTION_HINT_ACTION.LINK_OPEN })}
                  href=${`/tasks/${encodeURIComponent(this.error.createdTaskId)}`}
                >${translate(copy.openForkedTask)}</a>`
                    : nothing
                }`
            : nothing
        }</div>
        <button
          ${drawn(this.cancelButton)}
          ${this.hints.button({
            id: "cancel",
            label: translate(copy.cancel),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          type="button"
          class="conversation-fork-button"
          data-fork-dialog-action="cancel"
          value="cancel"
          ?disabled=${this.forkPending}
        >${inlineIcon("X", "", "conversation-fork-button-icon")}${translate(copy.cancel)}</button>
        <button
          ${this.hints.button({
            id: "fork",
            label: this.forkLabel,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          data-emphasis="primary"
          type="button"
          class="conversation-fork-button"
          data-fork-dialog-action="fork"
          ?disabled=${this.forkPending || !this.canFork()}
          @click=${this.forkTask}
        >${inlineIcon("Split", "", "conversation-fork-button-icon")}${this.forkLabel}</button>
      </caffold-form-dialog>
    `;
  }

  private async previewThread() {
    const sourceId = this.sourceId;
    const provider = this.provider;
    if (
      this.created ||
      this.createdTaskId ||
      this.previewPending ||
      this.forkPending
    ) {
      return;
    }
    if (!sourceId) {
      this.preview = null;
      this.error = localizedError(copy.enterProviderIdLabel, {
        provider: agentDisplayName(this.provider),
        idLabel: this.idLabel,
      });
      this.threadIdInput.value?.focus();
      return;
    }

    this.abortPreview();
    const requestId = ++this.previewRequestId;
    const controller = new AbortController();
    this.previewController = controller;
    this.preview = null;
    if (!this.move("preview")) return;
    this.error = null;
    try {
      const preview = await previewTaskForkSource(
        { provider, sourceId },
        controller.signal,
      );
      if (requestId !== this.previewRequestId) {
        return;
      }
      this.preview = normalizePreview(preview, provider, sourceId);
      this.move("previewed");
      this.previewController = null;
    } catch (error) {
      if (requestId !== this.previewRequestId) {
        return;
      }
      this.move("failed");
      this.previewController = null;
      if ((error as Error | null)?.name !== "AbortError") {
        this.error = error instanceof Error ? error : new Error(`${error}`);
      }
    }
  }

  private async forkTask() {
    const preview = this.preview;
    if (this.forkPending || !preview || !this.canFork()) {
      return;
    }

    const sourceId = preview.sourceId;
    const sectionId = this.context.sectionId;
    const requestId = ++this.forkRequestId;
    this.abortPreview();
    if (!this.move("fork")) return;
    this.error = null;
    try {
      const created =
        this.created ??
        (await createTaskFork({
          provider: this.provider,
          sourceId,
          sectionId,
        }));
      if (requestId !== this.forkRequestId) {
        return;
      }
      const childTaskId = created?.detail?.taskId;
      if (
        !childTaskId ||
        childTaskId === sourceId ||
        created.activeTopPlacement?.section?.id !== sectionId
      ) {
        throw localizedError(
          copy.forkedTaskDidNotMatchRequestedConversationAndSection,
        );
      }

      this.created = created;
      const handoff = { created, submission: null, adopted: false };
      this.dispatchEvent(
        new CustomEvent<TaskCreatedHandoff>("caffold:task-created", {
          bubbles: true,
          composed: true,
          detail: handoff,
        }),
      );
      if (!handoff.adopted) {
        throw localizedError(copy.forkedTaskWasCreatedButCouldNotBeOpened);
      }
      if (requestId !== this.forkRequestId) {
        return;
      }
      this.move("closed");
      this.dialog.value?.close("forked");
    } catch (error) {
      if (requestId !== this.forkRequestId) {
        return;
      }
      this.move("failed");
      const failure: TaskResponseError =
        error instanceof Error ? error : new Error(`${error}`);
      this.error = failure;
      this.createdTaskId = failure.createdTaskId ?? this.createdTaskId;
      if (
        !this.created &&
        (!failure.status || STALE_SOURCE_CODES.includes(`${failure.code}`))
      ) {
        this.move("edit");
        this.preview = null;
        if (!failure.status)
          this.error = localizedError(
            copy.forkResultCouldNotBeConfirmedCheckTaskList,
          );
      }
    }
  }

  private providerChanged(event: Event) {
    if (this.created || this.createdTaskId || !this.move("edit")) return;
    const provider = (event.currentTarget as HTMLSelectElement).value;
    if (!isAgentProvider(provider)) return;
    this.provider = provider;
    this.abortPreview();
    this.preview = null;
    this.error = null;
  }

  private threadIdChanged(event: Event) {
    if (this.created || this.createdTaskId || !this.move("edit")) return;
    this.threadIdText = (event.currentTarget as HTMLInputElement).value;
    this.abortPreview();
    this.preview = null;
    this.error = null;
  }

  private handleSubmit(event: Event) {
    event.preventDefault();
    void this.previewThread();
  }

  // A fork under way cannot be dismissed.
  private handleCancel(event: Event) {
    if (this.forkPending) {
      event.preventDefault();
    }
  }

  private abortPreview() {
    this.previewRequestId += 1;
    this.previewController?.abort();
    this.previewController = null;
  }

  private canFork() {
    return Boolean(
      this.node === "ready" &&
        !this.createdTaskId &&
        this.preview &&
        this.preview.provider === this.provider &&
        this.preview.sourceId === this.sourceId &&
        this.preview.canFork,
    );
  }

  private handleClose() {
    if (this.forkPending) {
      return;
    }
    this.move("closed");
    this.abortPreview();
  }
}

function normalizeCodexThreadId(value: string | null | undefined) {
  const input = `${value ?? ""}`.trim();
  return input.startsWith(CODEX_THREAD_URI_PREFIX)
    ? input.slice(CODEX_THREAD_URI_PREFIX.length).trim()
    : input;
}

// The preview as this dialog shows it, from an answer that must be for the
// thread it asked about.
function normalizePreview(
  preview: TaskForkSourcePreview | null | undefined,
  requestedProvider: AgentProvider,
  requestedSourceId: string,
): TaskForkSourcePreview {
  if (
    preview?.provider !== requestedProvider ||
    `${preview?.sourceId ?? ""}` !== requestedSourceId ||
    !preview?.status?.type ||
    typeof preview.canFork !== "boolean"
  ) {
    throw localizedError(copy.agentReturnedInvalidConversationPreview);
  }

  return {
    provider: requestedProvider,
    sourceId: requestedSourceId,
    displayName: `${preview.displayName ?? ""}`,
    summary: preview.summary == null ? null : `${preview.summary}`,
    status: { ...preview.status },
    backgroundWork: preview.backgroundWork === true,
    canFork: preview.canFork,
    cwd: preview.cwd == null ? null : `${preview.cwd}`,
    lastActivityMs:
      preview.lastActivityMs != null &&
      Number.isFinite(Number(preview.lastActivityMs))
        ? Number(preview.lastActivityMs)
        : null,
    recentHistory: Array.isArray(preview.recentHistory)
      ? preview.recentHistory
          .filter(
            (message) =>
              HISTORY_ROLES.has(message?.role) &&
              typeof message?.text === "string",
          )
          .map((message) => ({ role: message.role, text: message.text }))
      : [],
  };
}

function threadStatusLabel({ status, backgroundWork }: TaskForkSourcePreview) {
  if (status.type === "idle" && backgroundWork) {
    return formatTaskStatus({ threadStatus: status, backgroundWork });
  }
  if (status?.type === "idle") {
    return translate(copy.idle);
  }
  if (status?.type === "notLoaded") {
    return translate(copy.liveStatusUnavailable);
  }
  if (status?.type === "active") {
    const flags = Array.isArray(status.activeFlags) ? status.activeFlags : [];
    if (flags.includes("waitingOnApproval")) {
      return translate(copy.waitingForApproval);
    }
    if (flags.includes("waitingOnUserInput")) {
      return translate(copy.waitingForInput);
    }
    return translate(copy.active);
  }
  if (status?.type === "systemError") {
    return translate(copy.systemError);
  }
  return translate(copy.unknown);
}

function forkUnavailableReason({
  status,
  backgroundWork,
  canFork,
}: TaskForkSourcePreview) {
  if (canFork) {
    return "";
  }
  if (status.type === "active" || backgroundWork) {
    return translate(copy.forkingUnavailableWhileConversationActive);
  }
  if (status?.type === "systemError") {
    return translate(copy.agentReportedSystemErrorForConversation);
  }
  return translate(copy.agentReportedConversationStatusThatCaffoldCannotFork);
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-conversation-fork-dialog": CaffoldConversationForkDialog;
  }
}
