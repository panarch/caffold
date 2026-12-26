import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type ActiveBot,
  type BoardLabel,
  type BoardTask,
  type BotBoard,
  type BotScheduleList,
  deleteIssue,
  getIssue,
  type IssueDetail,
  type ScheduleDetail,
  taskResponseError,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import {
  conditions,
  scheduleOwner,
  versions,
} from "#app/pages/(task-workspace)/bots/schedule-conditions.js";
import { ScheduleRead } from "#app/pages/(task-workspace)/bots/schedule-read.js";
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
import {
  botName,
  boxColor,
  emptyListMessage,
  labelColors,
  members,
  openIssueCount,
} from "../presentation.js";
import { copy } from "./issue-dialog.locale.js";
import "./list-item.js";
import "./task-state.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import loadingRing from "#app/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/loading-ring.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import labelStyle from "../component-styles/labels.css.js";
import listItemButtonStyle from "../component-styles/list-item-button.css.js";
import styles from "./issue-dialog.css.js";

type Schedule = BotScheduleList["schedules"][number];

@customElement("caffold-issue-dialog")
export class CaffoldIssueDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(buttonStyle, ".button"),
    scopedStyle(compactIconButton, ".locate"),
    scopedStyle(loadingRing, ".spinner"),
    scopedStyle(busySpin, ".spinner"),
    scopedStyle(labelStyle, ".badge"),
    scopedStyle(listItemButtonStyle, ".list-item-button"),
    styles,
  ];

  @property({ attribute: false }) accessor workspaceId = "";
  @property({ attribute: false }) accessor bots: ActiveBot[] = [];
  @property({ attribute: false }) accessor schedules: Schedule[] = [];
  @property({ attribute: false }) accessor blockedTitle: string | null = null;
  @property({ attribute: false }) accessor board: BotBoard | null = null;
  @property({ attribute: false }) accessor locateList!: (id: string) => void;
  @property({ attribute: false }) accessor locateBox!: (id: string) => void;
  @property({ attribute: false }) accessor locate!: (id: string) => void;
  @property({ attribute: false }) accessor missing!: () => void;
  @property({ attribute: false }) accessor removed!: () => void;

  private readonly listDialog = new DrawnRef<CaffoldContentDialog>(this);
  private readonly listBody = new DrawnRef<HTMLElement>(this);
  private readonly listHints = new ActionHints(this);
  private readonly listSurfaces = new ScrollSurfaces(this);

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
  private readonly scheduleRead = new ScheduleRead(() => this.requestUpdate());
  @state() private accessor listId = "";

  private anchor?: {
    id: string;
    index: number;
    offset: number;
    focused: boolean;
  };

  private fallback?: () => void;

  private target = "";
  private request?: AbortController;
  private readonly rendered = new WeakMap<CaffoldMarkdownPreview, string>();

  override disconnectedCallback() {
    this.dismiss();
    super.disconnectedCallback();
  }

  get showing() {
    return Boolean(this.dialog.value?.open || this.listDialog.value?.open);
  }

  dismiss() {
    this.fallback = undefined;
    this.anchor = undefined;
    this.cancel();
    this.scheduleRead.close();

    this.confirmation.value?.close(undefined, { focusOpener: false });
    this.dialog.value?.close(undefined, { focusOpener: false });
    this.listDialog.value?.close(undefined, { focusOpener: false });
  }

  private cancel() {
    this.request?.abort();
    this.request = undefined;
    this.dialog.value?.cancelReplacement();
  }

  private closed() {
    this.reset();
    if (this.listDialog.value?.open && this.list) {
      this.restore();
      return;
    }
    this.returnToBoard();
  }

  private listClosed() {
    this.listId = "";
    this.anchor = undefined;
    if (this.dialog.value?.open) return;

    this.reset();
    this.returnToBoard();
  }

  private returnToBoard() {
    this.fallback?.();
    this.fallback = undefined;
    this.dispatchEvent(new Event("close"));
  }

  private reset() {
    this.cancel();
    this.target = "";
    this.scheduleRead.close();
    this.detail = null;
    this.failed = false;
    this.deleteFailed = false;
    this.deleting = false;
  }

  keyboardNavigationContexts() {
    if (this.listDialog.value?.open && !this.dialog.value?.open)
      return this.listDialog.value.keyboardNavigationContexts({
        actionHints: (pull) => this.listHints.scope(pull),
        scroll: (pull) => this.listSurfaces.scope(pull),
      });
    return mergeKeyboardNavigationContexts(
      this.dialog.value?.keyboardNavigationContexts({
        covers: this.listDialog.value,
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
    return this.scheduleRead.detail;
  }

  private get issue() {
    return this.detail?.issues[0];
  }

  private get list() {
    return this.board?.lists.find((l) => l.listId === this.listId);
  }

  private get heading() {
    if (this.schedule) return message(copy.schedule);
    return message(this.issue?.closedAt ? copy.closed : copy.issue);
  }

  open(
    id: string,
    opener?: HTMLElement,
    initial?: IssueDetail,
    fallback?: () => void,
  ) {
    this.fallback = fallback;
    this.listId = "";
    this.anchor = undefined;
    void this.showIssue(id, opener, initial);
  }

  // The dialog opens with what it read, so its height starts from the content.
  private async showIssue(
    id: string,
    opener?: HTMLElement,
    initial?: IssueDetail,
  ) {
    this.reset();
    this.target = id;
    this.detail = initial ?? null;

    if (!initial && !(await this.read(id))) return;

    this.requestUpdate();
    this.performUpdate();

    this.dialog.value?.show({ opener });
    if (this.body.value) this.body.value.scrollTop = 0;
  }

  openList(id: string, opener: HTMLElement, fallback?: () => void) {
    this.fallback = fallback;
    this.reset();
    this.anchor = undefined;
    this.listId = id;

    this.performUpdate();
    this.listDialog.value?.show({ opener });
    if (this.listBody.value) this.listBody.value.scrollTop = 0;
  }

  // The native opener stays in the list while detail is open. Remember a
  // position only to compensate for live inserts, moves and removals.
  private remember(row?: HTMLButtonElement) {
    const body = this.listBody.value;
    if (!body) return;

    const rows = Array.from(
      body.querySelectorAll<HTMLButtonElement>(".list-item-button"),
    );
    const top = body.scrollTop;
    const focused = rows.find((r) => r.matches(":focus"));
    const selected =
      row ?? focused ?? rows.find((r) => r.offsetTop + r.offsetHeight > top);
    if (!selected) return;

    this.anchor = {
      id: selected.dataset.issue ?? "",
      index: rows.indexOf(selected),
      offset: selected.offsetTop - top,
      focused: Boolean(row || focused),
    };
  }

  private restore() {
    const body = this.listBody.value,
      anchor = this.anchor;
    this.anchor = undefined;
    if (!anchor || !body) return;

    const rows = Array.from(
      body.querySelectorAll<HTMLButtonElement>(".list-item-button"),
    );
    const row =
      rows.find((r) => r.dataset.issue === anchor.id) ??
      rows[Math.min(anchor.index, rows.length - 1)];

    if (row) body.scrollTop = row.offsetTop - anchor.offset;
    if (anchor.focused && !row?.matches(":focus"))
      (row ?? body).focus({ preventScroll: true });
  }

  protected override willUpdate() {
    if (this.listDialog.value?.open && !this.dialog.value?.open && !this.anchor)
      this.remember();
  }

  refresh(taskId?: string) {
    if (
      this.scheduleRead.opened ||
      !this.target ||
      this.deleting ||
      !this.dialog.value?.open
    )
      return;
    if (taskId && taskId !== this.issue?.taskId) return;
    void this.read(this.target);
  }

  // Resolves true while this read is the latest and has an issue or a
  // failure to show.
  private async read(id: string) {
    this.cancel();
    this.scheduleRead.close();
    this.target = id;
    this.failed = false;

    const request = new AbortController();
    this.request = request;

    try {
      const data = await getIssue(this.workspaceId, id, request.signal);
      if (request !== this.request) return false;
      if (
        data.workspaceId !== this.workspaceId ||
        data.issues[0]?.issueId !== id
      )
        throw new Error("Unexpected issue");
      if (!data.issues[0].closedAt) this.confirmation.value?.close();

      if (this.issue && this.issue.issueId !== id) {
        await this.replace(() => {
          this.detail = data;
        });
      } else this.detail = data;
    } catch (error) {
      if (request !== this.request) return false;
      if (taskResponseError(error).status === 404) {
        this.confirmation.value?.close();
        // A detail that never opened has no close event to clean up after it.
        if (this.dialog.value?.open) this.dialog.value.close();
        else this.closed();
        this.missing();
        return false;
      }
      this.failed = true;
      if (this.issue?.issueId !== id) this.detail = null;
    }
    return request === this.request;
  }

  private async replace(commit: () => void) {
    await this.dialog.value?.replaceBody(this.body.value, () => {
      commit();
      this.performUpdate();
    });
  }

  private openSchedule(id: string) {
    this.cancel();
    this.failed = false;

    void this.scheduleRead.open(
      this.schedules.find((s) => s.scheduleId === id)?.botId ??
        this.scheduleRead.owner,
      id,
      (commit) =>
        this.replace(() => {
          commit();
          this.target = "";
          this.detail = null;
        }),
    );
  }

  protected override updated(changes: PropertyValues<this>) {
    if (changes.has("schedules"))
      this.scheduleRead.refresh(this.scheduleRead.owner, this.schedules);

    if (this.listId && !this.list) {
      this.anchor = undefined;
      this.listDialog.value?.close(undefined, {
        focusOpener: !this.dialog.value?.open,
      });
    } else if (this.anchor && !this.target && !this.scheduleRead.opened) {
      // Rows can rewrap after the list renders. Restore against their new sizes.
      const anchor = this.anchor;
      void this.updateComplete.then(() => {
        if (this.anchor === anchor && !this.target && !this.scheduleRead.opened)
          this.restore();
      });
    }

    const preview = this.preview.value;
    const text = this.schedule?.prompt ?? this.issue?.description;
    if (preview && text !== undefined && this.rendered.get(preview) !== text) {
      preview.setMarkdown(text, { frontmatter: false });
      this.rendered.set(preview, text);
    }
  }

  private selectBot(bot: ActiveBot) {
    this.dismiss();
    this.dispatchEvent(
      new CustomEvent("caffold:request-tasks-route", {
        bubbles: true,
        composed: true,
        detail: { route: { kind: "bots", botId: bot.botId } },
      }),
    );
  }

  private selectTask(task: BoardTask) {
    this.dismiss();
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
    if (this.scheduleRead.opened) {
      this.cancel();
      this.scheduleRead.close();
    }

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
      await deleteIssue(this.workspaceId, issue.issueId);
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
    return html`
      ${this.fullList()}
      <caffold-content-dialog
        ${drawn(this.dialog)}
        height="fit-content"
        .heading=${this.heading}
        .closeLabel=${message(copy.close)}
        .keyboardId=${`${this.workspaceId}:issue`}
        @close=${this.closed}
      >
        <div
          class="body"
          tabindex="-1"
          aria-busy=${String(this.scheduleRead.pending)}
          ${drawn(this.body)}
          ${this.surfaces.surface({
            id: "body",
            label: () => this.heading,
            clipRoots: () => [this.body.value],
          })}
        >
          ${this.failed || this.scheduleRead.failed ? this.retry() : nothing}
          ${this.content()}
        </div>
      </caffold-content-dialog>
      ${this.confirm()}
    `;
  }

  private fullList() {
    const { board, listId } = this;
    if (!listId || !board) return nothing;

    const rows = members(board, listId);
    return html`
      <caffold-content-dialog
        class="list-reader"
        ${drawn(this.listDialog)}
        narrow
        height="fit-content"
        .heading=${this.list?.name ?? ""}
        .subheading=${openIssueCount(rows.length)}
        .closeLabel=${message(copy.close)}
        .keyboardId=${`${this.workspaceId}:list`}
        @close=${this.listClosed}
      >
        <div
          class="body"
          data-list
          tabindex="-1"
          ${drawn(this.listBody)}
          ${this.listSurfaces.surface({
            id: "members",
            label: () => this.list?.name ?? "",
            clipRoots: () => [this.listBody.value],
          })}
        >
          ${
            rows.length
              ? repeat(
                  rows,
                  (issue) => issue.issueId,
                  (issue) => this.listItemButton(issue, board),
                )
              : html`<span class="no-members">${emptyListMessage()}</span>`
          }
        </div>
      </caffold-content-dialog>
    `;
  }

  private listItemButton(issue: BotBoard["issues"][number], board: BotBoard) {
    return html`
      <button
        class="list-item-button"
        type="button"
        data-issue=${issue.issueId}
        ${this.listHints.button({
          id: issue.issueId,
          label: issue.title,
          action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          clipRoots: () => [this.listBody.value],
        })}
        @click=${(event: Event) => {
          const opener = event.currentTarget as HTMLButtonElement;
          this.remember(opener);
          void this.showIssue(issue.issueId, opener);
        }}
      >
        <caffold-board-list-item
          .issue=${issue}
          .board=${board}
          .bots=${this.bots}
          .schedules=${this.schedules}
        ></caffold-board-list-item>
      </button>
    `;
  }

  private content() {
    if (this.schedule) return this.scheduleBody(this.schedule);
    if (this.issue && this.detail) return this.issueBody(this.detail);
    if (this.failed || !this.target) return nothing;
    return html`<caffold-loading-text>${message(copy.loading)}</caffold-loading-text>`;
  }

  private retry() {
    const schedule = this.scheduleRead.failed;
    const label = message(copy.retry);

    return html`
      <p role="alert">${message(schedule ? copy.scheduleFailed : copy.failed)}</p>
      <button
        class="button"
        type="button"
        ${this.hint("retry", label)}
        @click=${() => (schedule ? this.openSchedule(schedule) : this.read(this.target))}
      >${inlineIcon("RefreshCw", "", "icon")}${label}</button>
    `;
  }

  private issueBody(data: IssueDetail) {
    const issue = data.issues[0];
    const tags = data.labels.filter((label) =>
      issue.labelIds.includes(label.labelId),
    );
    const bot = this.bots.find((item) => item.botId === issue.botId);
    const task = data.tasks.find((item) => item.taskId === issue.taskId);
    const schedules = this.schedules.filter(
      (item) => item.issueId === issue.issueId,
    );
    const locate = message(copy.locate);
    const remove = message(copy.remove);

    return html`
      ${this.membership(issue)}
      <div class="title">
        <h3><bdi>${issue.title}</bdi></h3>
        ${
          issue.closedAt
            ? nothing
            : html`
              <button
                type="button"
                class="locate"
                title=${locate}
                aria-label=${locate}
                ${this.hint("locate", locate)}
                @click=${() => {
                  this.dismiss();
                  this.locate(issue.issueId);
                }}
              >${inlineIcon("LocateFixed", "", "icon")}</button>
            `
        }
      </div>
      ${tags.length ? html`<div class="badges">${tags.map(this.badge)}</div>` : nothing}

      ${bot ? this.assignedBot(bot) : nothing}
      ${
        task
          ? html`
            <section>
              <h4>${message(copy.task)}</h4>
              <button
                class="row"
                type="button"
                ?disabled=${this.blockedTitle !== null}
                title=${this.blockedTitle ?? task.title}
                ${this.hint("task", task.title)}
                @click=${() => this.selectTask(task)}
              >
                ${inlineIcon("ListTodo", "", "small")}
                <bdi>${task.title}</bdi>
                <caffold-board-task-state .task=${task}></caffold-board-task-state>
              </button>
            </section>
          `
          : nothing
      }
      ${
        schedules.length
          ? html`
            <section>
              <h4>${message(copy.schedules)}</h4>
              ${schedules.map((schedule) => this.scheduleRow(schedule))}
            </section>
          `
          : nothing
      }
      ${issue.description ? this.markdown() : nothing}
      ${this.links(data, "incoming")}
      ${this.links(data, "outgoing")}

      ${
        issue.closedAt
          ? html`
            <section>
              <button
                type="button"
                class="button"
                data-emphasis="danger"
                ${this.hint("delete", remove)}
                @click=${this.ask}
              >${inlineIcon("Trash2", "", "icon")}${remove}</button>
            </section>
          `
          : nothing
      }
    `;
  }

  private assignedBot(bot: ActiveBot) {
    const name = botName(bot);

    return html`
      <section>
        <h4>${message(copy.bot)}</h4>
        <button
          class="row"
          type="button"
          title=${name}
          ${this.hint("bot", name)}
          @click=${() => this.selectBot(bot)}
        >
          ${inlineIcon("Bot", "", "small")}
          <bdi>${name}</bdi>
          <caffold-board-task-state .task=${bot}></caffold-board-task-state>
        </button>
      </section>
    `;
  }

  private membership(issue: IssueDetail["issues"][number]) {
    const board = this.board;
    if (!board) return nothing;

    const current = board.issues.find((item) => item.issueId === issue.issueId);
    if (!current) return nothing;

    const list = board.lists.find((item) => item.listId === current.listId);
    if (list) {
      return html`
        <button
          type="button"
          class="membership"
          style=${boxColor(list.color)}
          ${this.hint("list", list.name)}
          @click=${() => this.locateList(list.listId)}
        >
          ${inlineIcon("List", "", "small")}
          <bdi>${list.name}</bdi>
          ${inlineIcon("ChevronRight", "", "small")}
        </button>
      `;
    }

    const box = board.boxes.find((item) => item.boxId === current.boxId);
    if (!box) return nothing;

    return html`
      <button
        type="button"
        class="membership"
        style=${boxColor(box.color)}
        ${this.hint("box", box.name)}
        @click=${() => this.locateBox(box.boxId)}
      >
        ${inlineIcon("Group", "", "small")}
        <bdi>${box.name}</bdi>
        ${inlineIcon("ChevronRight", "", "small")}
      </button>
    `;
  }

  private badge(label: BoardLabel) {
    return html`
      <span class="badge" style=${labelColors(label.color)}>
        <bdi>${label.name}</bdi>
      </span>
    `;
  }

  private markdown() {
    return html`
      <caffold-markdown-preview
        ${drawn(this.preview)}
        @caffold:markdown-follow-link=${this.dismiss}
      ></caffold-markdown-preview>
    `;
  }

  private links(data: IssueDetail, direction: "incoming" | "outgoing") {
    const issueId = data.issues[0].issueId;
    const incoming = direction === "incoming";
    const items = [];

    for (const { sourceNodeId, targetNodeId } of data.edges) {
      if ((incoming ? targetNodeId : sourceNodeId) !== issueId) continue;
      const id = incoming ? sourceNodeId : targetNodeId;
      const target = this.connectionTarget(data, id);
      if (!target?.title) continue;

      items.push(html`
        <button
          class="row"
          type="button"
          ${this.hint(`${incoming ? "in" : "out"}:${id}`, target.title)}
          @click=${target.open}
        >
          ${inlineIcon(incoming ? "ArrowDownLeft" : "ArrowUpRight", "", "small")}
          ${target.icon}
          <bdi>${target.title}</bdi>
          ${target.closedAt ? inlineIcon("CircleCheck", message(copy.closed), "small") : nothing}
          ${inlineIcon("ChevronRight", "", "small next")}
        </button>
      `);
    }

    if (!items.length) return nothing;
    return html`<section><h4>${message(copy[direction])}</h4>${items}</section>`;
  }

  private connectionTarget(data: IssueDetail, id: string) {
    const issue = data.neighbors.find((item) => item.issueId === id);
    if (issue) {
      return {
        title: issue.title,
        closedAt: issue.closedAt,
        open: () => void this.read(issue.issueId),
      };
    }

    const list = data.lists.find((item) => item.listId === id);
    if (list) {
      return {
        title: list.name,
        icon: inlineIcon("List", message(copy.list), "small"),
        open: () => this.locateList(list.listId),
      };
    }

    const box = data.boxes.find((item) => item.boxId === id);
    if (!box) return null;
    return {
      title: box.name,
      icon: inlineIcon("Group", message(copy.box), "small"),
      open: () => this.locateBox(box.boxId),
    };
  }

  private scheduleRow(schedule: Schedule) {
    const { scheduleId, name } = schedule;
    const rows = conditions(schedule, true);
    const summary = schedule.recurrence ? rows.slice(0, 2) : rows.slice(-1);

    return html`
      <button
        class="row"
        type="button"
        ${this.hint(`schedule:${scheduleId}`, name)}
        @click=${() => this.openSchedule(scheduleId)}
      >
        ${inlineIcon("CalendarClock", "", "small")}
        <bdi>${name}<small>${schedule.botName ? html`<bdi>${schedule.botName}</bdi> · ` : nothing}${summary.map(([, value]) => value).join(" · ")}</small></bdi>
        ${this.scheduleIndicator(scheduleId)}
      </button>
    `;
  }

  private scheduleBody(schedule: ScheduleDetail) {
    const prompt = message(copy.prompt);
    const owner = this.schedules.find(
      (row) => row.botId === this.scheduleRead.owner,
    );
    const fields = [
      ...scheduleOwner(owner?.botName),
      ...conditions(schedule, false),
    ];

    return html`
      <h3><bdi>${schedule.name}</bdi></h3>
      <dl>
        ${fields.map(
          ([name, value]) => html`
            <div>
              <dt>${name}</dt>
              <dd><bdi>${value}</bdi></dd>
            </div>`,
        )}
      </dl>
      ${this.versionLinks(schedule)}
      <div class="prompt">
        <h4>${prompt}</h4>
        <caffold-copy-value
          ${drawn(this.promptCopy)}
          .value=${schedule.prompt}
          .label=${prompt}
        ></caffold-copy-value>
      </div>
      ${this.markdown()}
    `;
  }

  private versionLinks(schedule: ScheduleDetail) {
    const links = versions(schedule);
    if (!links.length) return nothing;

    return html`
      <section class="versions">
        ${links.map(
          (link) => html`
            <button
              class="row"
              type="button"
              ${this.hint(`version:${link.id}`, link.label)}
              @click=${() => this.openSchedule(link.id)}
            >
              ${inlineIcon(link.icon, "", "small")}
              <bdi>${link.label}</bdi>
              ${this.scheduleIndicator(link.id)}
            </button>`,
        )}
      </section>
    `;
  }

  private scheduleIndicator(id: string) {
    if (this.scheduleRead.spinningId !== id)
      return inlineIcon("ChevronRight", "", "small next");

    return html`
      <span class="small indicator" aria-hidden="true">
        <span class="spinner"></span>
      </span>
    `;
  }

  private confirm() {
    const cancel = message(copy.cancel),
      remove = message(copy.remove);
    return html`<caffold-form-dialog ${drawn(this.confirmation)} danger .busy=${this.deleting} .heading=${message(copy.question)}
      .keyboardId=${`${this.workspaceId}:delete-issue`} @cancel=${(
        e: Event,
      ) => {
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
