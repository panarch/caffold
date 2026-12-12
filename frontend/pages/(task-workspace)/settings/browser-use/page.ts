import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type BrowserSettings,
  browserSettings,
  checkBrowser,
  deleteBrowserProfile,
  saveBrowserRules,
} from "#app/api/browser-use.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message, syncTextFieldDirection } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import type { CaffoldCopyValue } from "#components/copy-value.js";
import "#components/copy-value.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import "../components/alert.js";
import "../components/detail-list.js";
import type { CaffoldSettingsRefreshButton } from "../components/refresh-button.js";
import "../components/refresh-button.js";
import { settingsSectionTitle } from "../sections.js";
import { copy } from "./page.locale.js";

import styles from "./page.css.js";

type Phase = "hidden" | "loading" | "ready" | "writing" | "failed";

// A read may be superseded or hidden. Only a ready page starts a mutation.
// Its completion either reloads the snapshot or leaves the draft available.
const transitions: Record<Phase, readonly Phase[]> = {
  hidden: ["loading"],
  loading: ["ready", "failed", "hidden"],
  ready: ["loading", "writing", "hidden"],
  writing: ["loading", "ready", "hidden"],
  failed: ["loading", "hidden"],
};

@customElement("caffold-settings-browser-use-page")
export class CaffoldSettingsBrowserUsePage extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    styles,
  ];

  @state() private accessor settings: BrowserSettings | null = null;
  @state() private accessor phase: Phase = "hidden";
  @state() private accessor failure: {
    section: "status" | "profiles" | "rules";
    error: unknown;
  } | null = null;
  @state() private accessor draft: string | null = null;
  @state() private accessor deleting = "";

  private generation = 0;
  private pending: Promise<void> = Promise.resolve();

  private readonly scrollport = new DrawnRef<HTMLElement>(this);
  private readonly refresh = new DrawnRef<CaffoldSettingsRefreshButton>(this);
  private readonly commandCopy = new DrawnRef<CaffoldCopyValue>(this);
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);

  activate() {
    if (this.phase === "hidden") void this.load(false);
  }

  deactivate() {
    this.generation++;
    this.enter("hidden");
    this.deleting = "";
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
  }

  override render() {
    const report = this.settings?.readiness;
    const editable = this.phase === "ready";
    const profiles = this.settings?.profiles;
    const browser = report?.channel === "chromium" ? "Chromium" : "Chrome";
    const canSaveRules =
      editable &&
      this.draft !== null &&
      this.draft !== this.settings?.extraRules;

    return html`
      <div
        class="settings-content-scroll"
        ${drawn(this.scrollport)}
        ${this.surfaces.surface({ id: "scroll", clipRoots: () => [this, this.scrollport.value] })}>
        <div class="settings-content-section">
          <header>
            <p>${message(copy.description)}</p>
            <caffold-settings-refresh-button ${drawn(this.refresh)}
              .refreshing=${this.phase === "loading"}
              .disabled=${this.phase === "writing"}
              @caffold:settings-refresh-intent=${() => void this.load(true)}>
            </caffold-settings-refresh-button>
          </header>

          <section aria-labelledby="browser-status">
            <h3 id="browser-status">${message(copy.status)}</h3>
            <caffold-settings-detail-list .rows=${[
              {
                key: "cli",
                label: "Playwright CLI",
                value: report?.version,
                kind: "code",
              },
              {
                key: "browser",
                label: browser,
                value: report ? message(copy[report.state]) : null,
              },
            ]}></caffold-settings-detail-list>
            ${report ? this.installGuide(report) : nothing}
            ${this.alert("status")}
          </section>

          <section aria-labelledby="browser-profiles">
            <h3 id="browser-profiles">${message(copy.profiles)}</h3>
            ${
              profiles?.length
                ? html`<ul>${repeat(
                    profiles,
                    (p) => p.id,
                    (p) => this.profileRow(p, editable),
                  )}</ul>`
                : profiles
                  ? html`<p>${message(copy.empty)}</p>`
                  : nothing
            }
            ${this.alert("profiles")}
          </section>

          <form @submit=${(event: Event) => {
            event.preventDefault();
            this.save();
          }}>
            <label for="browser-rules">${message(copy.extra)}</label>
            <p id="browser-rules-hint">${message(copy.rulesHint)}</p>
            <textarea
              id="browser-rules"
              aria-describedby="browser-rules-hint"
              rows="8"
              spellcheck="false"
              dir="auto"
              ?disabled=${!this.settings}
              .value=${live(this.draft ?? this.settings?.extraRules ?? "")}
              ${this.hints.textbox({ id: "extra-rules", label: message(copy.extra), action: ACTION_HINT_ACTION.CONTROL_TEXTBOX_FOCUS })}
              @input=${(event: Event) => {
                const field = event.currentTarget as HTMLTextAreaElement;
                this.draft = field.value;
                syncTextFieldDirection(field);
              }}></textarea>
            ${this.alert("rules")}
            ${this.button("save-rules", message(copy.save), "Save", () => this.save(), !canSaveRules)}
          </form>
        </div>
      </div>`;
  }

  private installGuide(report: BrowserSettings["readiness"]) {
    if (report.state === "ready" || report.state === "unchecked")
      return nothing;

    let command = "";
    if (report.state === "missing") {
      command = "npm install -g @playwright/cli";
    } else if (report.state === "browserUnavailable") {
      command = `playwright-cli install-browser ${report.channel}`;
    }

    return html`
      <div class="install">
        ${
          command
            ? html`
                <p>${message(copy.runOnHost)}</p>
                <span class="command">
                  <code dir="ltr">${command}</code>
                  <caffold-copy-value
                    ${drawn(this.commandCopy)}
                    .value=${command}
                    .label=${command}
                  ></caffold-copy-value>
                </span>`
            : nothing
        }
        <a
          href="https://playwright.dev/agent-cli/installation"
          target="_blank"
          rel="noreferrer"
          ${this.hints.link({ id: "install-guide", action: ACTION_HINT_ACTION.LINK_OPEN })}
        >${message(copy.guide)}</a>
      </div>`;
  }

  private profileRow(
    profile: BrowserSettings["profiles"][number],
    editable: boolean,
  ) {
    const confirming = this.deleting === profile.id;

    return html`<li>
      <div>
        <strong dir="auto">${profile.name}</strong>
        <p dir="auto">${profile.purpose}</p>
        ${confirming ? html`<p>${message(copy.confirm)}</p>` : nothing}
      </div>
      <div class="actions">
        ${
          confirming
            ? this.button(
                `cancel:${profile.id}`,
                message(copy.cancel),
                "X",
                () => {
                  this.deleting = "";
                },
                !editable,
              )
            : nothing
        }
        ${this.button(`delete:${profile.id}`, message(copy.remove), "Trash2", () => this.removeProfile(profile.id), !editable)}
      </div>
    </li>`;
  }

  private alert(section: "status" | "profiles" | "rules") {
    if (this.failure?.section !== section) return nothing;
    const error = this.failure.error;
    const text =
      section === "profiles" &&
      (error as { code?: string })?.code === "browser_profile_busy"
        ? message(copy.busy)
        : error instanceof Error
          ? error.message
          : String(error);
    return html`<caffold-settings-alert>${text}</caffold-settings-alert>`;
  }

  actionHintScope({
    scopeId = "settings:browser-use",
    ...pull
  }: ActionHintPull = {}) {
    return mergeActionHintScopes(
      this.hints.scope({ ...pull, scopeId }),
      this.refresh.value?.actionHintScope({ ...pull, scopeId }),
      this.commandCopy.value?.actionHintScope({ ...pull, scopeId }),
    );
  }

  scrollSurfaceScope({
    scopeId = "settings:browser-use",
    label = settingsSectionTitle("browser-use"),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  private button(
    id: string,
    label: string,
    icon: string,
    click: () => void,
    disabled: boolean,
  ) {
    return html`<button
      type="button"
      class="settings-button"
      ?disabled=${disabled}
      @click=${click}
      ${this.hints.button({ id, label, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
    >${inlineIcon(icon, "", "settings-button-icon")}${label}</button>`;
  }

  private enter(next: Phase) {
    if (this.phase === next) return;
    if (!transitions[this.phase].includes(next)) {
      throw new Error(
        `Invalid browser settings transition: ${this.phase} → ${next}`,
      );
    }
    this.phase = next;
  }

  private async load(check: boolean) {
    const generation = ++this.generation;
    this.enter("loading");
    this.failure = null;

    try {
      await this.pending;
      if (generation !== this.generation) return;

      if (check) await checkBrowser();
      const settings = await browserSettings();
      if (generation !== this.generation) return;

      if (!check && settings.readiness.state === "unchecked") {
        this.settings = settings;
        const readiness = await checkBrowser();
        if (generation !== this.generation) return;
        this.settings = { ...settings, readiness };
      } else {
        this.settings = settings;
      }
      this.enter("ready");
    } catch (e) {
      if (generation === this.generation) {
        this.failure = { section: "status", error: e };
        this.enter("failed");
      }
    }
  }

  private save() {
    if (this.draft === null) return;

    const submitted = this.draft;
    this.write("rules", async (settings) => {
      await saveBrowserRules(submitted);
      this.settings = { ...settings, extraRules: submitted };
      if (this.draft === submitted) this.draft = null;
    });
  }

  private removeProfile(id: string) {
    if (this.deleting !== id) {
      this.deleting = id;
      return;
    }

    this.write("profiles", async (settings) => {
      await deleteBrowserProfile(id);
      this.settings = {
        ...settings,
        profiles: settings.profiles.filter((profile) => profile.id !== id),
      };
      this.deleting = "";
    });
  }

  private write(
    section: "profiles" | "rules",
    mutation: (settings: BrowserSettings) => Promise<void>,
  ) {
    if (this.phase !== "ready" || !this.settings) return;

    const generation = ++this.generation;
    this.enter("writing");
    this.failure = null;

    // Keep the acknowledged change even if the following refresh fails.
    // A new visit waits for this write before reading another snapshot.
    const result = mutation(this.settings);
    this.pending = result.catch(() => {});

    void result.then(
      () => {
        if (generation === this.generation) void this.load(false);
      },
      (e) => {
        if (generation === this.generation) {
          this.failure = { section, error: e };
          this.enter("ready");
        }
      },
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-browser-use-page": CaffoldSettingsBrowserUsePage;
  }
}
