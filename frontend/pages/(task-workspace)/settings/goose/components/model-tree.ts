import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { GooseStatus } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { isolateText, message } from "#app/localization.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import type {
  CaffoldSegmentedControl,
  SegmentedControlIntentDetail,
} from "#components/segmented-control.js";
import "#components/segmented-control.js";
import { copy } from "./model-tree.locale.js";

import styles from "./model-tree.css.js";

type Provider = GooseStatus["providers"][number];
type Model = Provider["models"][number];
export interface VisibilityIntent {
  key: string;
  visible: boolean;
}

@customElement("caffold-goose-model-tree")
export class CaffoldGooseModelTree extends CaffoldElement {
  static override styles = styles;
  @property({ attribute: false }) accessor providers: Provider[] = [];
  @property({ type: Boolean }) accessor locked = false;
  @state() private accessor filter = "";
  @state() private accessor view: "all" | "shown" = "all";
  @state() private accessor expanded = new Set<string>();
  // Both filters open matching providers without changing the full tree.
  @state() private accessor collapsedMatches = new Set<string>();
  private readonly hints = new ActionHints(this);
  private readonly tabs = new DrawnRef<CaffoldSegmentedControl>(this);
  private readonly input = new DrawnRef<HTMLInputElement>(this);
  private readonly tools = new DrawnRef<HTMLDivElement>(this);

  actionHintScope(pull: ActionHintPull = {}) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      this.tabs.value?.actionHintScope({
        ...pull,
        scopeId: `${pull.scopeId}:view`,
        actionId: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
      }),
    );
  }

  protected override willUpdate() {
    // A successful save can remove the focused row from Shown.
    const row = this.shadowRoot?.activeElement;
    if (
      this.view === "shown" &&
      row instanceof HTMLButtonElement &&
      row.value &&
      !this.providers.some((p) =>
        p.models.some((m) => m.key === row.value && shown(m)),
      )
    )
      this.input.value?.focus({ preventScroll: true });
  }

  protected override updated() {
    this.tabs.value?.setSnapshot({
      label: message(copy.view),
      selected: this.view,
      choices: [
        { value: "all", label: message(copy.all), icon: "ListTree" },
        { value: "shown", label: message(copy.shown), icon: "ListChecks" },
      ],
    });
  }

  private get filtering() {
    return this.view === "shown" || !!this.filter.trim();
  }

  private selectView(event: CustomEvent<SegmentedControlIntentDetail>) {
    const view = event.detail.value;
    if ((view !== "all" && view !== "shown") || this.view === view) return;
    this.view = view;
    this.search(this.filter);
  }

  private search(text: string) {
    this.filter = text;
    this.collapsedMatches = new Set();
    const tools = this.tools.value;
    if (
      tools &&
      tools.getBoundingClientRect().top > this.getBoundingClientRect().top
    ) {
      this.scrollIntoView({ block: "start" });
    }
  }

  private toggle(id: string) {
    const state = this.filtering ? "collapsedMatches" : "expanded";
    const next = new Set(this[state]);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this[state] = next;
  }

  private change(model: Model) {
    if (this.locked || model.visibility === "default") return;
    this.dispatchEvent(
      new CustomEvent<VisibilityIntent>("caffold:goose-visibility-intent", {
        detail: { key: model.key, visible: !shown(model) },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private group(
    id: string,
    label: string,
    models: Model[],
    provider?: Provider,
  ) {
    const open = this.filtering
      ? !this.collapsedMatches.has(id)
      : this.expanded.has(id);
    const selected = models.filter(shown);
    const summary =
      !open && selected.length
        ? selected.length === 1
          ? isolateText(selected[0].name)
          : message(copy.summary, {
              model: isolateText(selected[0].name),
              count: selected.length - 1,
            })
        : "";
    const status =
      provider && provider.state !== "ready"
        ? message(copy[provider.state])
        : "";
    const title = [isolateText(label), summary, status, provider?.lastUpdatedAt]
      .filter(Boolean)
      .join(" · ");
    return {
      open,
      header: html`<button type="button" aria-expanded=${open ? "true" : "false"} title=${title}
        ${this.hints.button({ id, label, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
        @click=${() => this.toggle(id)}>
        <span class="icon">${inlineIcon(open ? "ChevronDown" : "ChevronRight", "")}</span>
        <span class="title">
          <bdi class="name">${label}</bdi>
          ${summary ? html`<span class="summary">${summary}</span>` : nothing}
          ${status ? html`<span class="status">${status}</span>` : nothing}
        </span>
        <span class="count" ?data-shown=${!!selected.length}>
          ${selected.length ? inlineIcon("Check", "") : nothing}
          <bdi dir="ltr">${selected.length}/${models.length}</bdi>
        </span>
      </button>`,
    };
  }

  private rows(models: Model[]) {
    return repeat(
      models,
      (m) => m.key,
      (m) => {
        const fixed = m.visibility === "default";
        const checked = shown(m);
        const label =
          m.id === m.name
            ? isolateText(m.name)
            : `${isolateText(m.name)} · ${isolateText(m.id, "ltr")}`;
        return html`<div class="branch">
          <button class="model" type="button" value=${m.key} title=${label} aria-pressed=${checked ? "true" : "false"} aria-disabled=${this.locked || fixed ? "true" : "false"}
            ${this.hints.button({ id: `model:${m.key}`, label, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE, when: !this.locked && !fixed })}
            @click=${() => this.change(m)}>
            <span class="icon" aria-hidden="true">${inlineIcon(checked ? "SquareCheck" : "Square", "")}</span>
            <span class="title">
              <bdi class="name">${m.name}</bdi>
              ${m.name === m.id ? nothing : html`<bdi class="detail" dir="ltr">${m.id}</bdi>`}
            </span>
            ${fixed ? html`<span class="default">${message(copy.defaultModel)}</span>` : nothing}
          </button>
        </div>`;
      },
    );
  }

  private branches(models: Model[], provider: Provider) {
    if (this.view === "shown") return this.rows(models.filter(shown));
    return repeat(
      groups(models),
      ([prefix]) => prefix,
      ([prefix, children]) => {
        if (!prefix) return this.rows(children);
        const group = this.group(
          `prefix:${provider.id}:${prefix}`,
          prefix,
          children,
        );
        return html`<div class="branch">
          ${group.header}
          ${group.open ? html`<div class="children">${this.rows(children)}</div>` : nothing}
        </div>`;
      },
    );
  }

  override render() {
    const words = this.filter.toLowerCase().split(/\s+/).filter(Boolean);
    const count = this.providers.reduce(
      (sum, p) => sum + p.models.filter(shown).length,
      0,
    );
    const providers = this.providers
      .map((provider) => ({
        provider,
        models: words.length
          ? provider.models.filter((m) =>
              words.every((word) =>
                [m.name, m.id, provider.name, provider.id].some((s) =>
                  s.toLowerCase().includes(word),
                ),
              ),
            )
          : provider.models,
      }))
      .filter(({ models }) =>
        this.view === "shown"
          ? models.some(shown)
          : !words.length || models.length,
      );
    const search = message(copy.search);
    return html`<div class="tools" ${drawn(this.tools)}>
      <div class="heading">
        <slot name="title"></slot>
        <caffold-segmented-control ${drawn(this.tabs)} @caffold:segmented-control-intent=${this.selectView}>
          <bdi slot="shown">${count}</bdi>
        </caffold-segmented-control>
      </div>
      <input type="search" ${drawn(this.input)} placeholder=${search} aria-label=${search} .value=${this.filter}
        ${this.hints.textbox({ id: "model-search", label: search, action: ACTION_HINT_ACTION.CONTROL_TEXTBOX_FOCUS })}
        @input=${(e: Event) => this.search((e.currentTarget as HTMLInputElement).value)}>
      </div>
      <slot></slot>
      ${providers.length ? nothing : html`<p role="status">${message(this.view === "shown" && !count ? copy.noneShown : copy.empty)}</p>`}
      ${repeat(
        providers,
        ({ provider }) => provider.id,
        ({ provider, models }) => {
          const group = this.group(
            `provider:${provider.id}`,
            provider.name,
            models,
            provider,
          );
          return html`<div class="branch">
            ${group.header}
            ${group.open ? html`<div class="children">${this.branches(models, provider)}</div>` : nothing}
          </div>`;
        },
      )}`;
  }
}

function shown(model: Model) {
  return model.visibility !== "hidden";
}

function groups(models: Model[]) {
  const byPrefix = new Map<string, Model[]>();
  for (const model of models) {
    const prefix = model.group ?? "";
    const group = byPrefix.get(prefix) ?? [];
    group.push(model);
    byPrefix.set(prefix, group);
  }
  return [...byPrefix].sort(([a], [b]) => a.localeCompare(b));
}

declare global {
  interface HTMLElementEventMap {
    "caffold:goose-visibility-intent": CustomEvent<VisibilityIntent>;
  }
  interface HTMLElementTagNameMap {
    "caffold-goose-model-tree": CaffoldGooseModelTree;
  }
}
