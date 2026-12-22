import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import type { ComposerSubmission } from "#app/pages/(task-workspace)/components/(conversation)/composer.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./handoff-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import "#app/pages/(task-workspace)/components/(conversation)/turn-options.js";
import type { CaffoldTurnOptions } from "#app/pages/(task-workspace)/components/(conversation)/turn-options.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./handoff-dialog.css.js";

interface Source {
  botId: string;
  targetProvider: string;
}

type State =
  | { phase: "closed" }
  | { phase: "choosing" | "creating"; source: Source; error: Error | null };

/** Closed accepts open, choosing accepts replacement/open or submit, and
 * creating accepts completion/failure. Success and deactivation may close from
 * any phase; user dismissal is held while creating. Request generations reject
 * completion after deactivation, replacement or disconnect. The Bots page opens the new conversation.
 */
@customElement("caffold-bot-handoff-dialog")
export class CaffoldBotHandoffDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".handoff-dialog-button"),
    scopedStyle(actionIcon, ".handoff-dialog-button-icon"),
    styles,
  ];

  private state: State = { phase: "closed" };
  private generation = 0;
  private ready = false;
  create?: (submission: Partial<ComposerSubmission>) => Promise<void>;

  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);
  private readonly options = new DrawnRef<CaffoldTurnOptions>(this);
  private readonly hints = new ActionHints(this);

  async open(source: Source, opener?: HTMLElement | null) {
    if (this.state.phase === "creating") return;
    this.generation += 1;
    this.ready = false;
    this.transition({ phase: "choosing", source, error: null });
    await this.updateComplete;
    if (this.state.phase !== "choosing" || this.state.source !== source) return;
    this.options.value?.reset({
      cwd: "",
      initialSelection: { provider: source.targetProvider },
      placement: "below",
    });
    this.dialog.value?.show({ opener });
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      this.options.value?.actionHintScope(pull),
    );
  }

  keyboardNavigationContexts() {
    const own =
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.actionHintScope(pull),
      }) ?? [];
    return mergeKeyboardNavigationContexts(
      own,
      ...own.map(
        ({ id }) =>
          this.options.value?.keyboardNavigationContexts({ scopeId: id }) ?? [],
      ),
    );
  }

  retainFor(botId: string | undefined) {
    if (this.state.phase !== "closed" && this.state.source.botId !== botId) {
      this.deactivate();
    }
  }

  deactivate() {
    this.generation += 1;
    this.options.value?.hidePopovers();
    this.transition({ phase: "closed" });
    this.dialog.value?.close(undefined, { focusOpener: false });
  }

  override disconnectedCallback() {
    this.deactivate();
    super.disconnectedCallback();
  }

  override render() {
    const state = this.state;
    const pending = state.phase === "creating";
    const source = state.phase !== "closed" ? state.source : null;
    const error = state.phase !== "closed" ? state.error : null;

    return html`<caffold-form-dialog ${drawn(this.dialog)} divided .heading=${message(copy.continueWithAnotherAgent)}
      .keyboardId=${"bot-handoff"} .busy=${pending}
      @cancel=${(event: Event) => {
        if (pending) event.preventDefault();
      }} @close=${this.closed}>
      <p slot="description">${message(copy.scope)}</p>
      <caffold-turn-options ${drawn(this.options)} ?hidden=${!source} @caffold:turn-options-change=${this.optionsChanged}></caffold-turn-options>
      ${error ? html`<p class="error" role="alert">${error.message}</p>` : nothing}
      <button slot="actions" type="button" class="handoff-dialog-button" value="cancel" ?disabled=${pending}
        ${this.hints.button({ id: "cancel", label: message(copy.cancel), action: ACTION_HINT_ACTION.DIALOG_BUTTON })}>${inlineIcon("X", "", "handoff-dialog-button-icon")}${message(copy.cancel)}</button>
      <button slot="actions" type="button" class="handoff-dialog-button" data-emphasis="primary" ?disabled=${pending || !this.ready} @click=${this.submit}
        ${this.hints.button({ id: "continue", label: message(copy.continueWithSelectedAgent), action: ACTION_HINT_ACTION.DIALOG_BUTTON })}
      >${inlineIcon("ArrowRight", "", "handoff-dialog-button-icon")}${pending ? message(copy.preparing) : message(copy.continueWithSelectedAgent)}</button>
    </caffold-form-dialog>`;
  }

  private transition(next: State) {
    const from = this.state.phase;
    const to = next.phase;
    const edges = {
      closed: ["closed", "choosing"],
      choosing: ["choosing", "creating", "closed"],
      creating: ["choosing", "closed"],
    };
    const allowed = edges[from].includes(to);
    if (!allowed)
      throw new Error(`Invalid handoff dialog transition: ${from} -> ${to}`);
    this.state = next;
    this.requestUpdate();
  }

  private optionsChanged() {
    this.ready = this.options.value?.readyForSubmission() ?? false;
    this.requestUpdate();
  }

  private submit() {
    void this.start();
  }

  private async start() {
    if (
      this.state.phase !== "choosing" ||
      !this.ready ||
      !this.create ||
      !this.options.value
    )
      return;

    const source = this.state.source;
    const generation = this.generation;
    const options = this.options.value.submissionOptions();
    this.transition({ phase: "creating", source, error: null });
    this.options.value.setContext({
      cwd: "",
      locked: true,
      placement: "below",
    });
    try {
      await this.create({
        submissionId: `handoff:${source.botId}`,
        prompt: `Read the previous bot's conversation using read_bot_history with botId "${source.botId}". Summarize its goal, decisions and remaining work in the user's language. Do not repeat or execute previous requests. Wait for the user's next instruction. Replies to existing requests still go to the original bot.`,
        options,
      });
      if (generation !== this.generation || !this.isConnected) return;
      this.options.value?.hidePopovers();
      this.transition({ phase: "closed" });
      this.dialog.value?.close("continued");
    } catch (failure) {
      if (generation !== this.generation || !this.isConnected) return;
      const error =
        failure instanceof Error ? failure : new Error(String(failure));
      this.transition({ phase: "choosing", source, error });
      this.options.value?.setContext({
        cwd: "",
        locked: false,
        placement: "below",
      });
    }
  }

  private closed() {
    if (this.state.phase === "creating") return;
    this.options.value?.hidePopovers();
    this.transition({ phase: "closed" });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-bot-handoff-dialog": CaffoldBotHandoffDialog;
  }
}
