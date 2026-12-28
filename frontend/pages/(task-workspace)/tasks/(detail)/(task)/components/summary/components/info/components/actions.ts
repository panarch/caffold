import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import {
  isAgentProvider,
  type LanguageServerFailure,
  type LanguageServerStatus,
  type Task,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { directionalValue, message } from "#app/localization.js";
import { previewLabel } from "#app/pages/(task-workspace)/components/(conversation)/preview-dialog.js";
import type { LanguageServerInstall } from "#app/pages/(task-workspace)/components/language-server-install-dialog.js";
import { languageServerMemory } from "#app/pages/(task-workspace)/language-servers.js";
import {
  isTaskTransportStale,
  type TaskTransportState,
  taskThreadStatusType,
} from "#app/pages/(task-workspace)/runtime-state.js";
import { taskIdOf } from "#app/pages/(task-workspace)/task-identity.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import type { TaskSubjectSnapshot } from "#tasks/(detail)/(task)/layout.js";
import type { ListedTask } from "#tasks/task-list-model.js";
import {
  LanguageServersLifecycle,
  type LanguageServersSnapshot,
} from "./actions/language-servers.js";
import { copy } from "./actions.locale.js";

import buttonStyle from "#app/component-styles/button.css.js";
import switchStyle from "#app/component-styles/switch.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./actions.css.js";

const IDLE_ONLY = copy.availableWhenTaskIdle;
const ARCHIVING = copy.unavailableWhileTaskArchiving;

// A request the Task screen runs for the Task: whether it runs, and why the
// last one failed.
export interface TaskActionState {
  loading: boolean;
  error: Error | null;
}

// What the actions show: the Task, whether its details have been read, its
// live connection, its agent and approval mode, whether it is pinned (null
// while the list has not placed it in a Section), whether Caffold prepared the
// worktree it runs in, and its Archive and pin requests. Archive waits while
// the agent is working on the Task.
export interface TaskInfoActionsSnapshot {
  task: ListedTask | null;
  canonicalTaskAvailable: boolean;
  archiveBlockedByWork: boolean;
  transportState: TaskTransportState;
  provider: string;
  archiveState: TaskSubjectSnapshot["archiveState"];
  pinned: boolean | null;
  pinState: TaskActionState;
  worktreePrepared: boolean;
  browserPrepared: boolean;
  previewCount: number;
}

type TaskInfoAction =
  | "archive"
  | "force-archive"
  | "fork"
  | "pin"
  | "unpin"
  | "previews"
  | "view-browser";

export interface TaskInfoActionIntent {
  type: TaskInfoAction;
}

// Asks for a Task in which an agent installs language servers on the host:
// the servers a repository found missing, and the control focus returns to
// when the dialog closes. The install Task starts in the home folder
// whichever repository asked.
export interface LanguageServerInstallIntent {
  servers: LanguageServerInstall[];
  opener: HTMLElement | null;
}

/**
 * What can be done with the Task from its details popover, as a list of rows:
 * pin or unpin it, open previews, watch its browser, turn language servers
 * on or off, fork it, and archive it. Each row says what it does or why it
 * cannot run now. Server status, errors and follow-up actions sit below the
 * row they belong to. While the Task archives, every other action waits.
 *
 * The language servers are read once before the popover opens and then
 * while it is open.
 */
@customElement("caffold-task-detail-info-actions")
export class CaffoldTaskDetailInfoActions extends CaffoldElement {
  @property({ attribute: false })
  accessor snapshot: TaskInfoActionsSnapshot | null = null;
  @state()
  private accessor showBrowser = false;
  @state()
  private accessor shownPreviewCount = 0;
  @state()
  private accessor languageServers: LanguageServersSnapshot;

  static override styles = [
    scopedStyle(busySpin, ".task-detail-action-icon.is-busy"),
    scopedStyle(buttonStyle, ".task-secondary-button"),
    scopedStyle(switchStyle, ".task-detail-language-servers-switch"),
    styles,
  ];

  private readonly hints = new ActionHints(this);
  private readonly rowIcons = new DrawnRefs<HTMLElement>(this);
  private readonly languageServersLifecycle = new LanguageServersLifecycle({
    onChange: (snapshot) => {
      this.languageServers = snapshot;
    },
  });

  private popoverOpen = false;
  private detailsButton: HTMLElement | null = null;

  constructor() {
    super();
    this.languageServers = this.languageServersLifecycle.snapshot;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.syncLanguageServers();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.setPopoverOpen(false, null);
  }

  /**
   * Task Info says when its popover opens and closes, and which button focus
   * returns to once a dialog an action opens takes the popover's place.
   */
  setPopoverOpen(open: boolean, detailsButton: HTMLElement | null) {
    this.popoverOpen = open;
    // Keep the rows under the pointer stable until the next opening.
    this.shownPreviewCount = open ? (this.snapshot?.previewCount ?? 0) : 0;
    this.showBrowser = open && this.snapshot?.browserPrepared === true;
    this.detailsButton = detailsButton;
    this.syncLanguageServers();
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  // The Task's directory is known once its details are read, which can be
  // after the popover opened.
  protected override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("snapshot")) {
      this.syncLanguageServers();
    }
  }

  override render() {
    const snapshot = this.snapshot;
    if (!snapshot?.task) {
      return nothing;
    }
    const taskId = taskIdOf(snapshot.task);
    const archiving = snapshot.archiveState.loading;
    // Every row but Archive waits while the Task archives. A row whose own
    // request runs keeps showing it; any other says why it waits.
    const archiveWait = archiving ? message(ARCHIVING) : "";

    const pinned = snapshot.pinned;
    const pinning = snapshot.pinState.loading;
    const pinError = actionErrorMessage(snapshot.pinState.error);
    const pinLabel = pinned ? message(copy.unpinTask) : message(copy.pinTask);
    const pinDescription = pinned
      ? message(copy.returnItSection)
      : message(copy.keepItAtTopTaskList);

    const fork = taskForkAction(snapshot);
    const archiveUnavailable =
      !archiving && snapshot.archiveBlockedByWork ? message(IDLE_ONLY) : "";
    const archiveError = actionErrorMessage(snapshot.archiveState.error);
    const forceTarget = snapshot.archiveState.forceTarget;

    const languageServers = this.languageServers;
    const repository = languageServers.repository;
    const servers = repository?.servers ?? [];
    const serversOn = repository?.enabled === true;
    // Statuses and choices follow only the latest answer.
    const serversKnown = languageServers.fresh;
    const turning = languageServers.turning;
    const serversBusy =
      turning !== null ||
      (serversKnown &&
        serversOn &&
        servers.some((server) => server.state === "starting"));
    const serversDescription =
      turning === "off"
        ? message(copy.turningOffLanguageServers)
        : serversBusy
          ? message(copy.startingLanguageServers)
          : archiveWait || message(copy.goDefinitionAndFindReferences);
    const missingServers =
      serversKnown && serversOn ? notInstalled(servers) : [];
    const installLabel =
      missingServers.length === 1
        ? message(copy.askAgentInstallServerName, {
            serverName: directionalValue(missingServers[0].serverName),
          })
        : message(copy.askAgentInstallLengthServers, {
            length: missingServers.length,
          });
    const serversError = actionErrorMessage(languageServers.error);
    // Each language's line shows only while the servers are on.
    const serverLines = serversKnown && serversOn;

    return html`
      <hr class="task-detail-actions-divider">
      ${
        pinned === null
          ? nothing
          : html`<button
                ${this.hints.button({
                  id: `${taskId}:pin`,
                  label: pinLabel,
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                  anchor: () => this.rowIcons.get("pin"),
                  badgeAt: "center",
                })}
                type="button"
                class="task-detail-action"
                data-task-info-action=${pinned ? "unpin" : "pin"}
                ?disabled=${pinning || archiving}
                @click=${this.requestAction}
              >
                ${actionIcon(pinned ? "PinOff" : "Pin", this.rowIcons.of("pin"), pinning)}
                <span class="task-detail-action-label">${
                  pinning
                    ? pinned
                      ? message(copy.unpinning)
                      : message(copy.pinning)
                    : pinLabel
                }</span>
                <span class="task-detail-action-description">${
                  (!pinning && archiveWait) || pinDescription
                }</span>
              </button>
              ${
                pinError
                  ? html`<div class="task-detail-action-under">
                      <p
                        class="task-detail-action-error task-detail-pin-error"
                        role="alert"
                      >${pinError}</p>
                    </div>`
                  : nothing
              }`
      }
      ${this.previewRow(taskId, archiving)}
      ${this.showBrowser ? this.browserRow(taskId, archiving) : nothing}
      ${
        servers.length === 0
          ? nothing
          : html`<label
                class="task-detail-action task-detail-language-servers-action"
              >
                ${actionIcon("CodeXml", this.rowIcons.of("language-servers"), serversBusy)}
                <span
                  class="task-detail-action-label"
                  id=${`${taskId}-language-servers-label`}
                >${message(copy.languageServers)}</span>
                <span
                  class="task-detail-action-description"
                  id=${`${taskId}-language-servers-description`}
                >${serversDescription}</span>
                <input
                  ${this.hints.switch({
                    id: `${taskId}:language-servers`,
                    label: serversOn
                      ? message(copy.turnOffLanguageServers)
                      : message(copy.turnOnLanguageServers),
                    action: ACTION_HINT_ACTION.CONTROL_SWITCH_TOGGLE,
                    // The whole row toggles the switch, so its badge sits on
                    // the row's icon like every other row's.
                    anchor: () => this.rowIcons.get("language-servers"),
                    badgeAt: "center",
                  })}
                  type="checkbox"
                  role="switch"
                  class="task-detail-language-servers-switch"
                  data-task-info-action=${
                    serversOn
                      ? "turn-off-language-servers"
                      : "turn-on-language-servers"
                  }
                  aria-labelledby=${`${taskId}-language-servers-label`}
                  aria-describedby=${`${taskId}-language-servers-description`}
                  .checked=${live(turning ? turning === "on" : serversOn)}
                  ?disabled=${!serversKnown || serversBusy || archiving}
                  @change=${this.turnLanguageServers}
                >
              </label>
              ${
                serverLines || serversError || missingServers.length > 0
                  ? html`<div class="task-detail-action-under">
                      ${
                        serverLines
                          ? servers.map((server) => {
                              const status = languageServerStatus(server);
                              const said = languageServerSaid(server);
                              return status
                                ? html`<p
                                      class="task-detail-action-note"
                                      data-language-server=${server.language}
                                    >${status}</p>${
                                      said
                                        ? html`<p
                                            class="task-detail-action-note task-detail-language-server-said"
                                            data-language-server-said=${server.language}
                                          >${said}</p>`
                                        : nothing
                                    }`
                                : nothing;
                            })
                          : nothing
                      }
                      ${
                        serversError
                          ? html`<p
                              class="task-detail-action-error task-detail-language-servers-error"
                              role="alert"
                            >${serversError}</p>`
                          : nothing
                      }
                      ${
                        missingServers.length > 0
                          ? html`<button
                              ${this.hints.button({
                                id: `${taskId}:language-server-install`,
                                label: installLabel,
                                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                                badgeAt: "top-end",
                              })}
                              type="button"
                              class="task-secondary-button task-detail-follow-up"
                              data-task-info-action="install-language-servers"
                              ?disabled=${archiving}
                              @click=${this.requestLanguageServerInstall}
                            >${actionContent("Bot", installLabel)}</button>`
                          : nothing
                      }
                    </div>`
                  : nothing
              }`
      }
      ${
        fork
          ? html`<button
              ${this.hints.button({
                id: `${taskId}:fork`,
                label: message(copy.forkTask),
                action: ACTION_HINT_ACTION.TASK_FORK,
                anchor: () => this.rowIcons.get("fork"),
                badgeAt: "center",
              })}
              type="button"
              class="task-detail-action"
              data-task-info-action="fork"
              ?disabled=${Boolean(fork.disabledReason)}
              @click=${this.requestAction}
            >
              ${actionIcon("Split", this.rowIcons.of("fork"))}
              <span class="task-detail-action-label">${message(copy.forkTask)}</span>
              <span class="task-detail-action-description">${
                fork.disabledReason ||
                message(copy.copiesConversationNotFilesIntoNewTask)
              }</span>
            </button>`
          : nothing
      }
      <hr class="task-detail-actions-divider">
      <button
        ${this.hints.button({
          id: `${taskId}:archive`,
          label: message(copy.archiveTask),
          action: ACTION_HINT_ACTION.TASK_ARCHIVE,
          anchor: () => this.rowIcons.get("archive"),
          badgeAt: "center",
        })}
        type="button"
        class="task-detail-action"
        data-task-info-action="archive"
        ?disabled=${archiving || Boolean(archiveUnavailable)}
        @click=${this.requestAction}
      >
        ${actionIcon("Archive", this.rowIcons.of("archive"), archiving)}
        <span class="task-detail-action-label">${
          archiving ? message(copy.archiving) : message(copy.archiveTask)
        }</span>
        <span class="task-detail-action-description">${
          archiveUnavailable ||
          (snapshot.worktreePrepared
            ? message(copy.removesWorktreeAndKeepsBranch)
            : message(copy.removesItFromActiveList))
        }</span>
      </button>
      ${
        archiveError || forceTarget
          ? html`<div class="task-detail-action-under">
              ${
                archiveError
                  ? html`<p
                      class="task-detail-action-error task-detail-archive-error"
                      role="alert"
                    >${archiveError}</p>`
                  : nothing
              }
              ${
                forceTarget
                  ? html`<button
                      ${this.hints.button({
                        id: `${taskId}:force-archive`,
                        label: message(copy.discardChangesAndArchive),
                        action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                        badgeAt: "top-end",
                      })}
                      type="button"
                      class="task-secondary-button task-detail-follow-up"
                      data-task-info-action="force-archive"
                      ?disabled=${archiving || Boolean(archiveUnavailable)}
                      @click=${this.requestAction}
                    >${actionContent("ArchiveX", message(copy.discardChangesAndArchive))}</button>`
                  : nothing
              }
            </div>`
          : nothing
      }
    `;
  }

  private previewRow(taskId: string, archiving: boolean) {
    if (!this.shownPreviewCount) return nothing;
    const label = previewLabel(this.shownPreviewCount);
    return html`
      <button
        ${this.hints.button({
          id: `${taskId}:previews`,
          label: label.text,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          anchor: () => this.rowIcons.get("previews"),
          badgeAt: "center",
        })}
        type="button"
        class="task-detail-action"
        data-task-info-action="previews"
        ?disabled=${archiving}
        @click=${this.requestAction}>
        ${actionIcon("AppWindow", this.rowIcons.of("previews"))}
        <span class="task-detail-action-label">${label.content}</span>
        <span class="task-detail-action-description">
          ${archiving ? message(ARCHIVING) : message(copy.previewDescription)}
        </span>
      </button>
    `;
  }

  private browserRow(taskId: string, archiving: boolean) {
    const label = message(copy.browserView);
    const description = archiving ? ARCHIVING : copy.watchCurrentTab;
    const hint = {
      id: `${taskId}:browser`,
      label,
      anchor: () => this.rowIcons.get("browser"),
      badgeAt: "center" as const,
    };
    const content = html`
      ${actionIcon("Globe", this.rowIcons.of("browser"))}
      <span class="task-detail-action-label" id="browser-label">${label}</span>
      <span class="task-detail-action-description" id="browser-description">${message(description)}</span>
    `;

    if (!archiving) {
      return html`<a
        ${this.hints.link({ ...hint, action: ACTION_HINT_ACTION.LINK_OPEN })}
        class="task-detail-action"
        data-task-info-action="view-browser"
        aria-labelledby="browser-label"
        aria-describedby="browser-description"
        href=${`/tasks/${encodeURIComponent(taskId)}/browser`}
        @click=${this.requestAction}
      >${content}</a>`;
    }
    return html`<button
      ${this.hints.button({ ...hint, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
      type="button"
      class="task-detail-action"
      data-task-info-action="view-browser"
      aria-labelledby="browser-label"
      aria-describedby="browser-description"
      disabled
    >${content}</button>`;
  }

  // Open, the section reads its repository and follows it; closed, it reads
  // it once ahead, so the section is there when the popover opens.
  private syncLanguageServers() {
    const path = this.isConnected ? languageServersPath(this.snapshot) : null;
    if (path === null) {
      this.languageServersLifecycle.stop();
    } else if (this.popoverOpen) {
      this.languageServersLifecycle.show(path);
    } else {
      this.languageServersLifecycle.hide();
      this.languageServersLifecycle.preload(path);
    }
  }

  private turnLanguageServers() {
    if (this.snapshot?.archiveState.loading) {
      return;
    }
    void this.languageServersLifecycle.turn(
      this.languageServers.repository?.enabled !== true,
    );
  }

  // Hands every server this repository lacks to one install Task, which
  // runs on the host.
  private requestLanguageServerInstall() {
    const servers = notInstalled(
      this.languageServers.repository?.servers ?? [],
    );
    if (servers.length === 0 || this.snapshot?.archiveState.loading) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<LanguageServerInstallIntent>(
        "caffold:language-server-install-intent",
        {
          bubbles: true,
          composed: true,
          detail: {
            servers: servers.map(({ serverName, failure }) => ({
              serverName,
              ...(failure.toolchain ? { toolchain: failure.toolchain } : {}),
              installCommand: failure.installCommand,
              checkCommand: failure.checkCommand,
            })),
            opener: this.detailsButton,
          },
        },
      ),
    );
  }

  private requestAction(event: Event) {
    const type = (event.currentTarget as HTMLElement).dataset
      .taskInfoAction as TaskInfoAction;
    this.dispatchEvent(
      new CustomEvent<TaskInfoActionIntent>(
        "caffold:task-detail-info-action-intent",
        {
          bubbles: true,
          composed: true,
          detail: { type },
        },
      ),
    );
  }
}

// A row's or a button's icon. A row's icon is its keyboard badge's anchor.
// While the action runs, the busy icon turns in the icon's place.
function actionIcon(
  icon: string,
  badgeAnchor?: DrawnRef<HTMLElement>,
  busy = false,
) {
  return html`<span
    ${badgeAnchor ? drawn(badgeAnchor) : nothing}
    class=${busy ? "task-detail-action-icon is-busy" : "task-detail-action-icon"}
    aria-hidden="true"
  >${inlineIcon(busy ? "LoaderCircle" : icon, "", "task-detail-action-svg")}</span>`;
}

// A follow-up button's icon before its label.
function actionContent(icon: string, label: string) {
  return html`${actionIcon(icon)}<span>${label}</span>`;
}

function actionErrorMessage(error: Error | null) {
  return error ? `${error.message ?? error}` : "";
}

// The repository a Task's language servers belong to is asked for by its
// worktree, or by its directory outside one. A directory outside Caffold's
// root has none.
function languageServersPath(snapshot: TaskInfoActionsSnapshot | null) {
  if (!snapshot?.task || !snapshot.canonicalTaskAvailable) {
    return null;
  }
  const task = snapshot.task as Task;
  return task.worktree?.rootPath ?? task.cwdPath ?? null;
}

type NotInstalledServer = LanguageServerStatus & {
  failure: Extract<LanguageServerFailure, { kind: "notInstalled" }>;
};

function notInstalled(servers: readonly LanguageServerStatus[]) {
  return servers.filter(
    (server): server is NotInstalledServer =>
      server.state === "failed" && server.failure?.kind === "notInstalled",
  );
}

// One language's line under the section while its servers are on, as
// "Rust: ready · rust-analyzer · 2.8 GB". A failed server's line says which
// check failed, never what the tool printed.
function languageServerStatus(server: LanguageServerStatus) {
  const name = server.languageName;
  switch (server.state) {
    case "starting":
      return server.progress
        ? message(copy.nameGettingReadyProgress, {
            name: directionalValue(name),
            progress: server.progress,
          })
        : message(copy.nameGettingReady, { name: directionalValue(name) });
    case "ready": {
      const memory = languageServerMemory(server.memoryBytes);
      return [
        message(copy.nameReady, { name: directionalValue(name) }),
        server.serverName,
        memory,
      ]
        .filter(Boolean)
        .join(" · ");
    }
    case "sleeping":
      return message(copy.nameSleeping, { name: directionalValue(name) });
    case "failed": {
      const failure = server.failure;
      if (failure?.kind === "notInstalled") {
        return failure.toolchain
          ? message(copy.nameServerNameNotInstalledForToolchainToolchain, {
              name: directionalValue(name),
              serverName: directionalValue(server.serverName),
              toolchain: failure.toolchain,
            })
          : message(copy.nameServerNameNotInstalled, {
              name: directionalValue(name),
              serverName: directionalValue(server.serverName),
            });
      }
      return failure?.kind === "stopped"
        ? message(copy.nameServerNameStopped, {
            name: directionalValue(name),
            serverName: directionalValue(server.serverName),
          })
        : message(copy.nameServerNameCouldNotStart, {
            name: directionalValue(name),
            serverName: directionalValue(server.serverName),
          });
    }
    default:
      return "";
  }
}

// What a server that could not start printed, shown as it is under its
// line.
function languageServerSaid({ state, failure }: LanguageServerStatus) {
  return state === "failed" && failure?.kind === "couldNotStart"
    ? failure.reason
    : "";
}

// Both the row and the dialog opener use the current Task's eligibility.
export function taskForkAction(snapshot: TaskInfoActionsSnapshot) {
  const offered = snapshot.provider
    ? isAgentProvider(snapshot.provider)
    : !snapshot.canonicalTaskAvailable;
  if (!offered) return null;
  return { disabledReason: forkDisabledReason(snapshot) };
}

function forkDisabledReason(snapshot: TaskInfoActionsSnapshot) {
  if (snapshot.archiveState.loading) return message(ARCHIVING);
  if (!snapshot.canonicalTaskAvailable) {
    return message(copy.availableOnceTaskDetailsLoad);
  }
  if (isTaskTransportStale(snapshot.transportState)) {
    return message(copy.unavailableWhileTaskConnectionInterrupted);
  }
  if (
    taskThreadStatusType(snapshot.task) !== "idle" ||
    snapshot.task?.backgroundWork
  ) {
    return message(IDLE_ONLY);
  }
  return "";
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-detail-info-actions": CaffoldTaskDetailInfoActions;
  }

  interface HTMLElementEventMap {
    "caffold:task-detail-info-action-intent": CustomEvent<TaskInfoActionIntent>;
    "caffold:language-server-install-intent": CustomEvent<LanguageServerInstallIntent>;
  }
}
