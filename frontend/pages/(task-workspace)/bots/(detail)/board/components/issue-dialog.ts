import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type BoardTask,
  type BotBoard,
  type BotScheduleList,
  deleteIssue,
  getIssue,
  type IssueDetail,
  taskResponseError,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { CaffoldContentDialog } from "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import { scopedStyle } from "#app/scoped-style.js";
import { mergeScrollSurfaceScopes, ScrollSurfaces } from "#app/scroll-scope.js";
import "#components/copy-value.js";
import type { CaffoldCopyValue } from "#components/copy-value.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { inlineIcon } from "#components/icons.js";
import "#components/loading-text.js";
import "#components/markdown-preview.js";
import type { CaffoldMarkdownPreview } from "#components/markdown-preview.js";
import { conditions } from "../../schedule-conditions.js";
import { badge, boxColor, taskState } from "../presentation.js";
import { copy } from "./issue-dialog.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import labelStyle from "../component-styles/labels.css.js";
import styles from "./issue-dialog.css.js";

type Schedule = BotScheduleList["schedules"][number];
@customElement("caffold-issue-dialog")
export class CaffoldIssueDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(buttonStyle, ".button"),
    scopedStyle(compactIconButton, ".locate"),
    scopedStyle(labelStyle, ".badge"),
    styles,
  ];
  @property({ attribute: false }) accessor botId = "";
  @property({ attribute: false }) accessor schedules: Schedule[] = [];
  @property({ attribute: false }) accessor blockedTitle: string | null = null;
  @property({ attribute: false }) accessor board: BotBoard | null = null;
  @property({ attribute: false }) accessor locateBox!: (id: string) => void;
  @property({ attribute: false }) accessor locate!: (id: string) => void;
  @property({ attribute: false }) accessor missing!: () => void;
  @property({ attribute: false }) accessor removed!: () => void;
  private readonly dialog = new DrawnRef<CaffoldContentDialog>(this);
  private readonly confirmation = new DrawnRef<CaffoldFormDialog>(this);
  private readonly body = new DrawnRef<HTMLElement>(this);
  private readonly preview = new DrawnRef<CaffoldMarkdownPreview>(this);
  private readonly promptCopy = new DrawnRef<CaffoldCopyValue>(this);
  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  @state() private accessor detail: IssueDetail | null = null;
  @state() private accessor failed = false;
  @state() private accessor deleting = false;
  @state() private accessor deleteFailed = false;
  @state() private accessor scheduleId = "";
  private target = "";
  private request?: AbortController;
  private animation?: Animation;
  private readonly rendered = new WeakMap<CaffoldMarkdownPreview, string>();

  override disconnectedCallback() {
    this.dismiss();
    super.disconnectedCallback();
  }
  get showing() {
    return Boolean(this.dialog.value?.open);
  }
  dismiss() {
    this.cancel();
    this.confirmation.value?.close(undefined, { focusOpener: false });
    this.dialog.value?.close(undefined, { focusOpener: false });
  }
  private cancel() {
    this.request?.abort();
    this.request = undefined;
    this.animation?.cancel();
    this.animation = undefined;
  }
  private closed() {
    this.reset();
    this.dispatchEvent(new Event("close"));
  }
  private reset() {
    this.cancel();
    this.target = "";
    this.scheduleId = "";
    this.detail = null;
    this.failed = false;
    this.deleteFailed = false;
    this.deleting = false;
  }
  keyboardNavigationContexts() {
    return mergeKeyboardNavigationContexts(
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) =>
          mergeActionHintScopes(
            this.hints.scope(pull),
            this.promptCopy.value?.actionHintScope({
              ...pull,
              scopeId: `${pull.scopeId}:copy`,
            }),
            this.preview.value?.actionHintScope({
              ...pull,
              scopeId: `${pull.scopeId}:body`,
              actions: { link: ACTION_HINT_ACTION.LINK_OPEN },
              clipRoots: [...(pull.clipRoots ?? []), this.body.value ?? this],
            }),
          ),
        scroll: (pull) =>
          mergeScrollSurfaceScopes(
            this.surfaces.scope(pull),
            this.preview.value?.scrollSurfaceScope({
              ...pull,
              scopeId: `${pull.scopeId}:body`,
              label: this.heading,
              clipRoots: [...(pull.clipRoots ?? []), this.body.value ?? this],
            }),
          ),
      }) ?? [],
      this.confirmation.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.hints.scope(pull),
      }) ?? [],
    );
  }
  private get schedule() {
    return this.schedules.find((s) => s.scheduleId === this.scheduleId);
  }
  private get issue() {
    return this.detail?.issues[0];
  }
  private get heading() {
    if (this.scheduleId) return message(copy.schedule);
    return message(this.issue?.closedAt ? copy.closed : copy.issue);
  }
  open(id: string, opener?: HTMLElement, initial?: IssueDetail) {
    this.reset();
    this.target = id;
    this.detail = initial ?? null;
    this.requestUpdate();
    this.performUpdate();
    this.dialog.value?.show({ opener });
    if (this.body.value) this.body.value.scrollTop = 0;
    if (!initial) void this.read(id);
  }
  refresh(taskId?: string) {
    if (
      this.scheduleId ||
      !this.target ||
      this.deleting ||
      !this.dialog.value?.open
    )
      return;
    if (taskId && taskId !== this.issue?.taskId) return;
    void this.read(this.target);
  }
  private async read(id: string) {
    this.cancel();
    this.target = id;
    this.failed = false;
    const request = new AbortController();
    this.request = request;
    try {
      const data = await getIssue(this.botId, id, request.signal);
      if (request !== this.request) return;
      if (data.botId !== this.botId || data.issues[0]?.issueId !== id)
        throw new Error("Unexpected issue");
      if (!data.issues[0].closedAt) this.confirmation.value?.close();
      if (this.issue && this.issue.issueId !== id) {
        await this.replace(() => {
          this.detail = data;
        });
      } else this.detail = data;
    } catch (error) {
      if (request !== this.request) return;
      if (taskResponseError(error).status === 404) {
        this.confirmation.value?.close();
        this.dialog.value?.close();
        this.missing();
        return;
      }
      this.failed = true;
      if (this.issue?.issueId !== id) this.detail = null;
    }
  }
  private async replace(commit: () => void) {
    const el = this.body.value;
    if (!el || !this.dialog.value?.open) return;
    const phone = window.matchMedia("(max-width: 620px)").matches;
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const hidden = {
      opacity: 0,
      transform: phone ? "translateY(42px)" : "scale(.98)",
    };
    const visible = { opacity: 1, transform: "none" };
    if (!reduce) {
      const leaving = el.animate([visible, hidden], {
        duration: phone ? 90 : 65,
        easing: "ease-in",
      });
      this.animation = leaving;
      try {
        await leaving.finished;
      } catch {
        return;
      }
      if (this.animation !== leaving || !this.isConnected) return;
    }
    commit();
    this.performUpdate();
    el.scrollTop = 0;
    el.focus({ preventScroll: true });
    if (!reduce)
      this.animation = el.animate([hidden, visible], {
        duration: phone ? 130 : 95,
        easing: "ease-out",
      });
  }
  private openSchedule(id: string) {
    this.cancel();
    void this.replace(() => {
      this.scheduleId = id;
      this.target = "";
      this.detail = null;
      this.failed = false;
    });
  }
  protected override updated() {
    if (this.scheduleId && !this.schedule) this.dialog.value?.close();
    const preview = this.preview.value;
    const text = this.schedule?.prompt ?? this.issue?.description;
    if (preview && text && this.rendered.get(preview) !== text) {
      preview.setMarkdown(text, { frontmatter: false });
      this.rendered.set(preview, text);
    }
  }
  private follow() {
    this.dialog.value?.close(undefined, { focusOpener: false });
  }
  private selectTask(task: BoardTask) {
    this.follow();
    this.dispatchEvent(
      new CustomEvent("caffold:bot-task-select", {
        bubbles: true,
        composed: true,
        detail: {
          taskId: task.taskId,
          recovery: !task.archived && task.recovery,
        },
      }),
    );
  }
  private ask(event: Event) {
    this.deleteFailed = false;
    this.confirmation.value?.show({ opener: event.currentTarget as Element });
  }
  private async confirmDelete() {
    const issue = this.issue;
    if (!issue?.closedAt || this.deleting) return;
    this.cancel();
    this.deleting = true;
    this.deleteFailed = false;
    try {
      await deleteIssue(this.botId, issue.issueId);
      if (!this.isConnected || this.issue !== issue) return;
      this.confirmation.value?.close(undefined, { focusOpener: false });
      this.dialog.value?.close();
      this.removed();
    } catch {
      if (!this.isConnected || this.issue !== issue) return;
      this.deleting = false;
      this.deleteFailed = true;
      this.refresh();
    }
  }
  private hint(id: string, label: string) {
    return this.hints.button({
      id,
      label,
      action: ACTION_HINT_ACTION.DIALOG_BUTTON,
    });
  }
  override render() {
    return html`<caffold-content-dialog ${drawn(this.dialog)} .fitContent=${true} .heading=${this.heading}
    .closeLabel=${message(copy.close)} .keyboardId=${`${this.botId}:issue`} @close=${this.closed}>
     <div class="body" tabindex="-1" ${drawn(this.body)}
       ${this.surfaces.surface({ id: "body", label: () => this.heading, clipRoots: () => [this.body.value] })}>
       ${this.failed ? this.retry() : nothing}
       ${this.content()}
     </div>
   </caffold-content-dialog>${this.confirm()}`;
  }
  private content() {
    if (this.schedule) return this.scheduleBody(this.schedule);
    if (this.issue && this.detail) return this.issueBody(this.detail);
    if (this.failed || !this.target) return nothing;
    return html`<caffold-loading-text>${message(copy.loading)}</caffold-loading-text>`;
  }
  private retry() {
    const label = message(copy.retry);
    return html`<p role="alert">${message(copy.failed)}</p><button class="button" type="button" ${this.hint("retry", label)} @click=${() => this.read(this.target)}>${inlineIcon("RefreshCw", "", "icon")}${label}</button>`;
  }
  private markdown() {
    return html`<caffold-markdown-preview ${drawn(this.preview)} @caffold:markdown-follow-link=${this.follow}></caffold-markdown-preview>`;
  }
  private membership(issue: IssueDetail["issues"][number]) {
    const board = this.board;
    if (!board) return nothing;
    const current =
      board.issues.find((i) => i.issueId === issue.issueId) ?? issue;
    if (!current.boxId) return nothing;
    const box = board.boxes.find((b) => b.boxId === current.boxId);
    if (!box) return nothing;
    const content = html`${inlineIcon("Group", "", "small")}<bdi>${box.name}</bdi>`;
    if (!board.issues.some((i) => i.boxId === box.boxId))
      return html`<div class="membership" style=${boxColor(box.color)}>${content}</div>`;
    return html`<button type="button" class="membership" style=${boxColor(box.color)}
       ${this.hint("box", box.name)} @click=${() => this.locateBox(box.boxId)}>
       ${content}${inlineIcon("ChevronRight", "", "small")}</button>`;
  }

  private issueBody(data: IssueDetail) {
    const issue = data.issues[0];
    const tags = data.labels.filter((l) => issue.labelIds.includes(l.labelId));
    const task = data.tasks.find((t) => t.taskId === issue.taskId);
    const schedules = this.schedules.filter((s) => s.issueId === issue.issueId);
    const locate = message(copy.locate);
    const remove = message(copy.remove);
    return html`
    ${this.membership(issue)}
    <div class="title"><h3><bdi>${issue.title}</bdi></h3>${
      issue.closedAt
        ? nothing
        : html`<button type="button" class="locate" title=${locate} aria-label=${locate} ${this.hint("locate", locate)}
        @click=${() => {
          this.dialog.value?.close(undefined, { focusOpener: false });
          this.locate(issue.issueId);
        }}>${inlineIcon("LocateFixed", "", "icon")}</button>`
    }</div>
    ${tags.length ? html`<div class="badges">${tags.map(badge)}</div>` : nothing}
    ${issue.description ? this.markdown() : nothing}
    ${
      task
        ? html`<section><h4>${message(copy.task)}</h4><button class="row" type="button" ?disabled=${this.blockedTitle !== null} title=${this.blockedTitle ?? task.title}
       ${this.hint("task", task.title)} @click=${() => this.selectTask(task)}>
       ${inlineIcon("ListTodo", "", "small")}<bdi>${task.title}</bdi>${taskState(task)}</button></section>`
        : nothing
    }
    ${schedules.length ? html`<section><h4>${message(copy.schedules)}</h4>${schedules.map((s) => this.scheduleRow(s))}</section>` : nothing}
    ${this.links(data, true)}${this.links(data, false)}
    ${
      issue.closedAt
        ? html`<section>
      <button type="button" class="button" data-emphasis="danger"
        ${this.hint("delete", remove)} @click=${this.ask}
      >${inlineIcon("Trash2", "", "icon")}${remove}</button>
    </section>`
        : nothing
    }
   `;
  }
  private links(data: IssueDetail, incoming: boolean) {
    const id = data.issues[0].issueId;
    const items = data.edges.flatMap((edge) => {
      if ((incoming ? edge.targetIssueId : edge.sourceIssueId) !== id)
        return [];
      const target = incoming ? edge.sourceIssueId : edge.targetIssueId;
      const neighbor = data.neighbors.find((r) => r.issueId === target);
      if (!neighbor) return [];
      const label = data.labels.find((l) => l.labelId === edge.labelId);
      return [
        html`<button class="row" type="button" ${this.hint(`${incoming ? "in" : "out"}:${target}`, neighbor.title)} @click=${() => this.read(target)}>
        ${inlineIcon(incoming ? "ArrowDownLeft" : "ArrowUpRight", "", "small")}<bdi>${neighbor.title}</bdi>
        ${neighbor.closedAt ? inlineIcon("CircleCheck", message(copy.closed), "small") : nothing}
        ${label ? badge(label) : nothing}${inlineIcon("ChevronRight", "", "small next")}</button>`,
      ];
    });
    if (!items.length) return nothing;
    return html`<section><h4>${message(incoming ? copy.incoming : copy.outgoing)}</h4>${items}</section>`;
  }
  private scheduleRow(s: Schedule) {
    const rows = conditions(s, true);
    const summary = s.recurrence ? rows.slice(0, 2) : rows.slice(-1);
    return html`<button class="row" type="button" ${this.hint(`schedule:${s.scheduleId}`, s.name)} @click=${() => this.openSchedule(s.scheduleId)}>
    ${inlineIcon("CalendarClock", "", "small")}<bdi>${s.name}<small>${summary.map(([, value]) => value).join(" · ")}</small></bdi>
    ${inlineIcon("ChevronRight", "", "small next")}</button>`;
  }
  private scheduleBody(s: Schedule) {
    const prompt = message(copy.prompt);
    return html`<h3><bdi>${s.name}</bdi></h3><dl>${conditions(s, false).map(([name, value]) => html`<div><dt>${name}</dt><dd><bdi>${value}</bdi></dd></div>`)}</dl>
    <div class="prompt"><h4>${prompt}</h4><caffold-copy-value ${drawn(this.promptCopy)} .value=${s.prompt} .label=${prompt}></caffold-copy-value></div>${this.markdown()}`;
  }
  private confirm() {
    const cancel = message(copy.cancel),
      remove = message(copy.remove);
    return html`<caffold-form-dialog ${drawn(this.confirmation)} danger .busy=${this.deleting} .heading=${message(copy.question)}
      .keyboardId=${`${this.botId}:delete-issue`} @cancel=${(e: Event) => {
        if (this.deleting) e.preventDefault();
      }}>
     <p slot="description"><strong><bdi>${this.issue?.title}</bdi></strong></p>
     <p slot="description">${message(copy.warning)}</p>
     ${this.deleteFailed ? html`<p role="alert">${message(copy.deleteFailed)}</p>` : nothing}
     <button slot="actions" class="button" type="button" value="cancel" autofocus ?disabled=${this.deleting} ${this.hint("cancel", cancel)}>${inlineIcon("X", "", "icon")}${cancel}</button>
     <button slot="actions" class="button" type="button" data-emphasis="danger" ?disabled=${this.deleting} ${this.hint("confirm", remove)} @click=${this.confirmDelete}>${inlineIcon("Trash2", "", "icon")}${remove}</button>
    </caffold-form-dialog>`;
  }
}
