import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./header.locale.js";
import "#components/segmented-control.js";
import type { CaffoldSegmentedControl } from "#components/segmented-control.js";
import "../(section)/components/summary.js";
import type { CaffoldSectionDetailSummary } from "../(section)/components/summary.js";
import type { DetailSection } from "../(section)/layout.js";
import "../(task)/components/summary.js";
import type {
  CaffoldTaskDetailSummary,
  TaskInfoSnapshot,
} from "../(task)/components/summary.js";
import "./git-menu.js";
import type { CaffoldTaskDetailGit } from "./git-menu.js";
import "./terminal-button.js";
import type { CaffoldTaskDetailTerminal } from "./terminal-button.js";

import styles from "./header.css.js";

export type DetailHeaderSnapshot = (
  | {
      kind: "task";
      summary: Partial<TaskInfoSnapshot>;
      listedRepository: boolean;
    }
  | { kind: "section"; section: DetailSection }
) & {
  surface: string;
  reviewScope?: string;
  baseRef?: string;
  repositoryAvailable: boolean;
  reviewAvailable: boolean;
  terminalAvailable: boolean;
};

/** The current subject's heading, view choices and tool buttons. */
@customElement("caffold-detail-header")
export class CaffoldDetailHeader extends CaffoldElement {
  static override styles = styles;

  @property({ attribute: false })
  accessor snapshot: DetailHeaderSnapshot | null = null;

  private readonly taskSummary = new DrawnRef<CaffoldTaskDetailSummary>(this);
  private readonly sectionSummary = new DrawnRef<CaffoldSectionDetailSummary>(
    this,
  );
  private readonly viewSwitch = new DrawnRef<CaffoldSegmentedControl>(this);
  private readonly gitMenu = new DrawnRef<CaffoldTaskDetailGit>(this);
  private readonly terminal = new DrawnRef<CaffoldTaskDetailTerminal>(this);

  closeRepositoryMenu() {
    this.gitMenu.value?.deactivate();
  }

  deactivate() {
    this.taskSummary.value?.deactivate();
    this.closeRepositoryMenu();
  }

  actionHintScope({ scopeId = "detail", clipRoots = [] }: ActionHintPull = {}) {
    const pull = { scopeId, clipRoots: [...clipRoots, this] };
    return mergeActionHintScopes(
      this.viewSwitch.value?.actionHintScope({
        ...pull,
        scopeId: `${scopeId}:view`,
        actionId: ACTION_HINT_ACTION.DETAIL_VIEW,
      }),
      this.gitMenu.value?.actionHintScope(pull),
      this.terminal.value?.actionHintScope(pull),
      this.snapshot?.kind === "task"
        ? this.taskSummary.value?.actionHintScope(pull)
        : null,
    );
  }

  keyboardNavigationContexts(options: { scopeId: string }) {
    return mergeKeyboardNavigationContexts(
      this.gitMenu.value?.keyboardNavigationContexts(options),
      this.snapshot?.kind === "task"
        ? this.taskSummary.value?.keyboardNavigationContexts(options)
        : null,
    );
  }

  override render() {
    const snapshot = this.snapshot;
    const task = snapshot?.kind === "task" ? snapshot : null;
    const section = snapshot?.kind === "section" ? snapshot.section : null;
    const showViews = task
      ? task.summary.canonicalTaskAvailable
      : section?.repository || snapshot?.reviewAvailable;
    // The listed Section reserves the Git button's place while a Task loads.
    const showGit =
      snapshot?.repositoryAvailable ||
      section?.repository ||
      (task?.listedRepository && !task.summary.canonicalTaskAvailable);

    return html`
      <header
        class="detail-layout-summary task-detail-summary"
        data-subject=${snapshot?.kind ?? ""}
      >
        <caffold-task-detail-summary
          ${drawn(this.taskSummary)}
          ?hidden=${!task}
        ></caffold-task-detail-summary>
        <caffold-section-detail-summary
          ${drawn(this.sectionSummary)}
          ?hidden=${!section}
        ></caffold-section-detail-summary>
        <div class="detail-layout-actions">
          <caffold-segmented-control
            ${drawn(this.viewSwitch)}
            data-detail-view-switch
            ?hidden=${!showViews}
          ></caffold-segmented-control>
          <caffold-task-detail-git
            ${drawn(this.gitMenu)}
            ?hidden=${!showGit}
          ></caffold-task-detail-git>
        </div>
        <caffold-task-detail-terminal
          ${drawn(this.terminal)}
        ></caffold-task-detail-terminal>
      </header>
    `;
  }

  protected override updated() {
    const snapshot = this.snapshot;
    if (!snapshot) {
      this.deactivate();
      this.taskSummary.value?.setSnapshot();
      return;
    }
    if (snapshot.kind === "task") {
      this.taskSummary.value?.setSnapshot(snapshot.summary);
    } else {
      this.sectionSummary.value?.setSnapshot({ section: snapshot.section });
    }
    this.viewSwitch.value?.setSnapshot(viewChoices(snapshot));
    this.gitMenu.value?.setSnapshot({
      available: snapshot.repositoryAvailable,
    });
    this.terminal.value?.setSnapshot({
      available: snapshot.terminalAvailable,
      pressed: snapshot.surface === "terminal",
    });
  }
}

function viewChoices(snapshot: DetailHeaderSnapshot) {
  const task = snapshot.kind === "task";
  const choices = [
    task
      ? {
          value: "conversation",
          label: message(copy.conversation),
          icon: "MessageSquare",
        }
      : { value: "new", label: message(copy.newTask), icon: "Plus" },
  ];
  let selected = snapshot.surface;
  if (snapshot.repositoryAvailable) {
    const branch = {
      value: "branch",
      label: message(copy.branch),
      icon: "GitCompare",
      title: message(copy.compareWithBase, {
        base: snapshot.baseRef || message(copy.theDefaultBranch),
      }),
    };
    choices.push(
      { value: "working", label: message(copy.workingTree), icon: "FileDiff" },
      branch,
    );
    if (selected === "review") {
      selected = snapshot.reviewScope === "branch" ? "branch" : "working";
    }
  } else if (snapshot.reviewAvailable) {
    choices.push({
      value: "review",
      label: message(copy.review),
      icon: "FolderSearch",
    });
  }
  return {
    label: task ? message(copy.taskView) : message(copy.sectionView),
    actionVerb: message(copy.open),
    selected,
    choices,
  };
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-detail-header": CaffoldDetailHeader;
  }
}
