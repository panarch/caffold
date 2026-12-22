import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message, messageParts } from "#app/localization.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import type {
  CaffoldComposer,
  ComposerSubmission,
  ComposerSubmitDetail,
} from "../../components/(conversation)/composer.js";
import "../../components/(conversation)/composer.js";
import { copy } from "./page.locale.js";

import styles from "./page.css.js";

@customElement("caffold-bot-new")
export class CaffoldBotNew extends CaffoldElement {
  static override styles = styles;

  private readonly surfaces = new ScrollSurfaces(this);
  private readonly input = new DrawnRef<CaffoldComposer>(this);

  private pending = false;
  private disabled = false;
  private error: Error | null = null;
  create?: (submission: ComposerSubmission) => Promise<void>;

  open(disabled: boolean) {
    this.disabled = disabled;
    this.performUpdate();
    this.input.value?.setContext({
      mode: "create",
      className: "task-new-form",
      cwd: "",
      placeholder: copy.prompt,
      ariaLabel: copy.prompt,
      submitLabel: copy.newBot,
      cancel: false,
      disabled,
      requestError: this.error ?? "",
    });
  }

  deactivate() {
    this.input.value?.endEditingLifetime();
  }

  actionHintScope() {
    return this.input.value?.actionHintScope({
      scopeId: "new-bot",
      clipRoots: [this],
    });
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
    return html`<header class="bot-new-header"><h2>${message(copy.newBot)}</h2></header>
      <section class="bot-new-workspace" ${this.surfaces.surface({ id: "new-bot", clipRoots: () => [this] })}>
        <caffold-composer ${drawn(this.input)} @caffold:composer-submit=${this.submit}></caffold-composer>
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

  private async submit(event: CustomEvent<ComposerSubmitDetail>) {
    event.stopPropagation();
    const composer = this.input.value;
    const { submissionId } = event.detail;
    const submission = composer?.submissionSnapshot(submissionId);
    if (!this.create || !composer || !submission || this.pending) return;

    this.pending = true;
    this.error = null;
    try {
      await this.create(submission);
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
      if (!this.hidden) this.open(this.disabled);
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-bot-new": CaffoldBotNew;
  }
}
