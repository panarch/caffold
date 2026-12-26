import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { BotScheduleList } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { CaffoldContentDialog } from "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import { mergeScrollSurfaceScopes, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { ScheduleRead } from "../../schedule-read.js";
import type {
  CaffoldScheduleDetails,
  ScheduleVersionDetail,
} from "./schedule-details.js";
import "./schedule-details.js";
import { copy } from "./schedule-dialog.locale.js";

import styles from "./schedule-dialog.css.js";

/** One schedule in a dialog. Its version links replace what the dialog shows. */
@customElement("caffold-schedule-dialog")
export class CaffoldScheduleDialog extends CaffoldElement {
  static override styles = styles;

  // Names the responsible Bot where schedules of several Bots are shown.
  @property({ attribute: false })
  accessor botNames: ReadonlyMap<string, string> | null = null;

  private readonly read = new ScheduleRead(() => this.requestUpdate());
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly dialog = new DrawnRef<CaffoldContentDialog>(this);
  private readonly body = new DrawnRef<HTMLElement>(this);
  private readonly details = new DrawnRef<CaffoldScheduleDetails>(this);

  get opened() {
    return this.read.opened;
  }

  override disconnectedCallback() {
    this.dismiss();
    super.disconnectedCallback();
  }

  show(botId: string, id: string, opener?: Element | null) {
    this.dialog.value?.cancelReplacement();
    const moving = Boolean(this.read.detail);
    void this.read.open(
      botId,
      id,
      moving ? (commit) => this.replace(commit) : undefined,
    );

    this.performUpdate();
    if (!this.dialog.value?.open) this.dialog.value?.show({ opener });
  }

  // The live list a schedule can advance in or leave. Without one, from a view
  // that only hears that something changed, the schedule is read again.
  refresh(rows: BotScheduleList["schedules"] = []) {
    this.read.refresh(this.read.owner, rows);
  }

  // Closed by the screen around it, which decides where the focus goes.
  dismiss() {
    this.dialog.value?.close(undefined, { focusOpener: false });
    this.read.close();
  }

  keyboardNavigationContexts(covers?: CaffoldContentDialog) {
    return (
      this.dialog.value?.keyboardNavigationContexts({
        covers,
        actionHints: (pull) =>
          this.details.value?.actionHintScope({
            ...pull,
            scopeId: `${pull.scopeId}:details`,
            clipRoots: this.clipRoots(pull.clipRoots),
          }),
        scroll: (pull) =>
          mergeScrollSurfaceScopes(
            this.surfaces.scope(pull),
            this.details.value?.scrollSurfaceScope({
              ...pull,
              scopeId: `${pull.scopeId}:details`,
              clipRoots: this.clipRoots(pull.clipRoots),
            }),
          ),
      }) ?? []
    );
  }

  override render() {
    if (!this.read.opened) return nothing;

    const title = message(copy.schedule);
    const { detail, failed, owner, pending, spinningId } = this.read;

    return html`
      <caffold-content-dialog
        ${drawn(this.dialog)}
        height="fit-content"
        .heading=${title}
        .closeLabel=${message(copy.close)}
        .keyboardId=${"schedule"}
        @close=${() => this.read.close()}
      >
        <div
          class="body"
          tabindex="-1"
          aria-busy=${String(pending)}
          ${drawn(this.body)}
          ${this.surfaces.surface({
            id: "body",
            label: () => title,
            clipRoots: () => [this.body.value],
          })}
        >
          <caffold-schedule-details
            ${drawn(this.details)}
            .schedule=${detail}
            .botName=${this.botNames?.get(owner)}
            .loading=${pending && !detail}
            .failed=${failed !== null}
            .spinningId=${spinningId}
            @caffold:schedule-retry=${this.retry}
            @caffold:schedule-version=${this.openVersion}
          ></caffold-schedule-details>
        </div>
      </caffold-content-dialog>
    `;
  }

  private clipRoots(roots: Element[] = []) {
    return this.body.value ? [this.body.value, ...roots] : roots;
  }

  private openVersion(event: CustomEvent<ScheduleVersionDetail>) {
    this.show(this.read.owner, event.detail.scheduleId);
  }

  private retry() {
    this.body.value?.focus({ preventScroll: true });
    if (this.read.failed) this.show(this.read.owner, this.read.failed);
  }

  private async replace(commit: () => void) {
    await this.dialog.value?.replaceBody(this.body.value, () => {
      commit();
      this.performUpdate();
    });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-schedule-dialog": CaffoldScheduleDialog;
  }
}
