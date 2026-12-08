import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  hostTypefaceOutcome,
  retryHostTypefaces,
  TYPEFACE_CHANGE_EVENT,
  type TypefacePreset,
  type TypefaceRole,
} from "#app/fonts.js";
import { directionalValue, message as translate } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import {
  CODE_TYPEFACE_PRESETS,
  DEFAULT_TYPEFACE_SETTINGS,
  getSettings,
  type Settings,
  type SettingsChangeDetail,
  setCodeTypefacePreset,
  setUiTypefacePreset,
  UI_TYPEFACE_PRESETS,
} from "#app/settings.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy } from "./page.locale.js";
import "#components/select.js";
import "../components/alert.js";
import "../components/note.js";
import {
  type FontRole,
  FontSettingsLifecycle,
  type FontSettingsSnapshot,
  type HostFonts,
  type PresetFont,
  type UploadedFont,
} from "./lifecycle.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./page.css.js";

type TypefaceSetting = "uiTypefacePreset" | "codeTypefacePreset";

// Each choice this browser makes: its setting, which built-in fonts it offers,
// what draws when its font cannot, and the words the page uses for it.
const CHOICES: Readonly<
  Record<
    TypefaceRole,
    {
      setting: TypefaceSetting;
      fontRole: FontRole;
      label: string;
      description: string;
      builtIns: Readonly<Record<string, TypefacePreset>>;
      fallback: string;
      drawnText: string;
      apply: (value: string) => unknown;
    }
  >
> = Object.freeze({
  ui: Object.freeze({
    setting: "uiTypefacePreset",
    fontRole: "interface",
    get label() {
      return translate(copy.interfaceFont);
    },
    get description() {
      return translate(copy.interfaceTextAndConversations);
    },
    builtIns: UI_TYPEFACE_PRESETS,
    fallback: "Geist Sans",
    get drawnText() {
      return translate(copy.interface);
    },
    apply: setUiTypefacePreset,
  }),
  code: Object.freeze({
    setting: "codeTypefacePreset",
    fontRole: "code",
    get label() {
      return translate(copy.codeFont);
    },
    get description() {
      return translate(copy.codeDiffsTerminalsAndCommandOutput);
    },
    builtIns: CODE_TYPEFACE_PRESETS,
    fallback: "GeistMono Nerd Font",
    get drawnText() {
      return translate(copy.codeText);
    },
    apply: setCodeTypefacePreset,
  }),
});
const ROLES = Object.keys(CHOICES) as TypefaceRole[];
const SYSTEM_FONTS = new Set(["system", "system-mono"]);
const ROLE_LABELS: Readonly<Record<FontRole, string>> = Object.freeze({
  get interface() {
    return translate(copy.interface2);
  },
  get code() {
    return translate(copy.code);
  },
});
const UPLOAD_TYPES = ".ttf,.otf,font/ttf,font/otf";
// A static font's missing face, named with its weight where it is described.
const MISSING_FACES = Object.freeze({
  bold: Object.freeze({
    get file() {
      return translate(copy.bold700File);
    },
    get add() {
      return translate(copy.addBoldFile);
    },
  }),
  regular: Object.freeze({
    get file() {
      return translate(copy.regular400File);
    },
    get add() {
      return translate(copy.addRegularFile);
    },
  }),
});
const PRESET_ACTIONS = {
  absent: "Download",
  failed: "Download",
  downloading: "Cancel",
  present: "Delete",
} as const;

@customElement("caffold-settings-fonts-page")
export class CaffoldSettingsFontsPage extends CaffoldElement {
  @state()
  private accessor snapshot: FontSettingsSnapshot = {
    fonts: null,
    fresh: false,
    busy: false,
    uploading: false,
    retry: false,
    message: "",
    rejected: [],
  };

  @state()
  private accessor settings: Settings = getSettings();

  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    scopedStyle(compactIconButton, ".settings-fonts-reset"),
    styles,
  ];

  private active = false;
  private readonly lifecycle = new FontSettingsLifecycle({
    onChange: (snapshot) => {
      this.snapshot = snapshot;
      if (snapshot.fonts) {
        // The fonts the host can serve now, for a choice that was waiting.
        retryHostTypefaces(
          new Set([
            ...snapshot.fonts.presets
              .filter((preset) => preset.state === "present")
              .map((preset) => preset.id),
            ...snapshot.fonts.uploads
              .filter((font) => font.missing === null)
              .map((font) => font.id),
          ]),
        );
      }
    },
  });
  private readonly settingsChanged = (
    event: CustomEvent<SettingsChangeDetail>,
  ) => {
    this.settings = event.detail?.settings ?? getSettings();
  };
  private readonly typefaceChanged = () => this.requestUpdate();
  private readonly iconsReady = () => this.requestUpdate();
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly selects = new DrawnRefs<HTMLSelectElement>(this);
  private readonly fileInput = new DrawnRef<HTMLInputElement>(this);

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:settings-change", this.settingsChanged);
    window.addEventListener(TYPEFACE_CHANGE_EVENT, this.typefaceChanged);
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    this.settings = getSettings();
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:settings-change", this.settingsChanged);
    window.removeEventListener(TYPEFACE_CHANGE_EVENT, this.typefaceChanged);
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
    this.deactivate();
  }

  activate() {
    if (this.active) return;
    this.active = true;
    this.lifecycle.activate();
  }

  deactivate() {
    this.active = false;
    this.lifecycle.deactivate();
  }

  prepareRoute() {
    this.settings = getSettings();
  }

  override render() {
    const { fonts, busy, fresh, uploading, retry, message, rejected } =
      this.snapshot;
    const presets = fonts?.presets ?? [];
    const uploads = fonts?.uploads ?? [];
    const downloadedBytes = presets
      .filter((preset) => preset.state === "present")
      .reduce((total, preset) => total + preset.bytes, 0);
    const uploadedBytes = uploads.reduce(
      (total, font) => total + font.bytes,
      0,
    );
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
            <p>
              ${translate(copy.chooseFontsBrowserUsesGeistBuiltInOtherFonts)}
            </p>
            <button
              ${this.hints.button({
                id: "refresh",
                label: translate(copy.retryLoadingFonts),
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              type="button"
              class="settings-button settings-fonts-button"
              data-action="refresh"
              ?hidden=${!retry}
              @click=${() => void this.lifecycle.refresh()}
            >${inlineIcon("RefreshCw", "", "settings-button-icon")}${translate(copy.retry)}</button>
          </header>
          <caffold-settings-alert
            class="settings-fonts-message"
            ?hidden=${!message}
          >${message}</caffold-settings-alert>
          <section aria-labelledby="settings-fonts-browser-title">
            <h3 id="settings-fonts-browser-title">${translate(copy.browser)}</h3>
            <p class="settings-fonts-guide">
              ${translate(copy.eachMenuListsBuiltInFontsAndFontsOn)}
            </p>
            <ul class="settings-fonts-list">
              ${ROLES.map((role) => {
                const choice = CHOICES[role];
                const id = `settings-fonts-${role}`;
                const selected = this.settings[choice.setting];
                const name = fontName(selected, choice.builtIns, fonts);
                const lowerLabel = choice.label.toLowerCase();
                const isDefault =
                  selected === DEFAULT_TYPEFACE_SETTINGS[choice.setting];
                const builtInList = Object.values(choice.builtIns);
                const downloaded = presets.filter(
                  (preset) =>
                    preset.role === choice.fontRole &&
                    preset.state === "present",
                );
                const uploaded = uploads.filter(
                  (font) =>
                    font.roles.includes(choice.fontRole) &&
                    font.missing === null,
                );
                const plain = [
                  ...builtInList.filter(
                    (font) => !font.nerdFont && !SYSTEM_FONTS.has(font.id),
                  ),
                  ...downloaded.filter((preset) => !preset.nerdFont),
                  ...builtInList.filter((font) => SYSTEM_FONTS.has(font.id)),
                ];
                const nerdFonts = [
                  ...builtInList.filter((font) => font.nerdFont),
                  ...downloaded.filter((preset) => preset.nerdFont),
                ];
                const offered = new Set(
                  [...plain, ...nerdFonts, ...uploaded].map((font) => font.id),
                );
                // What draws instead when the chosen font is not on this
                // host, still needs a file, or this browser cannot read it.
                // Whether the host has it is the host's answer.
                const preset = presets.find((font) => font.id === selected);
                const upload = uploads.find((font) => font.id === selected);
                const instead = translate(copy.soDrawnTextUsesFallback, {
                  drawnText: choice.drawnText,
                  fallback: choice.fallback,
                });
                let notice = "";
                let noticeKind = "";
                if (fonts && !Object.hasOwn(choice.builtIns, selected)) {
                  if (preset && preset.state !== "present") {
                    noticeKind = "not-on-host";
                    notice = translate(
                      copy.nameIsnTOnHostInsteadUntilItDownloaded,
                      { name: directionalValue(name), instead },
                    );
                  } else if (upload?.missing) {
                    noticeKind = "missing-file";
                    notice = translate(copy.nameNeedsFileInstead, {
                      name: directionalValue(name),
                      file: MISSING_FACES[upload.missing].file,
                      instead,
                    });
                  } else if (!preset && !upload) {
                    noticeKind = "not-on-host";
                    notice = translate(copy.chosenFontIsnTOnHostInstead, {
                      instead,
                    });
                  } else if (hostTypefaceOutcome(role) === "unreadable") {
                    noticeKind = "unreadable";
                    notice = translate(copy.browserCanTReadNameInstead, {
                      name: directionalValue(name),
                      instead,
                    });
                  }
                }
                const noticeDownload =
                  noticeKind === "not-on-host" &&
                  preset &&
                  preset.state !== "downloading";
                return html`
                  <li data-typeface-role=${role}>
                    <div class="settings-fonts-choice">
                      <span class="settings-fonts-copy">
                        <label for=${id}>${choice.label}</label>
                        <span id=${`${id}-description`}>${choice.description}</span>
                      </span>
                      <span class="settings-fonts-choice-control">
                        <caffold-select class="settings-fonts-select">
                          <select
                            ${drawn(this.selects.of(choice.setting))}
                            ${this.hints.select({
                              id: `typeface:${choice.setting}`,
                              label: translate(
                                copy.chooseLowerLabelCurrentName,
                                { lowerLabel, name: directionalValue(name) },
                              ),
                              action: ACTION_HINT_ACTION.CONTROL_SELECT_OPEN,
                            })}
                            id=${id}
                            aria-describedby=${`${id}-description`}
                            data-typeface-setting=${choice.setting}
                            @change=${(event: Event) =>
                              choice.apply(
                                (event.target as HTMLSelectElement).value,
                              )}
                          >
                            ${
                              offered.has(selected)
                                ? nothing
                                : option(selected, name)
                            }
                            ${plain.map((font) => option(font.id, fontLabel(font)))}
                            ${
                              nerdFonts.length > 0
                                ? html`<optgroup label="Nerd Fonts">${nerdFonts.map(
                                    (font) => option(font.id, fontLabel(font)),
                                  )}</optgroup>`
                                : nothing
                            }
                            ${
                              uploaded.length > 0
                                ? html`<optgroup label=${translate(copy.uploaded)}>${uploaded.map(
                                    (font) => option(font.id, font.name),
                                  )}</optgroup>`
                                : nothing
                            }
                          </select>
                          
                        </caffold-select>
                        <span class="settings-fonts-reset-slot">
                          <button
                            ${this.hints.button({
                              id: `reset-typeface:${choice.setting}`,
                              label: translate(copy.resetLowerLabel, {
                                lowerLabel,
                              }),
                              action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                            })}
                            type="button"
                            class="settings-fonts-reset"
                            data-action="reset-typeface"
                            data-typeface-setting=${choice.setting}
                            title=${translate(copy.resetLowerLabel, { lowerLabel })}
                            ?disabled=${isDefault}
                            ?hidden=${isDefault}
                            @click=${() =>
                              choice.apply(
                                DEFAULT_TYPEFACE_SETTINGS[choice.setting],
                              )}
                          >
                            ${inlineIcon(
                              "RotateCcw",
                              translate(copy.resetLowerLabel, { lowerLabel }),
                              "settings-button-icon",
                            )}
                          </button>
                        </span>
                      </span>
                    </div>
                    ${
                      notice
                        ? html`
                          <caffold-settings-note class="settings-fonts-notice" data-notice=${noticeKind}>
                            <div class="settings-fonts-notice-content">
                              <span>${notice}</span>
                              ${
                                noticeDownload && preset
                                  ? this.presetButton(
                                      preset,
                                      "Download",
                                      "notice",
                                    )
                                  : nothing
                              }
                            </div>
                          </caffold-settings-note>
                        `
                        : nothing
                    }
                  </li>
                `;
              })}
            </ul>
            <div class="settings-fonts-preview" aria-label=${translate(copy.fontPreview)}>
              <span>Latin · 한글 · 漢字 · ひらがな · カタカナ · 123</span>
              <code>const tree = "├─ src/main.rs";</code>
            </div>
          </section>
          <section aria-labelledby="settings-fonts-presets-title" data-fonts-presets>
            <h3 id="settings-fonts-presets-title">${
              downloadedBytes > 0
                ? translate(copy.availableDownloadSizeOnHost, {
                    size: formatBytes(downloadedBytes),
                  })
                : translate(copy.availableDownload)
            }</h3>
            <p class="settings-fonts-guide">
              ${translate(copy.downloadInstallsFontOnHostFromProjectListedBelow)}
            </p>
            <ul class="settings-fonts-list">
              ${presets.map((preset) => {
                const size = formatBytes(
                  preset.state === "present"
                    ? preset.bytes
                    : preset.downloadBytes,
                );
                const role = ROLE_LABELS[preset.role];
                let detail = [role, size].join(" · ");
                if (preset.state === "downloading") {
                  const percent = Math.floor(
                    (preset.received / preset.downloadBytes) * 100,
                  );
                  detail = [
                    role,
                    translate(copy.downloadingPercentSize, { percent, size }),
                  ].join(" · ");
                } else if (preset.state === "present") {
                  detail = [role, translate(copy.downloaded), size].join(" · ");
                } else if (preset.state === "failed") {
                  detail = [role, preset.error, size].join(" · ");
                }
                return html`
                  <li class="settings-fonts-row" data-preset=${preset.id}>
                    <span class="settings-fonts-copy">
                      <strong>${preset.name}</strong>
                      <span>${detail} · ${preset.source}</span>
                    </span>
                    <span class="settings-fonts-actions">
                      ${this.presetButton(preset, PRESET_ACTIONS[preset.state], "row")}
                    </span>
                  </li>
                `;
              })}
            </ul>
          </section>
          <section
            aria-labelledby="settings-fonts-uploads-title"
            data-fonts-uploads
            @dragover=${(event: DragEvent) => {
              if (event.dataTransfer?.types.includes("Files")) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
              }
            }}
            @drop=${(event: DragEvent) => {
              const files = [...(event.dataTransfer?.files ?? [])];
              if (files.length === 0) return;
              event.preventDefault();
              void this.lifecycle.upload(files);
            }}
          >
            <div class="settings-fonts-heading">
              <h3 id="settings-fonts-uploads-title">${
                uploads.length > 0
                  ? translate(copy.uploadedSize, {
                      size: formatBytes(uploadedBytes),
                    })
                  : translate(copy.uploaded)
              }</h3>
              <button
                ${this.hints.button({
                  id: "upload",
                  label: translate(copy.uploadFonts),
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                type="button"
                class="settings-button settings-fonts-button"
                data-action="upload"
                ?disabled=${busy || !fresh}
                @click=${this.chooseFiles}
              >
                ${inlineIcon("Upload", "", "settings-button-icon")}
                <span>${uploading ? translate(copy.uploading) : translate(copy.uploadFonts)}</span>
              </button>
              <input
                ${drawn(this.fileInput)}
                type="file"
                multiple
                hidden
                accept=${UPLOAD_TYPES}
                data-fonts-file-input
                @change=${(event: Event) => {
                  const input = event.currentTarget as HTMLInputElement;
                  const files = [...(input.files ?? [])];
                  input.value = "";
                  void this.lifecycle.upload(files);
                }}
              >
            </div>
            <div class="settings-fonts-guide">
              <p>
                ${translate(copy.tTFOrOTFFilesUp100MBCaffoldReads)}
              </p>
              <ul>
                <li>
                  <strong>${translate(copy.interfaceFont)}</strong>${translate(copy.variableFontCoveringWeights400700)}
                </li>
                <li>
                  <strong>${translate(copy.codeFont)}</strong>${translate(copy.monospacedFontAsOneVariableFileOrRegular400)}
                </li>
              </ul>
              <p>${translate(copy.filesOneFamilyAreKeptTogetherAsOneFont)}</p>
            </div>
            <caffold-settings-alert
              class="settings-fonts-rejected"
              ?hidden=${rejected.length === 0}
            >
              <ul>
                ${rejected.map(
                  (file) =>
                    html`<li><strong>${file.name}</strong> — ${file.reason}</li>`,
                )}
              </ul>
            </caffold-settings-alert>
            <p class="settings-fonts-none" ?hidden=${!fresh || uploads.length > 0}>
              ${translate(copy.none)}
            </p>
            <ul class="settings-fonts-list">
              ${uploads.map((font) => {
                let shape = translate(copy.regularAndBold);
                if (font.variable) {
                  shape = translate(copy.variable);
                } else if (font.missing) {
                  shape = translate(copy.fileNeeded, {
                    file: MISSING_FACES[font.missing].file,
                  });
                }
                const detail = [
                  ...font.roles.map((role) => ROLE_LABELS[role]),
                  shape,
                  formatBytes(font.bytes),
                ].join(" · ");
                return html`
                  <li class="settings-fonts-row" data-upload=${font.id}>
                    <span class="settings-fonts-copy">
                      <strong>${font.name}</strong>
                      <span>${detail}</span>
                    </span>
                    <span class="settings-fonts-actions">
                      ${
                        font.missing
                          ? this.uploadButton(
                              font,
                              MISSING_FACES[font.missing].add,
                              inlineIcon(
                                "FilePlus",
                                "",
                                "settings-button-icon",
                              ),
                              "add-file",
                              this.chooseFiles,
                            )
                          : nothing
                      }
                      ${this.uploadButton(
                        font,
                        translate(copy.delete),
                        inlineIcon("Trash2", "", "settings-button-icon"),
                        "delete-upload",
                        () => void this.lifecycle.removeUpload(font.id),
                      )}
                    </span>
                  </li>
                `;
              })}
            </ul>
          </section>
        </div>
      </div>
    `;
  }

  // A `.value` binding would land before the options it names.
  override updated() {
    for (const role of ROLES) {
      const { setting } = CHOICES[role];
      const select = this.selects.get(setting);
      if (select && select.value !== this.settings[setting]) {
        select.value = this.settings[setting];
      }
    }
  }

  actionHintScope({
    scopeId = "settings:fonts",
    ...pull
  }: ActionHintPull = {}) {
    return this.hints.scope({ ...pull, scopeId });
  }

  scrollSurfaceScope({
    scopeId = "settings:fonts",
    label = translate(copy.fontsSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  private presetButton(
    preset: PresetFont,
    action: "Download" | "Cancel" | "Delete",
    place: "row" | "notice",
  ) {
    const { busy, fresh } = this.snapshot;
    const icon = {
      Download: () => inlineIcon("Download", "", "settings-button-icon"),
      Cancel: () => inlineIcon("X", "", "settings-button-icon"),
      Delete: () => inlineIcon("Trash2", "", "settings-button-icon"),
    }[action]();
    const label = {
      Download: translate(copy.downloadName, {
        name: directionalValue(preset.name),
      }),
      Cancel: translate(copy.cancelDownloadingName, {
        name: directionalValue(preset.name),
      }),
      Delete: translate(copy.deleteName, {
        name: directionalValue(preset.name),
      }),
    }[action];
    return html`
      <button
        ${this.hints.button({
          id: `${action.toLowerCase()}:${place}:${preset.id}`,
          label,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        })}
        type="button"
        class="settings-button settings-fonts-button"
        data-action=${`${action.toLowerCase()}-preset`}
        data-preset=${preset.id}
        aria-label=${label}
        ?disabled=${busy || !fresh}
        @click=${() => {
          if (action === "Download") {
            void this.lifecycle.download(preset.id);
          } else {
            void this.lifecycle.removePreset(preset.id);
          }
        }}
      >
        ${icon}
        <span>${translate({ Download: copy.download, Cancel: copy.cancel, Delete: copy.delete }[action])}</span>
      </button>
    `;
  }

  private uploadButton(
    font: UploadedFont,
    text: string,
    icon: unknown,
    action: string,
    activate: () => void,
  ) {
    const { busy, fresh } = this.snapshot;
    const label = `${text} ${action === "delete-upload" ? font.name : translate(copy.forName, { name: directionalValue(font.name) })}`;
    return html`
      <button
        ${this.hints.button({
          id: `${action}:${font.id}`,
          label,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        })}
        type="button"
        class="settings-button settings-fonts-button"
        data-action=${action}
        data-upload=${font.id}
        aria-label=${label}
        ?disabled=${busy || !fresh}
        @click=${activate}
      >
        ${icon}
        <span>${text}</span>
      </button>
    `;
  }

  private chooseFiles() {
    this.fileInput.value?.click();
  }
}

function option(id: string, label: string) {
  return html`<option value=${id}>${label}</option>`;
}

function fontLabel(font: TypefacePreset | PresetFont) {
  return "label" in font ? font.label : font.name;
}

// A choice the host's list does not name, such as a deleted upload, has no
// name left to show.
function fontName(
  id: string,
  builtIns: Readonly<Record<string, TypefacePreset>>,
  fonts: HostFonts | null,
) {
  return (
    builtIns[id]?.label ??
    fonts?.presets.find((font) => font.id === id)?.name ??
    fonts?.uploads.find((font) => font.id === id)?.name ??
    (fonts ? translate(copy.unavailableFont) : id)
  );
}

function formatBytes(bytes: number) {
  const megabyte = 1024 ** 2;
  return bytes >= megabyte
    ? `${(bytes / megabyte).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-fonts-page": CaffoldSettingsFontsPage;
  }
}
