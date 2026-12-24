import { html, nothing, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { message as translate } from "#app/localization.js";
import {
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  ScrollSurfaces,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import type {
  CaffoldFileTree,
  FileTreeSelectDetail,
} from "#components/file-tree.js";
import { inlineIcon } from "#components/icons.js";
import { copy } from "./navigator.locale.js";
import "#components/loading-text.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import type { FileTreeLoadChildrenDetail } from "#components/file-tree.js";
import "../../components/conversation-switcher-button.js";
import type { CaffoldConversationSwitcherButton } from "../../components/conversation-switcher-button.js";
import "../../components/server-mark.js";
import type { NotesPicker } from "../layout/selection.js";
import { moveIntoPane } from "../move-into-pane.js";
import {
  directoryIdFromKey,
  type NotesLevels,
  noteIdOf,
  noteKey,
  notesTreeNodes,
} from "../tree.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./navigator.css.js";

export const NOTES_NAVIGATOR_INTENT_EVENT = "caffold:notes-navigator-intent";

export type NotesNavigatorIntent =
  | { type: "open-note"; noteId: string }
  | { type: "load-directory"; directoryId: string }
  | { type: "retry" | "cancel" | "close" };

// What the Notes workspace shows in the tree: what was read, the open Note,
// and whether a person is choosing a Note for one pane.
export interface NotesNavigatorSnapshot {
  levels: NotesLevels;
  selectedNoteId: string;
  picker: NotesPicker;
  companion: boolean;
  disabledNoteId: string;
  // The directories that hold the open Note.
  reveal: { noteId: string; keys: string[] };
  linkNavigation?: symbol;
}

const LOADING_MESSAGE = copy.loadingNotes;
const EMPTY_MESSAGE = copy.noNotesYetAskAgentInTaskSaveOne;
const ICON = "notes-picker-icon";

// The Notes tree in the workspace's navigation pane. The Notes workspace owns
// what is read and which Note is open; this shows that snapshot and says which
// Note a person picked and which directory they opened.
@customElement("caffold-notes-navigator")
export class CaffoldNotesNavigator extends CaffoldElement {
  @property({ attribute: false })
  accessor snapshot: NotesNavigatorSnapshot = {
    levels: new Map(),
    selectedNoteId: "",
    picker: "",
    companion: false,
    disabledNoteId: "",
    reveal: { noteId: "", keys: [] },
  };

  static override styles = [
    scopedStyle(buttonStyle, ".notes-navigator-retry"),
    scopedStyle(actionIcon, ".notes-navigator-retry-icon"),
    scopedStyle(compactIconButton, ".notes-picker-back"),
    scopedStyle(compactIconButton, ".notes-picker-close"),
    styles,
  ];

  private revealSignature = "";
  private pendingRevealKeys: string[] = [];
  private linkNavigation: symbol | undefined;
  private pendingLinkedNote = "";

  private readonly hints = new ActionHints(this, {
    clipRoots: () => [this],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly switcher = new DrawnRef<CaffoldConversationSwitcherButton>(
    this,
  );
  private readonly tree = new DrawnRef<CaffoldFileTree>(this);

  constructor() {
    super();
    this.addEventListener("keydown", (event) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        !this.snapshot.picker
      ) {
        return;
      }
      // A listener on the host sees the host as the target.
      const [target] = event.composedPath();
      if (
        target instanceof Element &&
        target.closest("input, textarea, [contenteditable]")
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this.dispatchIntent({ type: "cancel" });
    });
  }

  override render() {
    const { levels, picker, companion } = this.snapshot;
    const top = levels.get("");
    const listing = top?.listing ?? null;
    const isEmpty =
      Boolean(listing) &&
      listing?.directories.length === 0 &&
      listing.notes.length === 0;
    const statusMessage =
      top?.state === "failed"
        ? top.message
        : !listing
          ? translate(LOADING_MESSAGE)
          : isEmpty
            ? translate(EMPTY_MESSAGE)
            : "";
    const message =
      statusMessage === translate(LOADING_MESSAGE)
        ? html`<caffold-loading-text>${statusMessage}</caffold-loading-text>`
        : statusMessage;
    const cancelIcon = inlineIcon(
      "ArrowLeft",
      translate(copy.cancelNoteSelection),
      ICON,
    );
    const closeIcon = inlineIcon("X", translate(copy.closeSideBySide), ICON);

    return html`
      <header class="notes-navigator-header">
        <caffold-server-mark></caffold-server-mark>
        <h2 class="notes-navigator-title" ?hidden=${Boolean(picker)}>${translate(copy.notes)}</h2>
        <button
          ${this.hints.button({
            id: "cancel",
            label: translate(copy.cancelNoteSelection),
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          type="button"
          class="notes-picker-back"
          data-picker-action="cancel"
          aria-label=${translate(copy.cancelNoteSelection)}
          title=${translate(copy.returnOpenNote)}
          ?hidden=${!picker}
          @click=${this.pickerAction}
        >${cancelIcon}</button>
        <h2 class="notes-picker-title" ?hidden=${!picker}>${
          companion
            ? translate(copy.chooseNoteReadAlongside)
            : translate(copy.chooseAnotherNote)
        }</h2>
        <button
          ${this.hints.button({
            id: "close",
            label: translate(copy.closeSideBySide),
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          type="button"
          class="notes-picker-close"
          data-picker-action="close"
          aria-label=${translate(copy.closeSideBySide)}
          title=${translate(copy.closeSideBySide)}
          ?hidden=${picker !== "secondary" || companion}
          @click=${this.pickerAction}
        >${closeIcon}</button>
        ${
          picker
            ? nothing
            : html`<caffold-conversation-switcher-button
                ${drawn(this.switcher)}
              ></caffold-conversation-switcher-button>`
        }
      </header>
      <div
        class="notes-navigator-status"
        data-state=${top?.state === "failed" ? "failed" : "info"}
        ?hidden=${!statusMessage}
      >
        <p class="notes-navigator-message">${message}</p>
        <button
          ${this.hints.button({
            id: "retry",
            label: translate(copy.retryLoadingNotes),
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          class="notes-navigator-retry"
          type="button"
          data-action="retry-notes"
          ?hidden=${top?.state !== "failed"}
          @click=${this.retry}
        >${inlineIcon("RefreshCw", "", "notes-navigator-retry-icon")}${translate(copy.retry)}</button>
      </div>
      <caffold-file-tree
        ${drawn(this.tree)}
        file-sort-mode="folders-first"
        ?hidden=${!listing || isEmpty}
        @caffold:file-tree-select=${this.openNote}
        @caffold:file-tree-load-children=${this.loadDirectory}
      ></caffold-file-tree>
    `;
  }

  override updated(changed: PropertyValues<this>) {
    if (!changed.has("snapshot")) {
      return;
    }
    const { levels, selectedNoteId, picker, disabledNoteId, linkNavigation } =
      this.snapshot;
    if (this.linkNavigation !== linkNavigation) {
      this.linkNavigation = linkNavigation;
      this.pendingLinkedNote = linkNavigation ? selectedNoteId : "";
      this.fileTree.cancelRequestedReveal();
    }
    if (picker && linkNavigation) {
      this.pendingLinkedNote = "";
      this.fileTree.cancelRequestedReveal();
    }

    if (this.dataset.picker !== picker) {
      this.dataset.picker = picker;
    }

    if (!levels.get("")?.listing) {
      return;
    }
    this.fileTree.setModel({
      entityKey: "notes",
      nodes: notesTreeNodes(levels, { disabledNoteId }),
      selectedKey: selectedNoteId ? noteKey(selectedNoteId) : "",
      expandNewDirectories: false,
    });
    this.revealOpenNote();
    if (
      this.pendingLinkedNote &&
      this.fileTree.requestRevealKey(noteKey(this.pendingLinkedNote))
    ) {
      this.pendingLinkedNote = "";
    }
  }

  actionHintScope({ scopeId = "notes", ...pull }: ActionHintPull = {}) {
    const own = this.hints.scope({ ...pull, scopeId });
    return mergeActionHintScopes(
      own,
      this.switcher.value?.actionHintScope({
        scopeId,
        clipRoots: [this, ...(pull.clipRoots ?? [])],
      }),
      this.fileTree.actionHintScope({
        scopeId: `${scopeId}:tree`,
        actions: {
          file: ACTION_HINT_ACTION.NOTE_OPEN,
          disclosure: ACTION_HINT_ACTION.DISCLOSURE_TOGGLE,
        },
        clipRoots: [this, ...(pull.clipRoots ?? [])],
      }),
    );
  }

  scrollSurfaceScope({ scopeId = "notes", ...pull }: ScrollSurfacePull = {}) {
    const own = this.surfaces.scope({ ...pull, scopeId });
    return mergeScrollSurfaceScopes(
      own,
      this.fileTree.scrollSurfaceScope({
        scopeId: `${scopeId}:tree`,
        label: translate(copy.notes),
        clipRoots: [this, ...(pull.clipRoots ?? [])],
      }),
    );
  }

  scrollToTop() {
    this.fileTree.scrollToTop();
  }

  // The snapshot that opens the picker reaches the tree when this draws it.
  async focusPicker() {
    await this.updateComplete;
    this.fileTree.focusFirstEntry();
  }

  // Moves the tree into another pane and keeps where it was scrolled.
  place(parent: ParentNode, before: Element | null = null) {
    moveIntoPane(this, parent, before, () => this.fileTree.scroller());
  }

  // Opens each directory that holds the open Note once its row exists. Each is
  // opened once, so a person closing it afterwards keeps it closed.
  private revealOpenNote() {
    const { reveal } = this.snapshot;
    const signature = [reveal.noteId, ...reveal.keys].join("\n");
    if (signature !== this.revealSignature) {
      this.revealSignature = signature;
      this.pendingRevealKeys = [...reveal.keys];
    }

    const fileTree = this.fileTree;
    const arrived = this.pendingRevealKeys.filter((key) =>
      fileTree.hasKey(key),
    );
    if (arrived.length === 0) {
      return;
    }
    fileTree.expandKeys(arrived);
    this.pendingRevealKeys = this.pendingRevealKeys.filter(
      (key) => !arrived.includes(key),
    );
  }

  private openNote(event: CustomEvent<FileTreeSelectDetail>) {
    event.stopPropagation();
    const noteId = noteIdOf(event.detail?.node);
    if (noteId) {
      this.dispatchIntent({ type: "open-note", noteId });
    }
  }

  private loadDirectory(event: CustomEvent<FileTreeLoadChildrenDetail>) {
    event.stopPropagation();
    const directoryId = directoryIdFromKey(event.detail?.key);
    if (directoryId) {
      this.dispatchIntent({ type: "load-directory", directoryId });
    }
  }

  private retry() {
    this.dispatchIntent({ type: "retry" });
  }

  private pickerAction(event: Event) {
    const control = event.currentTarget as HTMLElement;
    this.dispatchIntent({
      type: control.dataset.pickerAction as "cancel" | "close",
    });
  }

  private dispatchIntent(detail: NotesNavigatorIntent) {
    this.dispatchEvent(
      new CustomEvent<NotesNavigatorIntent>(NOTES_NAVIGATOR_INTENT_EVENT, {
        bubbles: true,
        detail,
      }),
    );
  }

  private get fileTree() {
    return this.tree.value as CaffoldFileTree;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-notes-navigator": CaffoldNotesNavigator;
  }

  interface HTMLElementEventMap {
    [NOTES_NAVIGATOR_INTENT_EVENT]: CustomEvent<NotesNavigatorIntent>;
  }
}
