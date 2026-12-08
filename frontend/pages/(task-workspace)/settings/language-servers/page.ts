import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import type {
  LanguageServerFailure,
  LanguageServerLanguage,
  LanguageServerStatus,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { directionalValue, message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy } from "./page.locale.js";
import "#components/loading-text.js";
import "../components/alert.js";
import { languageServerMemory } from "../../language-servers.js";
import {
  LanguageSettingsLifecycle,
  type LanguageSettingsSnapshot,
  RunningServersLifecycle,
  type RunningServersSnapshot,
} from "./lifecycle.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import switchStyle from "#app/component-styles/switch.css.js";
import styles from "./page.css.js";

const INTRO = copy.languageServersAnswerGoDefinitionAndFindReferencesIn;

/**
 * Settings → Language Servers: each language's switch, and the servers
 * running for repositories, with their memory.
 */
@customElement("caffold-settings-language-servers-page")
export class CaffoldSettingsLanguageServersPage extends CaffoldElement {
  @state()
  private accessor languages: LanguageSettingsSnapshot;
  @state()
  private accessor running: RunningServersSnapshot;

  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    scopedStyle(switchStyle, ".settings-language-server-switch"),
    styles,
  ];

  private readonly iconsReady = () => this.requestUpdate();

  private readonly languagesLifecycle = new LanguageSettingsLifecycle({
    onChange: (snapshot) => {
      this.languages = snapshot;
    },
  });
  private readonly runningLifecycle = new RunningServersLifecycle({
    onChange: (snapshot) => {
      this.running = snapshot;
    },
  });
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);

  constructor() {
    super();
    this.languages = this.languagesLifecycle.snapshot;
    this.running = this.runningLifecycle.snapshot;
  }

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
    this.deactivate();
  }

  activate() {
    this.languagesLifecycle.activate();
    this.runningLifecycle.activate();
  }

  deactivate() {
    this.languagesLifecycle.deactivate();
    this.runningLifecycle.deactivate();
  }

  actionHintScope({
    scopeId = "settings:language-servers",
    ...pull
  }: ActionHintPull = {}) {
    return this.hints.scope({ ...pull, scopeId });
  }

  scrollSurfaceScope({
    scopeId = "settings:language-servers",
    label = message(copy.languageServersSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  override render() {
    const languages = this.languages;
    const running = this.running;
    const servers = running.running?.servers ?? [];
    const total = running.running
      ? languageServerMemory(running.running.totalMemoryBytes)
      : "";
    return html`
      <div
        ${drawn(this.scrollport)}
        ${this.surfaces.surface({
          id: "scroll",
          clipRoots: () => [this, this.scrollport.value],
        })}
        class="settings-content-scroll"
      >
        <div class="settings-content-section">
          <header>
            <p>${message(INTRO)}</p>
          </header>
          <section
            aria-labelledby="settings-language-servers-languages-title"
            aria-busy=${String(languages.busy)}
          >
            <h3 id="settings-language-servers-languages-title">${message(copy.languages)}</h3>
            ${
              languages.languages === null && languages.busy
                ? html`<caffold-loading-text
                    >${message(copy.readingLanguages)}</caffold-loading-text
                  >`
                : nothing
            }
            <caffold-settings-alert
              class="settings-language-servers-message"
              ?hidden=${!languages.message}
            >${languages.message}</caffold-settings-alert>
            <button
              ${this.hints.button({
                id: "retry-languages",
                label: message(copy.retryReadingLanguages),
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                when: languages.retry,
              })}
              type="button"
              class="settings-button"
              data-action="retry-languages"
              ?hidden=${!languages.retry}
              @click=${() => this.languagesLifecycle.retry()}
            >${inlineIcon("RefreshCw", "", "settings-button-icon")}${message(copy.retry)}</button>
            <ul class="settings-language-servers-list">
              ${(languages.languages ?? []).map(
                ({ id, name, serverName, enabled: saved }) => {
                  const enabled =
                    languages.saving?.language === id
                      ? languages.saving.enabled
                      : saved;
                  return html`<li class="settings-language-server" data-language=${id}>
                  <label class="settings-language-server-toggle">
                    <span class="settings-language-server-copy">
                      <strong id=${`settings-language-server-${id}-name`}>${name}</strong>
                      <span id=${`settings-language-server-${id}-server`}>${serverName}</span>
                    </span>
                    <input
                      ${this.hints.switch({
                        id: `language:${id}`,
                        label: enabled
                          ? message(copy.turnNameOff, {
                              name: directionalValue(name),
                            })
                          : message(copy.turnNameOn, {
                              name: directionalValue(name),
                            }),
                        action: ACTION_HINT_ACTION.CONTROL_SWITCH_TOGGLE,
                      })}
                      type="checkbox"
                      role="switch"
                      class="settings-language-server-switch"
                      aria-labelledby=${`settings-language-server-${id}-name`}
                      aria-describedby=${`settings-language-server-${id}-server`}
                      data-language=${id}
                      .checked=${live(enabled)}
                      ?disabled=${!languages.ready}
                      @change=${this.toggleLanguage}
                    >
                  </label>
                </li>`;
                },
              )}
            </ul>
          </section>
          <section
            aria-labelledby="settings-language-servers-running-title"
            data-running
          >
            <h3 id="settings-language-servers-running-title">${
              servers.length > 0
                ? message(copy.runningTotalInTotal, { total })
                : message(copy.running)
            }</h3>
            <caffold-settings-alert
              class="settings-language-servers-message"
              ?hidden=${!running.message}
            >${running.message}</caffold-settings-alert>
            <p
              class="settings-language-servers-none"
              ?hidden=${!running.running || servers.length > 0}
            >${message(copy.none)}</p>
            <ul class="settings-language-servers-list">
              ${servers.map((server) => {
                const path = server.repositoryPath;
                const title = server.repositoryBranch || folderName(path);
                return html`<li
                  class="settings-language-server-running"
                  data-repository=${path}
                  data-language=${server.language}
                >
                  <span class="settings-language-server-copy">
                    <strong>${title}</strong>
                    <span>${[
                      server.languageName,
                      runningState(server),
                      languageServerMemory(server.memoryBytes),
                    ]
                      .filter(Boolean)
                      .join(" · ")}</span>
                    <input
                      ${this.hints.textbox({
                        id: `repository-path:${server.language}:${path}`,
                        label: message(copy.focusPathTitle, {
                          title: directionalValue(title),
                        }),
                        action: ACTION_HINT_ACTION.CONTROL_TEXTBOX_FOCUS,
                      })}
                      class="settings-language-server-path"
                      type="text"
                      dir="ltr"
                      readonly
                      aria-label=${message(copy.pathTitle, { title: directionalValue(title) })}
                      spellcheck="false"
                      .value=${live(path)}
                    >
                  </span>
                  <button
                    ${this.hints.button({
                      id: `turn-off:${server.language}:${path}`,
                      label: message(copy.turnOffLanguageServersInTitle, {
                        title: directionalValue(title),
                      }),
                      action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                      when: running.stopping === null,
                    })}
                    type="button"
                    class="settings-button"
                    data-action="turn-off-repository"
                    data-repository=${path}
                    ?disabled=${running.stopping !== null}
                    @click=${this.turnOffRepository}
                  >${inlineIcon("PowerOff", "", "settings-button-icon")}${running.stopping === path ? message(copy.turningOff) : message(copy.turnOff)}</button>
                </li>`;
              })}
            </ul>
          </section>
        </div>
      </div>
    `;
  }

  private async toggleLanguage(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const saved = await this.languagesLifecycle.setEnabled(
      input.dataset.language as LanguageServerLanguage,
      input.checked,
    );
    if (saved) {
      this.runningLifecycle.refresh();
    }
  }

  private turnOffRepository(event: Event) {
    const path = (event.currentTarget as HTMLButtonElement).dataset.repository;
    if (path !== undefined) {
      void this.runningLifecycle.turnOff(path);
    }
  }
}

function runningState(server: LanguageServerStatus) {
  switch (server.state) {
    case "starting":
      return server.progress
        ? message(copy.gettingReadyProgress, { progress: server.progress })
        : message(copy.gettingReady);
    case "ready":
      return message(copy.ready);
    case "sleeping":
      return message(copy.sleeping);
    case "failed":
      return failedState(server.failure);
    default:
      return message(copy.off);
  }
}

function failedState(failure: LanguageServerFailure | undefined) {
  switch (failure?.kind) {
    case "notInstalled":
      return failure.toolchain
        ? message(copy.notInstalledForToolchainToolchain, {
            toolchain: failure.toolchain,
          })
        : message(copy.notInstalled);
    case "couldNotStart":
      return message(copy.couldNotStart);
    case "stopped":
      return message(copy.stopped);
    default:
      return message(copy.failed);
  }
}

function folderName(path: string) {
  return path.split("/").filter(Boolean).at(-1) ?? (path || ".");
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-language-servers-page": CaffoldSettingsLanguageServersPage;
  }
}
