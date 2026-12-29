import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { message } from "#app/localization.js";
import {
  type ScrollSurfacePull,
  ScrollSurfaces,
  scrollBackToTop,
} from "#app/scroll-scope.js";
import { copy } from "./navigator.locale.js";
import "../../components/conversation-switcher-button.js";
import type { CaffoldConversationSwitcherButton } from "../../components/conversation-switcher-button.js";
import "../../components/server-mark.js";
import "./navigator/components/item.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { settingsSectionTitle } from "../sections.js";
import type {
  CaffoldSettingsNavigatorItem,
  SettingsNavigatorEntry,
} from "./navigator/components/item.js";

import styles from "./navigator.css.js";

interface SettingsNavigatorGroup {
  label?: string;
  entries: readonly Omit<SettingsNavigatorEntry, "label">[];
}

// Each brand mark is published in a single color so it can be tinted, and the
// theme tints it through --brand-monochrome-filter.
const GROUPS: readonly SettingsNavigatorGroup[] = [
  {
    get label() {
      return message(copy.interface);
    },
    entries: [
      { section: "appearance", icon: "Palette" },
      { section: "display-language", icon: "Globe" },
      { section: "fonts", icon: "Type" },
      { section: "keyboard", icon: "Keyboard" },
      { section: "voice", icon: "Mic" },
      { section: "voice-chat", icon: "AudioLines" },
    ],
  },
  {
    get label() {
      return message(copy.code);
    },
    entries: [
      { section: "files", icon: "File" },
      {
        section: "language-servers",
        icon: "CodeXml",
      },
    ],
  },
  {
    get label() {
      return message(copy.server);
    },
    entries: [
      { section: "name-and-icon", icon: "IdCard" },
      { section: "remote-access", icon: "Link" },
      { section: "devices", icon: "MonitorSmartphone" },
      { section: "notifications", icon: "Bell" },
    ],
  },
  {
    get label() {
      return message(copy.agentTools);
    },
    entries: [
      { section: "decision-model", icon: "ShieldCheck" },
      { section: "browser-use", icon: "Globe" },
      { section: "previews", icon: "AppWindow" },
    ],
  },
  {
    get label() {
      return message(copy.agents);
    },
    entries: [
      { section: "codex", brand: "codex-template@2x.png" },
      { section: "claude", brand: "claude-template.png" },
      { section: "grok", brand: "grok-template.png" },
      {
        section: "antigravity",
        brand: "antigravity-icon.svg",
      },
      { section: "copilot", brand: "copilot.svg" },
      { section: "muse", brand: "muse.svg" },
      { section: "goose", icon: "Bird" },
    ],
  },
  { entries: [{ section: "about", icon: "Info" }] },
];

const ENTRIES = GROUPS.flatMap(({ entries }) => entries);

@customElement("caffold-settings-navigator")
export class CaffoldSettingsNavigator extends CaffoldElement {
  @property({ attribute: false })
  accessor selectedSection = "";
  // Whether a newer Caffold exists, whether this window has a new build ready
  // to load, and the newest release's version. The About entry carries the
  // dot for either, and an update entry above the groups names it.
  @property({ attribute: false })
  accessor updateAvailable = false;
  @property({ attribute: false })
  accessor reloadReady = false;
  @property({ attribute: false })
  accessor latestVersion = "";

  static override styles = styles;

  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly switcher = new DrawnRef<CaffoldConversationSwitcherButton>(
    this,
  );
  private readonly list = new DrawnRef<HTMLElement>(this);
  private readonly items = new DrawnRefs<CaffoldSettingsNavigatorItem>(this);
  private readonly updateItem = new DrawnRef<CaffoldSettingsNavigatorItem>(
    this,
  );

  override render() {
    // A build waiting for a reload comes first, as About's Updates offers it
    // first.
    let update = "";
    if (this.reloadReady) {
      update = message(copy.updateReady);
    } else if (this.updateAvailable) {
      update = message(copy.releaseAvailable, { version: this.latestVersion });
    }

    const groups = GROUPS.map(({ label, entries }) => {
      const heading = label
        ? html`<h3 class="settings-navigator-group-label">${label}</h3>`
        : nothing;
      return html`<div class="settings-navigator-group">${heading}${entries.map(
        (entry) => {
          const about = entry.section === "about";
          return html`<caffold-settings-navigator-item
            ${drawn(this.items.of(entry.section))}
            .entry=${{ ...entry, label: settingsSectionTitle(entry.section) }}
            .selected=${entry.section === this.selectedSection}
            .updateAvailable=${about && this.updateAvailable}
            .reloadReady=${about && this.reloadReady}
          ></caffold-settings-navigator-item>`;
        },
      )}</div>`;
    });

    return html`
      <header class="settings-navigator-header">
        <caffold-server-mark></caffold-server-mark>
        <h2 class="settings-navigator-title">${message(copy.settings)}</h2>
        <caffold-conversation-switcher-button
          ${drawn(this.switcher)}
        ></caffold-conversation-switcher-button>
      </header>
      <nav
        ${drawn(this.list)}
        ${this.surfaces.surface({
          id: "sections:scroll",
          clipRoots: () => [this, this.list.value],
        })}
        class="settings-navigator-list"
        aria-label=${message(copy.sections)}
      >${
        update
          ? html`<div class="settings-navigator-group"><caffold-settings-navigator-item
              ${drawn(this.updateItem)}
              .entry=${{
                section: "about",
                label: update,
                icon: "CircleArrowUp",
                update: true,
              }}
            ></caffold-settings-navigator-item></div>`
          : nothing
      }${groups}</nav>
    `;
  }

  actionHintScope({ scopeId = "settings", ...pull }: ActionHintPull = {}) {
    const own = this.hints.scope({ ...pull, scopeId });
    const list = this.list.value;
    const entryPull = {
      ...pull,
      scopeId,
      clipRoots: [...(pull.clipRoots ?? []), ...(list ? [list] : [])],
    };
    return mergeActionHintScopes(
      own,
      this.switcher.value?.actionHintScope({ ...pull, scopeId }),
      this.updateItem.value?.actionHintScope(entryPull),
      ...ENTRIES.map(({ section }) =>
        this.items.get(section)?.actionHintScope(entryPull),
      ),
    );
  }

  scrollSurfaceScope({
    scopeId = "settings",
    label = message(copy.sections),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  scrollToTop() {
    const list = this.list.value;
    if (list) {
      scrollBackToTop(list);
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-navigator": CaffoldSettingsNavigator;
  }
}
