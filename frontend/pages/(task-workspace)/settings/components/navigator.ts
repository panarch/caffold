import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type ScrollSurfacePull,
  ScrollSurfaces,
  scrollBackToTop,
} from "#app/scroll-scope.js";
import "../../components/server-mark.js";
import "./navigator/components/item.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import type {
  CaffoldSettingsNavigatorItem,
  SettingsNavigatorEntry,
} from "./navigator/components/item.js";

import styles from "./navigator.css.js";

interface SettingsNavigatorGroup {
  label?: string;
  entries: readonly SettingsNavigatorEntry[];
}

// Each brand mark is published in a single color so it can be tinted, and the
// theme tints it through --brand-monochrome-filter.
const GROUPS: readonly SettingsNavigatorGroup[] = [
  {
    label: "Interface",
    entries: [
      { section: "appearance", label: "Appearance", icon: "Palette" },
      { section: "fonts", label: "Fonts", icon: "Type" },
      { section: "keyboard", label: "Keyboard", icon: "Keyboard" },
      { section: "voice", label: "Voice Input", icon: "Mic" },
    ],
  },
  {
    label: "Code",
    entries: [
      { section: "files", label: "Files", icon: "File" },
      {
        section: "language-servers",
        label: "Language Servers",
        icon: "CodeXml",
      },
    ],
  },
  {
    label: "Server",
    entries: [
      { section: "name-and-icon", label: "Name & Icon", icon: "IdCard" },
      { section: "remote-access", label: "Remote Access", icon: "Link" },
      { section: "notifications", label: "Notifications", icon: "Bell" },
    ],
  },
  {
    label: "Agents",
    entries: [
      {
        section: "decision-model",
        label: "Decision Model",
        icon: "ShieldCheck",
      },
      { section: "codex", label: "Codex", brand: "codex-template@2x.png" },
      { section: "claude", label: "Claude", brand: "claude-template.png" },
      { section: "grok", label: "Grok", brand: "grok-template.png" },
      {
        section: "antigravity",
        label: "Antigravity",
        brand: "antigravity-icon.svg",
      },
      { section: "copilot", label: "GitHub Copilot", brand: "copilot.svg" },
    ],
  },
  { entries: [{ section: "about", label: "About Caffold", icon: "Info" }] },
];

const ENTRIES = GROUPS.flatMap(({ entries }) => entries);

@customElement("caffold-settings-navigator")
export class CaffoldSettingsNavigator extends CaffoldElement {
  @property({ attribute: false })
  accessor selectedSection = "";
  // Whether a newer Caffold exists, and whether this window has a new build
  // ready to load. Only the About entry shows either.
  @property({ attribute: false })
  accessor updateAvailable = false;
  @property({ attribute: false })
  accessor reloadReady = false;

  static override styles = styles;

  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly list = new DrawnRef<HTMLElement>(this);
  private readonly items = new DrawnRefs<CaffoldSettingsNavigatorItem>(this);

  override render() {
    const groups = GROUPS.map(({ label, entries }) => {
      const heading = label
        ? html`<h3 class="settings-navigator-group-label">${label}</h3>`
        : nothing;
      return html`<div class="settings-navigator-group">${heading}${entries.map(
        (entry) => {
          const about = entry.section === "about";
          return html`<caffold-settings-navigator-item
            ${drawn(this.items.of(entry.section))}
            .entry=${entry}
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
        <h2 class="settings-navigator-title">Settings</h2>
      </header>
      <nav
        ${drawn(this.list)}
        ${this.surfaces.surface({
          id: "sections:scroll",
          clipRoots: () => [this, this.list.value],
        })}
        class="settings-navigator-list"
        aria-label="Settings sections"
      >${groups}</nav>
    `;
  }

  actionHintScope({ scopeId = "settings", ...pull }: ActionHintPull = {}) {
    const own = this.hints.scope({ ...pull, scopeId });
    const list = this.list.value;
    return mergeActionHintScopes(
      own,
      ...ENTRIES.map(({ section }) =>
        this.items.get(section)?.actionHintScope({
          ...pull,
          scopeId,
          clipRoots: [...(pull.clipRoots ?? []), ...(list ? [list] : [])],
        }),
      ),
    );
  }

  scrollSurfaceScope({
    scopeId = "settings",
    label = "Settings sections",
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
