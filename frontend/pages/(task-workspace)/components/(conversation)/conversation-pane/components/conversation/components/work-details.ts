import { html, nothing, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  emptyActionHintScope,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { TaskEvent } from "#app/api.js";
import { displayLocale, message as translate } from "#app/localization.js";
import {
  eventIdentityKey,
  fileChangePathPresentations,
  sortEventsChronologically,
  taskEventAnchorMs,
  taskEventPositionIndex,
} from "#app/pages/(task-workspace)/task-events.js";
import {
  formatDate,
  formatStatus,
  otherWorkPresentation,
  type TaskFilePath,
  taskEventObservedMs,
} from "#app/pages/(task-workspace)/task-format.js";
import {
  emptyScrollSurfaceScope,
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  ScrollSurfaces,
} from "#app/scroll-scope.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import { type UserMessageEntry, userMessageEntry } from "../entries.js";
import { groupRuns, type RunKind, runGroupIdentity } from "../runs.js";
import { copy } from "./work-details.locale.js";
import "./assistant-message.js";
import type { CaffoldAssistantMessage } from "./assistant-message.js";
import "./changed-files.js";
import "./command.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { CaffoldCommand } from "./command.js";
import "./event-capsule.js";
import "./run-group.js";
import type { CaffoldRunGroup } from "./run-group.js";
import "./tool-call.js";
import type { CaffoldToolCall } from "./tool-call.js";
import "./user-message.js";
import type { CaffoldUserMessage } from "./user-message.js";

import styles from "./work-details.css.js";

const CHEVRON = "task-work-details-chevron-icon";

// Which disclosures of each finished turn's work were left open, by work
// identity and disclosure key. The work is drawn anew when its Task is opened
// again; it should still be open or closed as the person left it.
const disclosureStateByIdentity = new Map<string, Map<string, boolean>>();

export interface WorkDetailsDisclosureIntentDetail {
  identity: string;
  key: string;
  open: boolean;
}

// One entry of a finished turn's work, in the order the turn did it.
type WorkItem =
  | { kind: "message"; key: string; identity: string; event: TaskEvent }
  | (UserMessageEntry & { key: string })
  | { kind: "command"; key: string; identity: string; event: TaskEvent }
  | { kind: "tool-call"; key: string; identity: string; event: TaskEvent }
  | {
      kind: "run-group";
      key: string;
      identity: string;
      runKind: RunKind;
      events: TaskEvent[];
    }
  | {
      kind: "file-change";
      key: string;
      identity: string;
      event: TaskEvent;
      text: string;
      files: TaskFilePath[];
    }
  | {
      kind: "shell";
      key: string;
      event: TaskEvent;
      label: string;
      text: string;
      tone: "danger" | "neutral";
    }
  | { kind: "other"; key: string; event: TaskEvent };

// A finished turn's work, folded behind one disclosure that says how long the
// turn worked and how many updates it made.
@customElement("caffold-work-details")
export class CaffoldWorkDetails extends CaffoldElement {
  @property({ attribute: false })
  accessor taskRoot: string | null = null;
  @property({ attribute: false })
  accessor imagesActive = true;
  @property({ attribute: false })
  accessor identity = "";
  @property({ attribute: false })
  accessor label = "";
  @property({ attribute: false, hasChanged: changedEventList })
  accessor events: TaskEvent[] = [];
  @property({ attribute: false })
  accessor filePathPresentationBase = "";

  static override styles = styles;

  private items: WorkItem[] = [];
  private itemsLocale = displayLocale();

  private readonly hints = new ActionHints(this, {
    clipRoots: () => [this],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly details = new DrawnRef<HTMLDetailsElement>(this);
  private readonly summary = new DrawnRef<HTMLElement>(this);
  private readonly chevron = new DrawnRef<HTMLElement>(this);
  private readonly body = new DrawnRef<HTMLDivElement>(this);
  // Each item's command, command group, tool call, or message, by kind and
  // identity.
  private readonly parts = new DrawnRefs<WorkItemPart>(this);

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.rememberDisclosureState();
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (
      changed.has("events") ||
      changed.has("filePathPresentationBase") ||
      this.itemsLocale !== displayLocale()
    ) {
      this.itemsLocale = displayLocale();
      this.items = workItems(this.events, this.filePathPresentationBase);
    }
  }

  // Keep a visited body while this disclosure is mounted, including
  // its native scroll positions. A closed summary needs no child views.
  private openedIdentity?: string;

  // The summary toggles the native disclosure; drawing again keeps what the
  // person chose.
  override render() {
    const open =
      disclosureStateByIdentity.get(this.identity)?.get("root") ?? false;
    const label = this.label.trim() || translate(copy.workDetails);
    const count = this.items.length;
    const body =
      open || this.openedIdentity === this.identity ? this.items : [];
    const outputs = outputOrdinals(body);
    const parts = {
      parts: this.parts,
      taskRoot: this.taskRoot,
      imagesActive: this.imagesActive,
      surfaces: this.surfaces,
      clipRoots: () => [this, this.body.value],
    };

    return html`
      <details
        ${drawn(this.details)}
        data-work-details-disclosure-key="root"
        ?open=${open}
        @toggle=${this.followDisclosure}
      >
        <summary
          ${drawn(this.summary)}
          ${this.hints.disclosure({
            id: `disclosure:${encodeURIComponent(this.identity)}:root`,
            label: `${open ? translate(copy.collapse) : translate(copy.expand)} ${
              label
            }`,
            action: ACTION_HINT_ACTION.DISCLOSURE_TOGGLE,
            anchor: () => this.chevron.value,
            when: Boolean(this.identity),
          })}
          @click=${this.toggleDisclosure}
        >
          <span class="task-work-details-label">
            <span class="task-work-details-label-text">${label}</span>
            <span
              ${drawn(this.chevron)}
              class="task-work-details-chevron"
              aria-hidden="true"
            >
              ${inlineIcon(
                "ChevronRight",
                translate(copy.collapsed),
                `${CHEVRON} task-work-details-chevron-collapsed`,
              )}
              ${inlineIcon(
                "ChevronDown",
                translate(copy.expanded),
                `${CHEVRON} task-work-details-chevron-expanded`,
              )}
            </span>
          </span>
          <span class="task-work-details-count">${count === 1 ? translate(copy.count1Update) : translate(copy.countUpdates, { count })}</span>
        </summary>
        <div ${drawn(this.body)} class="task-work-details-body">${repeat(
          body,
          (item) => item.key,
          (item) => workItemTemplate(item, outputs.get(item.key) ?? 0, parts),
        )}</div>
      </details>
    `;
  }

  override updated(changed: PropertyValues<this>) {
    this.parts.prune();
    if (this.disclosureOpen()) this.openedIdentity = this.identity;
    if (changed.has("identity")) {
      this.dataset.workDetailsIdentity = this.identity;
    }
  }

  protected override async getUpdateComplete() {
    const complete = await super.getUpdateComplete();
    if (this.disclosureOpen()) {
      await Promise.all(
        this.items.map((item) =>
          item.kind === "run-group"
            ? this.parts.get(`run-group:${item.identity}`)?.updateComplete
            : undefined,
        ),
      );
    }
    return complete;
  }

  get markdownLoading() {
    return (
      this.disclosureOpen() &&
      this.items.some((item) => {
        if (item.kind !== "message") return false;
        const part = this.parts.get(`message:${item.identity}`);
        return part && "markdownLoading" in part && part.markdownLoading;
      })
    );
  }

  disclosureOpen(key = "root") {
    return Boolean(this.disclosure(key)?.open);
  }

  disclosureAnchorTop(key = "root") {
    return key === "root"
      ? (this.summary.value?.getBoundingClientRect().top ?? null)
      : null;
  }

  actionHintScope({
    scopeId = "",
    clipRoots = [],
    ...pull
  }: ActionHintPull = {}) {
    const own = this.hints.scope({ ...pull, scopeId, clipRoots });
    const body = this.body.value;
    if (!body) {
      return emptyActionHintScope();
    }
    const childClipRoots = [this, body, ...clipRoots];
    return mergeActionHintScopes(
      own,
      ...this.items.map((item) =>
        "identity" in item
          ? this.parts.get(`${item.kind}:${item.identity}`)?.actionHintScope({
              scopeId: `${scopeId}:${item.kind}:${item.identity}`,
              clipRoots: childClipRoots,
            })
          : null,
      ),
    );
  }

  scrollSurfaceScope({
    scopeId = "",
    clipRoots = [],
    ...pull
  }: ScrollSurfacePull = {}) {
    const own = this.surfaces.scope({ ...pull, scopeId, clipRoots });
    const body = this.body.value;
    if (!body || !this.details.value?.open) {
      return emptyScrollSurfaceScope();
    }
    const childClipRoots = [this, body, ...clipRoots];
    return mergeScrollSurfaceScopes(
      own,
      ...this.items.map((item) =>
        item.kind === "message" || item.kind === "user-message"
          ? (
              this.parts.get(`${item.kind}:${item.identity}`) as
                | CaffoldAssistantMessage
                | CaffoldUserMessage
                | undefined
            )?.scrollSurfaceScope({
              scopeId: `${scopeId}:${item.kind}:${item.identity}`,
              clipRoots: childClipRoots,
            })
          : null,
      ),
    );
  }

  private toggleDisclosure(event: Event) {
    const summary = event.currentTarget;
    const disclosure =
      summary instanceof Element ? summary.parentElement : null;
    if (!(disclosure instanceof HTMLDetailsElement)) {
      return;
    }
    const key = disclosure.dataset.workDetailsDisclosureKey ?? "";
    const open = !disclosure.open;
    // Prepare the body for the native toggle without changing the open
    // attribute before the browser handles the click.
    if (open) {
      this.openedIdentity = this.identity;
      this.requestUpdate();
    }
    this.dispatchEvent(
      new CustomEvent<WorkDetailsDisclosureIntentDetail>(
        "caffold:work-details-disclosure-intent",
        {
          bubbles: true,
          composed: true,
          detail: { identity: this.identity, key, open },
        },
      ),
    );
  }

  // The disclosure has opened or closed, so its Action Hint says the other.
  private followDisclosure() {
    this.rememberDisclosureState();
    this.requestUpdate();
  }

  private disclosure(key: string) {
    return key === "root" ? this.details.value : undefined;
  }

  private disclosureState() {
    const identity = this.identity;
    if (!identity) {
      return new Map<string, boolean>();
    }
    let state = disclosureStateByIdentity.get(identity);
    if (!state) {
      state = new Map();
      disclosureStateByIdentity.set(identity, state);
    }
    return state;
  }

  private rememberDisclosureState() {
    if (!this.hasUpdated || !this.identity) {
      return;
    }
    const disclosure = this.details.value;
    if (
      disclosure &&
      (disclosure.open || disclosureStateByIdentity.has(this.identity))
    ) {
      this.disclosureState().set("root", disclosure.open);
    }
  }
}

type WorkItemPart =
  | CaffoldCommand
  | CaffoldRunGroup
  | CaffoldToolCall
  | CaffoldAssistantMessage
  | CaffoldUserMessage;

// Where an item's parts are kept and how its printed output scrolls.
interface WorkItemParts {
  taskRoot: string | null;
  imagesActive: boolean;
  parts: DrawnRefs<WorkItemPart>;
  surfaces: ScrollSurfaces;
  clipRoots: () => Array<Element | undefined>;
}

// The place of each item's printed output among all of the turn's, which its
// Scroll surface is numbered by.
function outputOrdinals(items: WorkItem[]) {
  const ordinals = new Map<string, number>();
  for (const item of items) {
    if ((item.kind === "file-change" || item.kind === "shell") && item.text) {
      ordinals.set(item.key, ordinals.size + 1);
    }
  }
  return ordinals;
}

function workItemTemplate(
  item: WorkItem,
  output: number,
  { parts, surfaces, clipRoots, taskRoot, imagesActive }: WorkItemParts,
) {
  const printed = (label: string, text: string) =>
    text
      ? html`<pre
          ${surfaces.surface({
            id: `raw:${output}`,
            label: () =>
              translate(copy.labelOutputOutput, {
                label: label || translate(copy.workDetails),
                output,
              }),
            axes: ["horizontal"],
            clipRoots,
          })}
        >${text}</pre>`
      : nothing;

  if (item.kind === "message") {
    // A message the agent wrote reads as prose wherever it appears, so a
    // folded turn mounts the same component the conversation shows inline.
    // Only the placement differs.
    return html`<article
      class="task-work-details-item task-work-details-message"
      data-event-type="assistant_message"
      data-message-work-identity=${item.identity}
    >
      <caffold-assistant-message
        .taskRoot=${taskRoot}
        .imagesActive=${imagesActive}
        ${drawn(parts.of(`message:${item.identity}`))}
        .event=${item.event}
      ></caffold-assistant-message>
    </article>`;
  }
  if (item.kind === "user-message") {
    return html`<article
      class="task-work-details-item task-work-details-message"
      data-event-type="user_message"
    >
      <caffold-user-message
        .taskRoot=${taskRoot}
        .imagesActive=${imagesActive}
        ${drawn(parts.of(item.key))}
        .text=${item.text}
        .attachments=${item.attachments}
        .time=${item.time}
        .sentByAgent=${item.sentByAgent}
        .taskId=${item.taskId}
        .fileLinks=${item.fileLinks}
      ></caffold-user-message>
    </article>`;
  }
  if (item.kind === "command") {
    return html`<article
      class="task-work-details-item task-work-details-command"
      data-event-type="command_execution"
      data-command-work-identity=${item.identity}
    >
      <caffold-command
        ${drawn(parts.of(`command:${item.identity}`))}
        .event=${item.event}
      ></caffold-command>
    </article>`;
  }
  if (item.kind === "tool-call") {
    return html`<article
      class="task-work-details-item task-work-details-tool-call"
      data-event-type="tool_call"
      data-tool-call-work-identity=${item.identity}
    >
      <caffold-tool-call
        ${drawn(parts.of(`tool-call:${item.identity}`))}
        .event=${item.event}
      ></caffold-tool-call>
    </article>`;
  }
  if (item.kind === "run-group") {
    return html`<article
      class="task-work-details-item task-work-details-run-group"
      data-event-type=${
        item.runKind === "command" ? "command_execution" : "tool_call"
      }
      data-run-group-work-identity=${item.identity}
    >
      <caffold-run-group
        ${drawn(parts.of(`run-group:${item.identity}`))}
        .identity=${item.identity}
        .runKind=${item.runKind}
        .events=${item.events}
      ></caffold-run-group>
    </article>`;
  }
  if (item.kind === "file-change") {
    return html`<article
      class="task-work-details-item"
      data-event-type="file_change"
      data-tool-tone="neutral"
      data-file-change-work-identity=${item.identity}
    >
      <header>
        <strong>${translate(copy.filesChanged)}</strong>
        ${observedTime(item.event)}
      </header>
      ${printed(translate(copy.filesChanged), item.text)}
      <caffold-changed-files
        .files=${item.files}
      ></caffold-changed-files>
    </article>`;
  }
  if (item.kind === "shell") {
    return html`<article
      class="task-work-details-item"
      data-event-type=${item.event.type}
      data-tool-tone=${item.tone}
    >
      <header>
        <strong>${item.label}</strong>
        ${observedTime(item.event)}
      </header>
      ${printed(item.label, item.text)}
    </article>`;
  }
  // The same line the conversation shows while the turn runs.
  return html`<article
    class="task-work-details-item task-work-details-capsule"
    data-event-type=${item.event.type}
  >
    <caffold-event-capsule
      .event=${item.event}
    ></caffold-event-capsule>
  </article>`;
}

function observedTime(event: TaskEvent) {
  const observedMs = taskEventObservedMs(event);
  return observedMs === null
    ? nothing
    : html`<time>${formatDate(observedMs)}</time>`;
}

// Thinking and file changes in a row read as one entry each; other work
// keeps an entry of its own.
function workItems(events: TaskEvent[], filePathPresentationBase: string) {
  const items: WorkItem[] = [];
  let combinedEvents: TaskEvent[] = [];
  let combinedType = "";

  const shell = (
    event: TaskEvent,
    label: string,
    text: string | undefined,
    tone: "danger" | "neutral" = "neutral",
  ) => {
    items.push({
      kind: "shell",
      key: `#${items.length}`,
      event,
      label,
      text: `${text ?? ""}`.trim(),
      tone,
    });
  };

  const fileChange = (
    fileChanges: TaskEvent[],
    latest: TaskEvent,
    text: string,
  ) => {
    const identity = fileChangeWorkIdentity(fileChanges);
    items.push({
      kind: "file-change",
      key: identity,
      identity,
      event: latest,
      text: text.trim(),
      files: fileChangePathPresentations(fileChanges, filePathPresentationBase),
    });
  };

  const flushCombinedEvents = () => {
    const latest = sortEventsChronologically(combinedEvents).at(-1);
    if (combinedType === "reasoning" && latest) {
      shell(
        latest,
        translate(copy.thinking),
        combinedEvents.map(reasoningText).filter(Boolean).join("\n\n"),
      );
    } else if (combinedType === "file_change" && latest) {
      fileChange(
        combinedEvents,
        latest,
        combinedFileChangeText(combinedEvents, latest),
      );
    }
    combinedEvents = [];
    combinedType = "";
  };

  for (const segment of groupRuns(events)) {
    if (segment.group) {
      flushCombinedEvents();
      const identity = runGroupIdentity(segment.kind, segment.group);
      items.push({
        kind: "run-group",
        key: identity,
        identity,
        runKind: segment.kind,
        events: segment.group,
      });
      continue;
    }

    const { event } = segment;
    if (event.type === "reasoning" || event.type === "file_change") {
      if (combinedType && combinedType !== event.type) {
        flushCombinedEvents();
      }
      combinedType = event.type;
      combinedEvents.push(event);
      continue;
    }

    flushCombinedEvents();
    const payload = event.payload ?? {};
    const identity = eventIdentityKey(event) || event.id;
    if (event.type === "assistant_message") {
      items.push({
        kind: "message",
        key: `message:${identity}`,
        identity,
        event,
      });
    } else if (event.type === "user_message") {
      const message = userMessageEntry(event);
      items.push(
        message.kind === "user-message"
          ? { ...message, key: `user-message:${identity}` }
          : { kind: "other", key: identity, event },
      );
    } else if (event.type === "command_execution") {
      items.push({
        kind: "command",
        key: `command:${identity}`,
        identity,
        event,
      });
    } else if (event.type === "plan") {
      shell(event, translate(copy.plan), payload.text);
    } else if (event.type === "tool_call") {
      items.push({
        kind: "tool-call",
        key: `tool-call:${identity}`,
        identity,
        event,
      });
    } else if (event.type === "other_work") {
      const work = otherWorkPresentation(payload);
      shell(event, work.label, work.text, work.tone);
    } else if (event.type === "task_failed") {
      shell(event, translate(copy.error), event.summary, "danger");
    } else {
      items.push({ kind: "other", key: `#${items.length}`, event });
    }
  }
  flushCombinedEvents();
  return items;
}

function reasoningText(event: TaskEvent) {
  const payload = event.payload ?? {};
  const summary = Array.isArray(payload.summary)
    ? payload.summary.filter(Boolean).join("\n\n")
    : "";
  const content = Array.isArray(payload.content)
    ? payload.content.filter(Boolean).join("\n\n")
    : "";
  return [summary, content].filter(Boolean).join("\n\n");
}

function combinedFileChangeText(events: TaskEvent[], latest: TaskEvent) {
  const payload = latest.payload ?? {};
  const latestCount = Array.isArray(payload.paths)
    ? payload.paths.length
    : null;
  const latestSummary =
    typeof latestCount === "number"
      ? latestCount === 1
        ? translate(copy.latestChangedFile)
        : translate(copy.latestChangedFiles, { count: latestCount })
      : "";
  const status = payload.status
    ? translate(copy.latestStatusStatus, {
        status: formatStatus(payload.status),
      })
    : "";
  const updateText =
    events.length === 1
      ? translate(copy.count1FileChangeUpdate)
      : translate(copy.lengthFileChangeUpdates, { length: events.length });
  return [updateText, latestSummary, status].filter(Boolean).join("\n");
}

function fileChangeWorkIdentity(events: TaskEvent[]) {
  const first = events[0];
  return `file-change:${
    eventIdentityKey(first) ||
    [
      first.taskId,
      taskEventAnchorMs(first),
      taskEventPositionIndex(first),
    ].join(":")
  }`;
}

function changedEventList(next: TaskEvent[], previous?: TaskEvent[]) {
  return (
    !previous ||
    next.length !== previous.length ||
    next.some((event, index) => event !== previous[index])
  );
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-work-details": CaffoldWorkDetails;
  }

  interface HTMLElementEventMap {
    "caffold:work-details-disclosure-intent": CustomEvent<WorkDetailsDisclosureIntentDetail>;
  }
}
