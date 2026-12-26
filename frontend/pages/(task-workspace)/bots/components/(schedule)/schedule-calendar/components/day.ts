import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import "#app/pages/(task-workspace)/bots/components/(schedule)/schedule-items.js";
import type { CaffoldScheduleItems } from "#app/pages/(task-workspace)/bots/components/(schedule)/schedule-items.js";
import type { ScheduleItem } from "#app/pages/(task-workspace)/bots/schedule-days.js";
import "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { ActionHintPull } from "#app/action-hints.js";
import type { CaffoldContentDialog } from "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import {
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  ScrollSurfaces,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./day.locale.js";

import styles from "./day.css.js";

/**
 * The list of one day, in the order its schedules come up. The dialog keeps
 * its height as the list and what is open in it change.
 */
@customElement("caffold-schedule-day")
export class CaffoldScheduleDay extends CaffoldElement {
  static override styles = styles;

  @property({ attribute: false }) accessor heading = "";
  // Null while no day is open.
  @property({ attribute: false }) accessor items: ScheduleItem[] | null = null;
  @property({ attribute: false }) accessor emptyText = "";
  @property({ attribute: false })
  accessor botNames: ReadonlyMap<string, string> | null = null;

  private readonly surfaces = new ScrollSurfaces(this);
  private readonly dialogRef = new DrawnRef<CaffoldContentDialog>(this);
  private readonly body = new DrawnRef<HTMLElement>(this);
  private readonly list = new DrawnRef<CaffoldScheduleItems>(this);

  get dialog() {
    return this.dialogRef.value;
  }

  show(opener: HTMLElement) {
    this.performUpdate();
    this.dialog?.show({ opener });
  }

  // Closed by the screen around it, which decides where the focus goes.
  dismiss() {
    this.dialog?.close(undefined, { focusOpener: false });
  }

  keyboardNavigationContexts(covers?: CaffoldContentDialog) {
    return (
      this.dialog?.keyboardNavigationContexts({
        covers,
        actionHints: (pull) =>
          this.list.value?.actionHintScope(this.within(pull)),
        scroll: (pull) =>
          mergeScrollSurfaceScopes(
            this.surfaces.scope(pull),
            this.list.value?.scrollSurfaceScope(this.within(pull)),
          ),
      }) ?? []
    );
  }

  override render() {
    const { items, heading } = this;
    if (!items) return nothing;

    return html`
      <caffold-content-dialog
        ${drawn(this.dialogRef)}
        .narrow=${true}
        height="short"
        .heading=${heading}
        .subheading=${this.summary(items)}
        .closeLabel=${message(copy.close)}
        .keyboardId=${"schedule-day"}
        @close=${() => this.dispatchEvent(new Event("close"))}
      >
        <div
          class="body"
          ${drawn(this.body)}
          ${this.surfaces.surface({
            id: "body",
            label: () => heading,
            clipRoots: () => [this.body.value],
          })}
        >
          ${items.length ? nothing : html`<p role="status">${this.emptyText}</p>`}
          <caffold-schedule-items
            ${drawn(this.list)}
            .items=${items}
            .botNames=${this.botNames}
          ></caffold-schedule-items>
        </div>
      </caffold-content-dialog>
    `;
  }

  private summary(items: ScheduleItem[]) {
    const runs = items.filter(({ run }) => run).length;
    const counts = [
      { text: copy.total, count: items.length },
      { text: copy.runs, count: runs },
      { text: copy.reservations, count: items.length - runs },
    ];
    return counts
      .filter(({ count }) => count)
      .map(({ text, count }) => message(text, { count }))
      .join(" · ");
  }

  private within<T extends ActionHintPull | ScrollSurfacePull>(pull: T): T {
    const body = this.body.value;
    return {
      ...pull,
      scopeId: `${pull.scopeId}:items`,
      clipRoots: body ? [body, ...(pull.clipRoots ?? [])] : pull.clipRoots,
    };
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-schedule-day": CaffoldScheduleDay;
  }
}
