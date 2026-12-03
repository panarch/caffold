import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import type { CaffoldUpdateSnapshot } from "../settings/about/page.js";
import { copy } from "./navigation.locale.js";

import styles from "./navigation.css.js";

export interface WorkspaceNavigationIntentDetail {
  mode: WorkspaceMode | undefined;
}

type WorkspaceMode = "tasks" | "notes" | "settings";

const MODES: readonly { mode: WorkspaceMode; label: string; icon: string }[] = [
  {
    mode: "tasks",
    get label() {
      return message(copy.tasks);
    },
    icon: "ListTodo",
  },
  {
    mode: "notes",
    get label() {
      return message(copy.notes);
    },
    icon: "NotebookText",
  },
  {
    mode: "settings",
    get label() {
      return message(copy.settings);
    },
    icon: "Settings",
  },
];

/**
 * The workspace's Tasks, Notes, and Settings buttons, with the one shown
 * marked current and Settings marked while an update waits.
 */
@customElement("caffold-task-workspace-navigation")
export class CaffoldTaskWorkspaceNavigation extends CaffoldElement {
  @state()
  private accessor mode: WorkspaceMode = "tasks";
  @state()
  private accessor updateAvailable = false;
  @state()
  private accessor reloadReady = false;

  static override styles = styles;

  private readonly iconsReady = () => this.requestUpdate();
  private readonly hints = new ActionHints(this);

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
  }

  setMode(mode: string | null | undefined) {
    this.mode = MODES.find((entry) => entry.mode === mode)?.mode ?? "tasks";
  }

  setCaffoldUpdate(snapshot: CaffoldUpdateSnapshot | null | undefined) {
    this.updateAvailable = snapshot?.status?.updateAvailable === true;
  }

  /** Whether this window has a new build ready to load. */
  setUpdateStatus(
    status: { preparedUpdate?: { ready?: boolean } | null } | null | undefined,
  ) {
    this.reloadReady = status?.preparedUpdate?.ready === true;
  }

  actionHintScope({ scopeId = "workspace", ...pull }: ActionHintPull = {}) {
    return this.hints.scope({ ...pull, scopeId });
  }

  override render() {
    const notices = [
      this.updateAvailable && message(copy.caffoldUpdateAvailable),
      this.reloadReady && message(copy.reloadUpdate),
    ].filter(Boolean);
    return html`
      <nav class="task-workspace-navigation" aria-label=${message(copy.workspace)}>
        ${MODES.map(({ mode, label, icon }) => {
          const notice =
            mode === "settings" && notices.length > 0
              ? message(copy.settingsNotices, { notices: notices.join(", ") })
              : "";
          return html`<button
            ${this.hints.button({
              id: `mode:${mode}`,
              label: notice || message(copy.openLabel, { label }),
              action: ACTION_HINT_ACTION.WORKSPACE_SELECT,
              when: mode !== this.mode,
            })}
            type="button"
            data-workspace-mode=${mode}
            ?aria-current=${mode === this.mode}
            ?data-update-available=${Boolean(notice)}
            aria-label=${notice || nothing}
            @click=${this.select}
          >
            <span data-workspace-navigation-icon=${mode}>${inlineIcon(
              icon,
              "",
              "task-workspace-navigation-icon",
            )}</span>
            <span class="task-workspace-navigation-label">${label}</span>
          </button>`;
        })}
      </nav>
    `;
  }

  private select(event: Event) {
    const button = event.currentTarget as HTMLButtonElement;
    this.dispatchEvent(
      new CustomEvent<WorkspaceNavigationIntentDetail>(
        "caffold:workspace-navigation-intent",
        {
          bubbles: true,
          detail: {
            mode: MODES.find(
              (entry) => entry.mode === button.dataset.workspaceMode,
            )?.mode,
          },
        },
      ),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-workspace-navigation": CaffoldTaskWorkspaceNavigation;
  }

  interface HTMLElementEventMap {
    "caffold:workspace-navigation-intent": CustomEvent<WorkspaceNavigationIntentDetail>;
  }
}
