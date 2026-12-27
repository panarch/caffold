import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { BotDestination, Workspace } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message, messageParts } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import type {
  CaffoldComposer,
  ComposerSubmission,
  ComposerSubmitDetail,
} from "../../components/(conversation)/composer.js";
import "../../components/(conversation)/composer.js";
import { copy } from "./page.locale.js";

import clippedName from "../../component-styles/clipped-name.css.js";
import styles from "./page.css.js";

@customElement("caffold-bot-new")
export class CaffoldBotNew extends CaffoldElement {
  static override styles = [scopedStyle(clippedName, ".path"), styles];

  private readonly surfaces = new ScrollSurfaces(this);
  private readonly hints = new ActionHints(this);
  private readonly input = new DrawnRef<CaffoldComposer>(this);
  private readonly toggle = new DrawnRef<HTMLButtonElement>(this);
  private readonly pencil = new DrawnRef<HTMLButtonElement>(this);
  private readonly nameInput = new DrawnRef<HTMLInputElement>(this);
  private readonly options = new DrawnRefs<HTMLButtonElement>(this);

  private pending = false;
  private error: Error | null = null;

  private groups: Workspace[] | null = null;
  private choice?: string;
  private field: "closed" | "browsing" | "editing" = "closed";
  private draft?: string;
  private previousName?: string;

  @property({ attribute: false }) accessor workspace: Workspace | null = null;
  @property({ attribute: false }) accessor disabled = false;

  create?: (
    submission: ComposerSubmission,
    destination: BotDestination,
  ) => Promise<void>;

  // Only opening New Bot sets the default. Live updates keep the choice
  // and an unfinished name, even if another workspace moves to the top.
  choose(groups: Workspace[] | null, selection?: string) {
    this.groups = groups;
    this.choice = selection ?? groups?.[0]?.workspaceId;
    this.draft = undefined;
    this.setField("closed");
  }

  updateGroups(groups: Workspace[]) {
    if (!this.groups && !this.choice) this.choice = groups[0]?.workspaceId;
    this.groups = groups;

    if (!groups.length && this.field === "browsing") this.setField("closed");
    this.requestUpdate();
  }

  protected override updated() {
    if (this.hidden && !this.workspace) return;
    this.input.value?.setContext({
      mode: "create",
      className: "task-new-form",
      cwd: "",
      placeholder: copy.prompt,
      ariaLabel: copy.prompt,
      submitLabel: copy.newBot,
      cancel: false,
      disabled:
        this.disabled || (!this.workspace && (!this.groups || this.missing)),
      requestError: this.error ?? "",
    });
  }

  deactivate() {
    this.setField("closed");
    this.input.value?.endEditingLifetime();
  }

  ownsEditingEscape(element: Element | null) {
    return this.field === "editing" && element === this.nameInput.value;
  }

  actionHintScope() {
    return mergeActionHintScopes(
      this.hints.scope({ scopeId: "workspace-chooser", clipRoots: [this] }),
      this.input.value?.actionHintScope({
        scopeId: "new-bot",
        clipRoots: [this],
      }),
    );
  }

  keyboardNavigationContexts() {
    return (
      this.input.value?.keyboardNavigationContexts({ scopeId: "new-bot" }) ?? []
    );
  }

  scrollSurfaceScope() {
    return this.surfaces.scope({
      scopeId: "new-bot",
      label: message(copy.newBot),
    });
  }

  override render() {
    return html`
      ${
        this.workspace
          ? nothing
          : html`<header class="bot-new-header">
        <h2>${message(copy.newBot)}</h2>
      </header>`
      }
      <section class="bot-new-workspace" ${this.surfaces.surface({ id: "new-bot", clipRoots: () => [this] })}>
        <div class="bot-create">
          ${this.chooser()}
          <caffold-composer
            ${drawn(this.input)}
            @caffold:composer-submit=${this.submit}
          ></caffold-composer>
        </div>
        <section class="bot-examples">
          <h3>${message(copy.examples)}</h3>
          <p>${messageParts(copy.reviewTasks, {
            tasks: html`<strong>${message(copy.tasks)}</strong>`,
          })}</p>
          <p>${messageParts(copy.organizeBoard, {
            board: html`<strong>${message(copy.board)}</strong>`,
          })}</p>
          <p>${messageParts(copy.checkUpdates, {
            when: html`<strong>${message(copy.everyMonday)}</strong>`,
          })}</p>
        </section>
      </section>`;
  }

  private get selected() {
    return this.groups?.find((group) => group.workspaceId === this.choice);
  }

  private get missing() {
    return Boolean(this.choice && !this.selected);
  }

  private get newName() {
    return this.draft ?? message(copy.workspaceMine);
  }

  private chooser() {
    const label = message(copy.workspace);
    if (this.workspace) {
      const { name } = this.workspace;
      return html`<p class="chooser choice fixed">
        ${inlineIcon("PanelsTopLeft", "", "glyph")}
        <bdi class="path" title=${name}>${name}</bdi>
      </p>`;
    }

    const name = this.choice ? (this.selected?.name ?? "") : this.newName;
    return html`
      <section class="chooser">
        <span>${label}</span>
        <p>${message(copy.workspaceShared)}</p>
        <div
          class="frame"
          data-mode=${this.field}
          @focusout=${this.leaveField}
          @keydown=${this.fieldKey}
        >
          ${this.fieldBox(label, name)}
          ${this.field === "browsing" ? this.workspaceList() : nothing}
        </div>
      </section>
    `;
  }

  // As in New Task, the pencil edits in place. Here only an unsaved
  // workspace can be named, and only an existing list can be opened.
  private fieldBox(label: string, name: string) {
    const editing = this.field === "editing";
    const expanded = this.field === "browsing";
    const browse = Boolean(this.groups?.length);
    const locked = this.pending || this.disabled || !this.groups;
    const edit = message(copy.workspaceRename);

    return html`
      <div class="choice" @click=${this.toggleField}>
        <span class="workspace-icon" aria-hidden="true">
          ${inlineIcon("PanelsTopLeft", "", "glyph")}
        </span>
        <button
          ${drawn(this.toggle)}
          ${this.hints.button({
            id: "workspace:toggle",
            label,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            when: browse,
          })}
          class="toggle" type="button" aria-label=${label} title=${name}
          aria-expanded=${browse ? String(expanded) : nothing}
          aria-describedby="workspace-name"
          ?disabled=${locked || !browse} ?hidden=${editing}
        ><bdi id="workspace-name" class="path">${name}</bdi></button>
        <input
          ${drawn(this.nameInput)}
          class="input" type="text" dir="auto" autocomplete="off"
          aria-label=${label} ?disabled=${locked} ?hidden=${!editing}
          .value=${live(name)} @input=${this.changeName}
        >
        <button
          ${drawn(this.pencil)}
          ${this.hints.button({ id: "workspace:edit", label: edit, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
          class="edit" type="button" aria-label=${edit} title=${edit}
          aria-pressed=${String(editing)} ?disabled=${locked} ?hidden=${Boolean(this.choice)}
          @pointerdown=${this.keepFocus} @click=${this.editName}
        >${inlineIcon("Pencil", "", "glyph")}</button>
        <span class="chevron" aria-hidden="true" ?hidden=${!browse}>
          ${inlineIcon(expanded ? "ChevronUp" : "ChevronDown", "", "chevron-glyph")}
        </span>
      </div>
    `;
  }

  // File tree rows in workspace order, independent of the file sort setting.
  private workspaceList() {
    return html`
      <div class="panel">
        <div
          class="choices"
          ${this.surfaces.surface({ id: "workspaces", clipRoots: () => [this] })}
          @pointerdown=${this.keepFocus}
        >
          <ol>
            ${repeat(
              this.groups ?? [],
              (group) => group.workspaceId,
              (group) => this.option(group.workspaceId, group.name),
            )}
            ${this.option("", message(copy.workspaceAdd))}
          </ol>
        </div>
      </div>
    `;
  }

  private option(id: string, name: string) {
    return html`
      <li>
        <button
          ${drawn(this.options.of(id))}
          ${this.hints.button({ id: `choose:${id}`, label: name, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
          class="option" type="button" aria-current=${String(id === this.choice)}
          @click=${() => this.selectWorkspace(id)}
        >
          <span class="node">
            <span class="node-icon">
              ${inlineIcon(id ? "PanelsTopLeft" : "Plus", "", "node-glyph")}
            </span>
            <bdi>${name}</bdi>
          </span>
        </button>
      </li>
    `;
  }

  private setField(field: "closed" | "browsing" | "editing", focus = false) {
    if (field === "editing") this.previousName = this.draft;
    this.field = field;
    this.requestUpdate();
    if (!focus) return;

    this.performUpdate();
    if (field === "editing") {
      this.nameInput.value?.focus({ preventScroll: true });
      this.nameInput.value?.select();
    } else if (this.groups?.length) {
      this.toggle.value?.focus({ preventScroll: true });
    } else {
      this.pencil.value?.focus({ preventScroll: true });
    }
  }

  private toggleField(event: MouseEvent) {
    if (this.pending || this.disabled || !this.groups?.length) return;
    if (event.target === this.nameInput.value) return;
    this.setField(this.field === "browsing" ? "closed" : "browsing", true);
  }

  private selectWorkspace(id: string) {
    this.choice = id || undefined;
    this.setField(id ? "closed" : "editing", true);
  }

  private editName(event: MouseEvent) {
    event.stopPropagation();
    this.setField(this.field === "editing" ? "closed" : "editing", true);
  }

  private changeName(event: Event) {
    this.draft = (event.target as HTMLInputElement).value;
  }

  private keepFocus(event: PointerEvent) {
    event.preventDefault();
  }

  private leaveField(event: FocusEvent) {
    const frame = event.currentTarget as HTMLElement;
    if (frame.contains(event.relatedTarget as Node | null)) return;

    // Switching between the name button and the input hides the focused
    // element before focus is handed to its replacement.
    queueMicrotask(() => {
      if (!frame.matches(":focus-within") && this.field !== "closed")
        this.setField("closed");
    });
  }

  private fieldKey(event: KeyboardEvent) {
    if (
      event.isComposing ||
      event.keyCode === 229 ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    )
      return;

    if (event.key === "Escape" && this.field !== "closed") {
      if (this.field === "editing") this.draft = this.previousName;
      this.setField("closed", true);
    } else if (event.key === "Enter" && event.target === this.nameInput.value) {
      this.setField("closed", true);
    } else if (
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      this.field !== "editing" &&
      this.groups?.length
    ) {
      const ids = [...this.groups.map((group) => group.workspaceId), ""];
      const index = ids.findIndex(
        (id) => this.options.get(id) === event.target,
      );
      const step = event.key === "ArrowUp" ? -1 : 1;
      if (this.field === "closed") this.setField("browsing", true);
      const next = Math.max(0, Math.min(ids.length - 1, index + step));
      this.options.get(ids[next])?.focus();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  private async submit(event: CustomEvent<ComposerSubmitDetail>) {
    event.stopPropagation();
    const composer = this.input.value;
    const { submissionId } = event.detail;
    const submission = composer?.submissionSnapshot(submissionId);
    if (!this.create || !composer || !submission || this.pending) return;

    this.setField("closed");
    this.pending = true;
    this.error = null;
    try {
      const workspaceId = this.workspace?.workspaceId ?? this.choice;
      if (
        !this.workspace &&
        (!this.groups || this.missing || (!workspaceId && !this.newName.trim()))
      ) {
        throw new Error(message(copy.workspaceRename));
      }

      await this.create(
        submission,
        workspaceId ? { workspaceId } : { workspaceName: this.newName },
      );

      composer.takeSubmission(submissionId);
      composer.endEditingLifetime();
    } catch (error) {
      this.error = error as Error;
      composer.resolveSubmission(submissionId, {
        status: "rejected",
        error: this.error,
      });
    } finally {
      this.pending = false;
      this.requestUpdate();
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-bot-new": CaffoldBotNew;
  }
}
