import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  type ActionHintPull,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  getServerSettings,
  type PreviewCatalog,
  type PreviewGroup,
  previewCatalogPath,
  readPreviewCatalog,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { isolateText, message, messageParts } from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "#components/loading-text.js";
import {
  type CaffoldPreviewList,
  type PreviewRemoval,
  previewListMessage,
} from "../../components/preview-list.js";
import "../components/alert.js";
import "../components/detail-list.js";
import { settingsSectionTitle } from "../sections.js";
import "./components/proxy-port.js";
import type {
  CaffoldSettingsPreviewProxyPort,
  PreviewProxyPortSaved,
} from "./components/proxy-port.js";
import { copy } from "./page.locale.js";

import styles from "./page.css.js";

/**
 * One snapshot of the registered previews and the saved proxy port each time
 * Settings shows this page, and another after that port changes their links.
 */
@customElement("caffold-settings-previews-page")
export class CaffoldSettingsPreviewsPage extends CaffoldElement {
  static override styles = styles;

  @state() private accessor active = false;
  @state() private accessor catalog: PreviewCatalog | null = null;
  @state() private accessor proxyPort: number | null = null;
  @state() private accessor error: "readError" | PreviewRemoval["warning"] =
    null;

  private read: AbortController | undefined;
  private readonly port = new DrawnRef<HTMLDivElement>(this);
  private readonly proxyPortCard =
    new DrawnRef<CaffoldSettingsPreviewProxyPort>(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly lists = new DrawnRefs<CaffoldPreviewList>(this);

  async activate() {
    if (this.active) return;
    this.active = true;
    await this.load();
  }

  // Replaces a read in flight, which may not know of the latest change.
  private async load() {
    this.read?.abort();
    const read = new AbortController();
    this.read = read;

    try {
      const [catalog, settings] = await Promise.all([
        readPreviewCatalog(read.signal),
        getServerSettings(),
      ]);
      if (read.signal.aborted) return;
      this.catalog = catalog;
      this.proxyPort = settings.previewProxyPort;
    } catch {
      if (read.signal.aborted) return;
      this.error = "readError";
    }
    this.read = undefined;
  }

  deactivate() {
    this.active = false;
    this.read?.abort();
    this.read = undefined;
    this.proxyPortCard.value?.deactivate();
    for (const group of this.catalog?.groups ?? []) {
      this.lists.get(groupKey(group))?.deactivate();
    }
    this.catalog = null;
    this.error = null;
  }

  override disconnectedCallback() {
    this.deactivate();
    super.disconnectedCallback();
  }

  protected override updated() {
    this.lists.prune();
  }

  actionHintScope({
    scopeId = "settings:previews",
    clipRoots = [],
    ...pull
  }: ActionHintPull = {}) {
    const port = this.port.value;
    const shown = {
      ...pull,
      clipRoots: port ? [port, ...clipRoots] : clipRoots,
    };
    return mergeActionHintScopes(
      this.proxyPortCard.value?.actionHintScope({
        ...shown,
        scopeId: `${scopeId}:proxy-port`,
      }),
      ...(this.catalog?.groups ?? []).map((group) => {
        const key = groupKey(group);
        return this.lists.get(key)?.actionHintScope({
          ...shown,
          scopeId: `${scopeId}:${key}`,
        });
      }),
    );
  }

  keyboardNavigationContexts() {
    return [
      ...(this.proxyPortCard.value?.keyboardNavigationContexts() ?? []),
      ...(this.catalog?.groups ?? []).flatMap(
        (group) =>
          this.lists.get(groupKey(group))?.keyboardNavigationContexts() ?? [],
      ),
    ];
  }

  scrollSurfaceScope({
    scopeId = "settings:previews",
    label = settingsSectionTitle("previews"),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  override render() {
    const details = this.catalog
      ? html`<caffold-settings-detail-list
          .rows=${serverRows(this.catalog.server)}
        ></caffold-settings-detail-list>`
      : nothing;
    const proxyPort = this.catalog
      ? html`<caffold-settings-preview-proxy-port
          ${drawn(this.proxyPortCard)}
          .port=${this.proxyPort}
          @caffold:preview-proxy-port-saved=${this.proxyPortSaved}
        ></caffold-settings-preview-proxy-port>`
      : nothing;
    const alert = this.error
      ? html`<caffold-settings-alert>${previewListMessage(this.error)}</caffold-settings-alert>`
      : nothing;

    return html`
      <div class="settings-content-scroll" tabindex="-1"
        ${drawn(this.port)}
        ${this.surfaces.surface({ id: "scroll", clipRoots: () => [this, this.port.value] })}
      >
        <div class="settings-content-section">
          <header>
            <p>${message(copy.intro)}</p>
            ${details}
          </header>
          ${proxyPort}
          <section>
            ${alert}
            ${this.contents()}
          </section>
        </div>
      </div>
    `;
  }

  private contents() {
    if (!this.catalog) {
      if (this.error || !this.active) return nothing;
      return html`<caffold-loading-text>${previewListMessage("loading")}</caffold-loading-text>`;
    }
    const { groups } = this.catalog;
    const count = groups.reduce((sum, group) => sum + group.items.length, 0);
    const heading = messageParts(copy.registered, {
      count: html`<bdi dir="ltr">(${count})</bdi>`,
    });

    const list = groups.length
      ? repeat(groups, groupKey, (group) => this.group(group))
      : html`<div class="empty">
          <p>${previewListMessage("empty")}</p>
          <p>${message(copy.request)}</p>
        </div>`;

    return html`
      <h2 aria-live="polite">${heading}</h2>
      ${list}
    `;
  }

  private group(group: PreviewGroup) {
    return html`
      <section class="group">
        <h3>
          ${inlineIcon(group.kind === "bot" ? "Bot" : "ListTodo", "", "icon")}
          <span>${message(copy[group.kind])}</span>
          <bdi>${group.name}</bdi>
        </h3>
        <caffold-preview-list
          ${drawn(this.lists.of(groupKey(group)))}
          .path=${previewCatalogPath}
          .rows=${group.items}
          @caffold:preview-removal=${this.removed}
        ></caffold-preview-list>
      </section>
    `;
  }

  private removed({ detail }: CustomEvent<PreviewRemoval>) {
    if (!this.catalog) return;
    this.error = detail.warning;
    if (detail.warning === "deleteError") return;

    const groups = this.catalog.groups.flatMap((group) => {
      const items = group.items.filter(
        (item) => item.previewId !== detail.previewId,
      );
      if (items.length === group.items.length) return [group];
      return items.length ? [{ ...group, items }] : [];
    });
    this.catalog = { ...this.catalog, groups };
    this.port.value?.focus();
    if (this.read) void this.load();
  }

  private proxyPortSaved({ detail }: CustomEvent<PreviewProxyPortSaved>) {
    this.proxyPort = detail.port;
    this.error = null;
    if (detail.port === null) this.port.value?.focus();
    void this.load();
  }
}

function groupKey(group: PreviewGroup) {
  return `${group.kind}:${group.id}`;
}

function serverRows(server: PreviewCatalog["server"]) {
  const unavailable = message(copy.unavailable);
  const remote = server?.remote;
  let remoteAddress = unavailable;
  if (remote?.state === "off") remoteAddress = message(copy.off);
  if (remote?.state === "ready") remoteAddress = isolateText(remote.url, "ltr");

  return [
    {
      key: "server",
      label: message(copy.server),
      value: server ? message(copy.running) : unavailable,
      state: server ? "positive" : "negative",
    },
    {
      key: "local",
      label: message(copy.local),
      value: server ? isolateText(server.localUrl, "ltr") : unavailable,
    },
    {
      key: "tailscale",
      label: message(copy.tailscale),
      value: remoteAddress,
    },
  ];
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-previews-page": CaffoldSettingsPreviewsPage;
  }
}
