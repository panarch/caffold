import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { type LocalizedText, message } from "#app/localization.js";
import {
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  ScrollSurfaces,
} from "#app/scroll-scope.js";
import {
  FILE_SORT_MODES,
  FILE_TREE_DIRECTIONS,
  getSettings,
  type Settings,
  type SettingsChangeDetail,
  setFileSortMode,
  setFileTreeDirection,
} from "#app/settings.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import type { CaffoldFileTree, FileTreeModel } from "#components/file-tree.js";
import "#components/file-tree.js";
import { copy } from "./page.locale.js";

import styles from "./page.css.js";

const SORT_OPTIONS = [
  {
    value: FILE_SORT_MODES.FOLDERS_FIRST,
    label: copy.foldersFirst,
    description: copy.showFoldersBeforeFilesAndOtherEntries,
  },
  {
    value: FILE_SORT_MODES.NAME,
    label: copy.allEntriesByName,
    description: copy.mixFoldersFilesAndOtherEntriesUsingTheirNames,
  },
];

const DIRECTION_OPTIONS = [
  { value: FILE_TREE_DIRECTIONS.LTR, label: copy.leftToRight },
  { value: FILE_TREE_DIRECTIONS.RTL, label: copy.rightToLeft },
];

const PREVIEW: FileTreeModel = {
  entityKey: "settings-files-preview",
  nodes: [
    {
      key: "src",
      kind: "directory",
      name: "src",
      expandedByDefault: true,
      children: [
        {
          key: "src/task-detail.locale.ts",
          kind: "file",
          name: "task-detail.locale.ts",
          ariaLabel: "task-detail.locale.ts",
        },
        {
          key: "src/task-detail.ts",
          kind: "file",
          name: "task-detail.ts",
          ariaLabel: "task-detail.ts",
        },
      ],
    },
    {
      key: "a.config.ts",
      kind: "file",
      name: "a.config.ts",
      ariaLabel: "a.config.ts",
    },
  ],
};

@customElement("caffold-settings-files-page")
export class CaffoldSettingsFilesPage extends CaffoldElement {
  @state()
  private accessor settings: Settings = getSettings();

  static override styles = styles;

  private readonly settingsChanged = (
    event: CustomEvent<SettingsChangeDetail>,
  ) => {
    this.settings = event.detail?.settings ?? getSettings();
  };
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly preview = new DrawnRef<CaffoldFileTree>(this);
  private readonly optionLabels = new DrawnRefs<HTMLLabelElement>(this);

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:settings-change", this.settingsChanged);
    this.settings = getSettings();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:settings-change", this.settingsChanged);
  }

  prepareRoute() {
    this.settings = getSettings();
  }

  override render() {
    return html`
      <div
        ${drawn(this.scrollport)}
        ${this.surfaces.surface({
          id: "scroll",
          clipRoots: () => [this, this.scrollport.value],
        })}
        class="settings-files-scroll"
      >
        <section class="settings-files-section">
          <header>
            <p>${message(copy.codeFileTreeSettings)}</p>
          </header>
          ${this.renderRadioGroup(
            "sort",
            copy.fileTreeOrdering,
            SORT_OPTIONS,
            this.settings.fileSortMode,
            setFileSortMode,
          )}
          ${this.renderRadioGroup(
            "direction",
            copy.fileTreeDirection,
            DIRECTION_OPTIONS,
            this.settings.fileTreeDirection,
            setFileTreeDirection,
          )}
          <section aria-labelledby="settings-files-preview-title">
            <h2 id="settings-files-preview-title" class="settings-files-group-title">
              ${message(copy.fileTreePreview)}
            </h2>
            <caffold-file-tree
              ${drawn(this.preview)}
              class="settings-files-preview"
              use-direction-setting
            ></caffold-file-tree>
          </section>
        </section>
      </div>
    `;
  }

  override firstUpdated() {
    this.preview.value?.setModel(PREVIEW);
  }

  actionHintScope({
    scopeId = "settings:files",
    ...pull
  }: ActionHintPull = {}) {
    return mergeActionHintScopes(
      this.hints.scope({ ...pull, scopeId }),
      this.preview.value?.actionHintScope({
        ...pull,
        scopeId: `${scopeId}:preview`,
        clipRoots: this.previewClipRoots(pull.clipRoots),
      }),
    );
  }

  scrollSurfaceScope({
    scopeId = "settings:files",
    label = message(copy.fileSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return mergeScrollSurfaceScopes(
      this.surfaces.scope({ ...pull, scopeId, label }),
      this.preview.value?.scrollSurfaceScope({
        ...pull,
        scopeId: `${scopeId}:preview`,
        label: message(copy.fileTreePreview),
        clipRoots: this.previewClipRoots(pull.clipRoots),
      }),
    );
  }

  private renderRadioGroup<Value extends string>(
    group: "sort" | "direction",
    title: LocalizedText,
    options: readonly {
      value: Value;
      label: LocalizedText;
      description?: LocalizedText;
    }[],
    selected: Value,
    select: (value: Value) => void,
  ) {
    return html`
      <fieldset class="settings-files-options">
        <legend class="settings-files-group-title">${message(title)}</legend>
        ${options.map((option) => {
          const key = `${group}:${option.value}`;
          const label = message(option.label);
          return html`
            <label ${drawn(this.optionLabels.of(key))}>
              <input
                ${this.hints.radio({
                  id: key,
                  label:
                    group === "sort"
                      ? message(copy.useLabelOrdering, { label })
                      : label,
                  action: ACTION_HINT_ACTION.CONTROL_RADIO_SELECT,
                  when: option.value !== selected,
                  anchor: () => this.optionLabels.get(key),
                })}
                type="radio"
                name=${`settings-file-${group}`}
                value=${option.value}
                .checked=${option.value === selected}
                @change=${() => select(option.value)}
              >
              <span class="settings-files-option-copy">
                <strong>${label}</strong>
                ${
                  option.description
                    ? html`<span>${message(option.description)}</span>`
                    : nothing
                }
              </span>
            </label>
          `;
        })}
      </fieldset>
    `;
  }

  private previewClipRoots(outer: Element[] = []) {
    const scrollport = this.scrollport.value;
    return scrollport ? [scrollport, ...outer] : outer;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-files-page": CaffoldSettingsFilesPage;
  }
}
