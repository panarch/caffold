import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  createTask,
  type GitHubIssue,
  type GitHubPull,
  type GitRepository,
} from "#app/api.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { localizedError, message } from "#app/localization.js";
import {
  emptyScrollSurfaceScope,
  type ScrollSurfacePull,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./task-start-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import "#app/pages/(task-workspace)/components/(conversation)/turn-options.js";
import type {
  CaffoldTurnOptions,
  TurnOptionsSelection,
} from "#app/pages/(task-workspace)/components/(conversation)/turn-options.js";
import "./task-start-dialog/components/github-issue.js";
import type { CaffoldGithubIssueTaskSource } from "./task-start-dialog/components/github-issue.js";
import "./task-start-dialog/components/github-pull.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";
import type { TaskCreatedHandoff } from "#tasks/layout.js";
import type { CaffoldGithubPullTaskSource } from "./task-start-dialog/components/github-pull.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./task-start-dialog.css.js";

// The issue or pull request a Task is started for.
export type TaskStartSource =
  | { kind: "issue"; payload: GitHubIssue }
  | { kind: "pull"; payload: GitHubPull };

// What the dialog shows for its source, as the source and Turn Options say.
interface Setup {
  title: string;
  sourceTitle: string;
  // The issue or pull request's number, which names its keyboard context.
  number: string;
  ready: boolean;
}

@customElement("caffold-github-task-start-dialog")
export class CaffoldGithubTaskStartDialog extends CaffoldElement {
  @state()
  private accessor sourceKind: TaskStartSource["kind"] | null = null;
  @state()
  private accessor pending = false;
  @state()
  private accessor error: Error | null = null;
  @state()
  private accessor setup: Setup = {
    title: "",
    sourceTitle: "",
    number: "",
    ready: false,
  };

  static override styles = [
    scopedStyle(buttonStyle, ".github-task-start-button"),
    scopedStyle(actionIcon, ".github-task-start-button-icon"),
    styles,
  ];

  private repository: GitRepository | null = null;
  private createRequestId = 0;
  private composerSettings: TurnOptionsSelection | null = null;

  private readonly hints = new ActionHints(this);
  private readonly modal = new DrawnRef<CaffoldFormDialog>(this);
  private readonly issue = new DrawnRef<CaffoldGithubIssueTaskSource>(this);
  private readonly pull = new DrawnRef<CaffoldGithubPullTaskSource>(this);
  private readonly options = new DrawnRef<CaffoldTurnOptions>(this);
  private readonly cancelButton = new DrawnRef<HTMLButtonElement>(this);

  override render() {
    const setup = this.setup;
    return html`
      <caffold-form-dialog
        ${drawn(this.modal)}
        divided
        .heading=${setup.title}
        .keyboardId=${`github-task-start:${this.sourceKind}:${encodeURIComponent(
          setup.number,
        )}`}
        .busy=${this.pending}
        @cancel=${this.holdWhilePending}
        @close=${this.handleClose}
      >
        <p slot="description" class="github-task-start-source-title">${setup.sourceTitle}</p>
        <p slot="description">
          ${message(copy.createsTaskAndPreparesCleanWorktreeWorkStopsWhen)}
        </p>
        <caffold-github-issue-task-source
          ${drawn(this.issue)}
          ?hidden=${this.sourceKind !== "issue"}
          @caffold:github-task-source-change=${this.followSource}
        ></caffold-github-issue-task-source>
        <caffold-github-pull-task-source
          ${drawn(this.pull)}
          ?hidden=${this.sourceKind !== "pull"}
          @caffold:github-task-source-change=${this.followSource}
        ></caffold-github-pull-task-source>
        <caffold-turn-options
          ${drawn(this.options)}
          @caffold:turn-options-change=${this.updateSetup}
        ></caffold-turn-options>
        <div class="github-task-start-error" aria-live="assertive">${
          this.error ? html`<p role="alert">${this.error.message}</p>` : nothing
        }</div>
        <button
          ${drawn(this.cancelButton)}
          ${this.hints.button({
            id: "cancel",
            label: message(copy.cancel),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          type="button"
          value="cancel"
          class="github-task-start-button"
          data-task-start-dialog-action="cancel"
          ?disabled=${this.pending}
        >${inlineIcon("X", "", "github-task-start-button-icon")}${message(copy.cancel)}</button>
        <button
          ${this.hints.button({
            id: "start",
            label: this.pending
              ? message(copy.starting)
              : message(copy.startTask),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          data-emphasis="primary"
          type="button"
          class="github-task-start-button"
          ?disabled=${this.pending || !setup.ready}
          @click=${this.submit}
        >${inlineIcon("Plus", "", "github-task-start-button-icon")}${this.pending ? message(copy.starting) : message(copy.startTask)}</button>
      </caffold-form-dialog>
    `;
  }

  open(
    request: TaskStartSource & {
      repository: GitRepository | null;
      composerSettings: unknown;
      opener: unknown;
    },
  ) {
    const source =
      request.kind === "pull" ? request.payload?.pull : request.payload?.issue;
    const rootPath =
      `${request.repository?.rootPath ?? request.payload?.repository?.rootPath ?? ""}`.trim();
    if (!source || !rootPath) {
      return false;
    }

    this.issueSource.deactivate();
    this.pullSource.deactivate();
    this.sourceKind = request.kind;
    this.repository = {
      ...(request.repository ?? request.payload.repository),
      rootPath,
    };
    this.composerSettings = normalizeComposerSettings(request.composerSettings);
    this.createRequestId += 1;
    this.pending = false;
    this.error = null;

    if (request.kind === "pull") {
      this.pullSource.setContext({
        payload: request.payload,
        repository: this.repository,
      });
    } else {
      this.issueSource.setContext({
        payload: request.payload,
        repository: this.repository,
      });
    }

    this.turnOptions.reset({
      cwd: rootPath,
      initialSelection: this.composerSettings ?? {},
      placement: "below",
    });

    this.updateSetup();
    this.dialog.show({
      opener: request.opener instanceof HTMLElement ? request.opener : null,
    });
    return true;
  }

  deactivate() {
    this.createRequestId += 1;
    this.pending = false;
    this.error = null;
    this.issueSource.deactivate();
    this.pullSource.deactivate();
    this.turnOptions.hidePopovers();
    this.dialog.close(undefined, { focusOpener: false });
  }

  setComposerSettings(settings: unknown) {
    this.composerSettings = normalizeComposerSettings(settings);
    if (!this.dialog.open) {
      return;
    }
    this.turnOptions.setContext({
      initialSelection: this.composerSettings ?? {},
    });
  }

  actionHintScope(pull: ActionHintPull = {}) {
    const own = this.hints.scope(pull);
    return mergeActionHintScopes(
      own,
      {
        ...this.turnOptions.actionHintScope({
          scopeId: pull.scopeId,
          clipRoots: pull.clipRoots,
        }),
        blocked: this.pending,
      },
      this.sourceComponent?.actionHintScope(pull),
    );
  }

  scrollSurfaceScope(pull: ScrollSurfacePull = {}) {
    return this.sourceKind === "pull"
      ? this.pullSource.scrollSurfaceScope({
          scopeId: `${pull.scopeId}:source`,
          clipRoots: pull.clipRoots,
        })
      : emptyScrollSurfaceScope();
  }

  keyboardNavigationContexts() {
    const editing = {
      // Escape in the branch list cancels rather than closing the list.
      escapeTarget: (editable: Element) =>
        this.issueSource.isBaseRefSelect(editable)
          ? (this.cancelButton.value ?? null)
          : null,
    };
    const contexts = this.dialog.keyboardNavigationContexts({
      actionHints: (pull) => this.actionHintScope(pull),
      scroll: (pull) => this.scrollSurfaceScope(pull),
      editing,
    });
    return mergeKeyboardNavigationContexts(
      contexts,
      ...contexts.map(({ id }) =>
        this.turnOptions.keyboardNavigationContexts({ scopeId: id }),
      ),
    );
  }

  private async startTask() {
    const sourceComponent = this.sourceComponent;
    if (
      this.pending ||
      !sourceComponent?.readyForSubmission() ||
      !this.repository?.rootPath ||
      !this.turnOptions.readyForSubmission()
    ) {
      return;
    }

    const requestId = ++this.createRequestId;
    this.pending = true;
    this.error = null;
    this.updateSetup();
    try {
      const options = this.turnOptions.submissionOptions();
      const prompt = await sourceComponent.prepareSetup(
        options.provider ?? "codex",
      );
      if (requestId !== this.createRequestId) {
        return;
      }
      if (!prompt) {
        this.pending = false;
        this.updateSetup();
        return;
      }

      const created = await createTask({
        cwd: this.repository.rootPath,
        titleSource: prompt,
        ...options,
      });
      if (requestId !== this.createRequestId) {
        return;
      }

      const handoff = {
        created,
        submission: {
          submissionId: `github:${Date.now()}:${requestId}`,
          prompt,
          attachments: [],
          options: { ...options, setupOnly: true },
        },
        adopted: false,
      };
      this.dispatchEvent(
        new CustomEvent<TaskCreatedHandoff>("caffold:task-created", {
          bubbles: true,
          composed: true,
          detail: handoff,
        }),
      );
      if (!handoff.adopted) {
        throw localizedError(copy.createdTaskCouldNotTakeOwnershipPrompt);
      }

      this.pending = false;
      this.turnOptions.resetSpeed();
      this.dialog.close("started");
    } catch (error) {
      if (requestId !== this.createRequestId) {
        return;
      }
      this.pending = false;
      this.error = error instanceof Error ? error : new Error(`${error}`);
      this.updateSetup();
    }
  }

  // The title and whether a Task can start follow the source and Turn
  // Options, which lock while a start is under way.
  private updateSetup() {
    const sourceComponent = this.sourceComponent;
    const source = sourceComponent?.source();
    if (!sourceComponent || !source || !this.repository?.rootPath) {
      return;
    }
    this.setup = {
      title:
        this.sourceKind === "pull"
          ? message(copy.startTaskForPRNumber, { number: source.number })
          : message(copy.startTaskForNumber, { number: source.number }),
      sourceTitle: `${source.title ?? ""}`,
      number: `${source.number ?? ""}`,
      ready:
        sourceComponent.readyForSubmission() &&
        this.turnOptions.readyForSubmission(),
    };

    sourceComponent.setLocked(this.pending);
    this.turnOptions.setContext({
      cwd: this.repository.rootPath,
      locked: this.pending,
      placement: "below",
    });
  }

  private followSource(event: Event) {
    if (event.currentTarget !== this.sourceComponent) {
      return;
    }
    event.stopPropagation();
    this.updateSetup();
  }

  private submit() {
    void this.startTask();
  }

  private holdWhilePending(event: Event) {
    if (this.pending) {
      event.preventDefault();
    }
  }

  private handleClose() {
    if (this.pending) {
      return;
    }
    this.turnOptions.hidePopovers();
  }

  private get sourceComponent() {
    if (this.sourceKind === "issue") {
      return this.issueSource;
    }
    return this.sourceKind === "pull" ? this.pullSource : null;
  }

  // The children are drawn the first time one is needed, which can be before
  // the dialog is in the document.
  private get dialog() {
    this.performUpdate();
    return this.modal.value as CaffoldFormDialog;
  }

  private get issueSource() {
    this.performUpdate();
    return this.issue.value as CaffoldGithubIssueTaskSource;
  }

  private get pullSource() {
    this.performUpdate();
    return this.pull.value as CaffoldGithubPullTaskSource;
  }

  private get turnOptions() {
    this.performUpdate();
    return this.options.value as CaffoldTurnOptions;
  }
}

function normalizeComposerSettings(
  settings: unknown,
): TurnOptionsSelection | null {
  if (!settings || typeof settings !== "object") {
    return null;
  }
  const { provider, model, effort, speed, permissionMode } = settings as Record<
    string,
    unknown
  >;
  return {
    modelProvider: `${provider ?? ""}`,
    model: `${model ?? ""}`,
    effort: `${effort ?? ""}`,
    speed: `${speed ?? ""}`,
    permissionMode: `${permissionMode ?? ""}`,
  };
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-github-task-start-dialog": CaffoldGithubTaskStartDialog;
  }
}
