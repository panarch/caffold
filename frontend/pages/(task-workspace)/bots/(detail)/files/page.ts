import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type DirectoryListing,
  getWorkspaceFilesRoot,
  listDirectory,
  readFile,
  type TaskResponseError,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { localizedError, message } from "#app/localization.js";
import {
  botFilesRoute,
  type ParsedRoute,
  parentRoute,
} from "#app/navigation-routes.js";
import type { WorkspaceLiveUpdates } from "#app/pages/(task-workspace)/live-updates.js";
import { scopedStyle } from "#app/scoped-style.js";
import { mergeScrollSurfaceScopes } from "#app/scroll-scope.js";
import {
  createRefreshCoordinator,
  subscribeToWatch,
  type WatchChange,
  watchChangeAffectsPath,
} from "#app/watch.js";
import {
  fileNameFromPath,
  fileRepresentationCapabilities,
  imageTypeLabel,
} from "#components/dom.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import "#components/file-list.js";
import type {
  CaffoldFileList,
  OpenEntryDetail,
} from "#components/file-list.js";
import "#components/file-viewer.js";
import type {
  CaffoldReviewFileViewer,
  FileViewerChangeIntentDetail,
  ReadingPosition,
} from "#components/file-viewer.js";
import {
  type FilePlace,
  sourceViewerPresentation,
} from "#components/file-viewer-presentation.js";
import { inlineIcon } from "#components/icons.js";
import "#components/split-view.js";
import type { CaffoldSplitView } from "#components/split-view.js";
import { copy } from "./page.locale.js";

import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import fileHeader from "#app/pages/(task-workspace)/component-styles/file-header.css.js";
import fileListHeading from "#app/pages/(task-workspace)/component-styles/file-list-heading.css.js";
import styles from "./page.css.js";

// A single bot owns this instance. Its route selects the file and view.
// A root lookup serves both panes; once resolved, either can load independently.
@customElement("caffold-bot-files")
export class CaffoldBotFiles extends CaffoldElement {
  static override styles = [
    scopedStyle(compactIconButton, ".tool"),
    scopedStyle(fileHeader, ".file-panes"),
    scopedStyle(fileListHeading, ".file-panes"),
    styles,
  ];

  live!: WorkspaceLiveUpdates;
  private readonly watches = new Map<string, FolderWatch>();
  private rootMissing = false;

  private readonly split = new DrawnRef<CaffoldSplitView>(this);
  private readonly list = new DrawnRef<CaffoldFileList>(this);
  private readonly viewer = new DrawnRef<CaffoldReviewFileViewer>(this);
  private readonly hints = new ActionHints(this);

  private route: ParsedRoute | null = null;
  private place?: FilePlace;
  private rootRequest?: AbortController;
  private listRequest?: AbortController;
  private textRequest?: AbortController;
  private listScroll: { top: number; left: number } | null = null;
  private returningTo = "";
  private reading?: { path: string; view: string; position: ReadingPosition };
  @state() private accessor failed = false;

  override render() {
    return html`
      <div class="file-panes">
        <caffold-split-view
          ${drawn(this.split)}
          storage-key="caffold:pane-width:bot-files"
          collapsed-storage-key="caffold:pane-collapsed:bot-files"
          resizer-label=${message(copy.resizePane)}
          .paneName=${copy.files}
          start-min="220" end-min="360"
        >
          <caffold-file-list slot="list" tabindex="-1" ${drawn(this.list)}
            @caffold:file-list-folders=${this.syncWatches}
            @caffold:open-file=${this.openFile}
            @caffold:refresh-file-list=${this.refresh}
          >
            ${
              this.failed
                ? html`<button slot="header-end" type="button" class="tool"
                      ${this.hints.button({ id: "retry", label: message(copy.retry), action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
                      title=${message(copy.retry)} aria-label=${message(copy.retry)} @click=${this.refresh}
                    >${inlineIcon("RefreshCw", "", "icon")}</button>`
                : nothing
            }
          </caffold-file-list>
          <caffold-review-file-viewer slot="detail" compact-chrome ${drawn(this.viewer)}
            @caffold:close-file-viewer=${this.back}
            @caffold:file-viewer-change-intent=${this.changeView}
          ></caffold-review-file-viewer>
        </caffold-split-view>
      </div>`;
  }

  override firstUpdated() {
    this.viewer.value?.setCloseMode("back");
    this.split.value?.setListName(() => message(copy.files));
  }

  override disconnectedCallback() {
    this.deactivate();
    super.disconnectedCallback();
  }

  // Inactive → active resolves the root. While active, route changes replace
  // only the affected reads. A pending root always uses the latest route.
  open(route: ParsedRoute) {
    this.performUpdate();
    const previous = this.route;
    const fileChanged =
      previous?.path !== route.path || previous?.view !== route.view;
    if (previous && fileChanged) this.remember();
    if (previous?.path !== route.path) {
      this.returningTo = route.path ? "" : (previous?.path ?? "");
      this.list.value?.cancelRequestedReveal();
    }

    this.route = route;
    this.split.value?.setDetailOpen(Boolean(route.path));
    this.list.value?.setSelectedPath(route.path);
    this.updateChoices();

    if (!previous) {
      void this.resolveRoot();
      return;
    }
    if (!this.place) {
      if (this.failed) void this.resolveRoot();
      else if (fileChanged) {
        if (route.path)
          this.viewer.value?.setLoading({
            title: fileNameFromPath(route.path),
          });
        else this.viewer.value?.setEmpty();
      }
      return;
    }

    if (fileChanged) void this.loadFile(this.place);
    if (previous.path !== route.path) {
      this.syncWatches();
      void this.restore();
    }
  }

  deactivate() {
    if (!this.route) return;
    this.remember();
    this.route = null;
    this.syncWatches();
    this.list.value?.cancelRequestedReveal();
    this.list.value?.cancelTreeLoads();
    this.rootRequest?.abort();
    this.listRequest?.abort();
    this.textRequest?.abort();
    this.place = undefined;
    this.split.value?.closeDrawer();
    this.viewer.value?.deactivate();
    this.viewer.value?.setEmpty();
  }

  private remember() {
    const scroll = this.list.value?.captureScroll();
    if (scroll) this.listScroll = scroll;

    const position = this.viewer.value?.readingPosition();
    if (position && this.route?.path && !this.textRequest) {
      this.reading = {
        path: this.route.path,
        view: this.route.view ?? "",
        position,
      };
    }
  }

  // A link can arrive before the list. Open only its ancestors. The tree
  // restores its scroll once visible, then brings the linked row into view.
  private async restore() {
    const route = this.route;
    const list = this.list.value;
    if (!route || !list?.hasCachedDirectory("")) return;
    const current = () => this.route === route;
    await list.updateComplete;
    if (!current()) return;
    if (this.listScroll) list.restoreScroll(this.listScroll);

    const path = route.path || this.returningTo;
    if (!path) return;
    await list.revealPath(path, { isCurrent: current, scroll: true });
    if (current() && this.returningTo) {
      this.returningTo = "";
      requestAnimationFrame(() => {
        if (current() && this.split.value?.listShown()) list.focusPath(path);
      });
    }
  }

  // Watch the root and visible open folders. A file still being read
  // keeps its parent watched even when the reader collapses that branch.
  private syncWatches() {
    const list = this.list.value;
    const place = this.place;
    const folders = new Map<string, string>();
    if (this.route && place && list?.hasCachedDirectory("")) {
      const root = place.rootPath;
      folders.set("", this.rootMissing ? parentPath(root) : root);
      if (!this.rootMissing) {
        const parent = parentPath(this.route.path ?? "");
        if (parent && list.hasCachedDirectory(parent))
          folders.set(parent, join(root, parent));
        for (const path of list.expandedDirectoryPaths())
          folders.set(path, join(root, path));
      }
    }

    const covered = new Map([...folders].slice(0, WATCH_LIMIT));
    for (const [path, watch] of this.watches) {
      if (covered.get(path) !== watch.scope) {
        this.watches.delete(path);
        watch.close();
      }
    }
    for (const [path, scope] of covered) {
      if (!this.watches.has(path)) this.watchFolder(path, scope);
    }
    this.showRefresh();
  }

  private showRefresh() {
    const list = this.list.value;
    const unavailable =
      [...this.watches.values()].some((watch) => watch.unavailable) ||
      Boolean(
        list?.expandedDirectoryPaths().some((path) => !this.watches.has(path)),
      );
    list?.setRefreshVisible(unavailable);
    list?.setRefreshState(unavailable ? "unavailable" : "idle");
  }

  private watchFolder(path: string, scope: string) {
    const watch: FolderWatch = { scope, close: () => {}, unavailable: false };
    this.watches.set(path, watch);
    const current = () => this.watches.get(path) === watch;
    let recheckFile: string | undefined;

    const pending = createRefreshCoordinator(async () => {
      if (!current() || !this.place) return;
      const file = recheckFile;
      recheckFile = undefined;
      await Promise.all([
        path
          ? this.list.value?.refreshDirectory(path)
          : this.loadRoot(this.place),
        file && file === this.route?.path
          ? this.loadFile(this.place, true)
          : null,
      ]);
    });

    const reconcile = (change?: WatchChange) => {
      if (!current() || !this.place || !this.route) return;
      const root = this.place.rootPath;
      if (change && !watchChangeAffectsPath(change, join(root, path))) return;
      if (watch.unavailable) {
        watch.unavailable = false;
        this.showRefresh();
      }
      const file = this.route.path;
      if (
        file &&
        parentPath(file) === path &&
        (!change || watchChangeAffectsPath(change, join(root, file)))
      )
        recheckFile = file;
      void pending.request();
    };

    watch.close = subscribeToWatch(this.live, scope, {
      onReady: () => reconcile(),
      onRecover: () => reconcile(),
      onChange: reconcile,
      onError: () => {
        if (!current() || watch.unavailable) return;
        watch.unavailable = true;
        this.showRefresh();
        void pending.request();
      },
    });
  }

  private refresh() {
    if (!this.route) return;
    if (!this.place) {
      void this.resolveRoot();
      return;
    }
    void this.loadRoot(this.place);
    const list = this.list.value;
    for (const path of list?.expandedDirectoryPaths() ?? [])
      void list?.refreshDirectory(path);
    if (this.route.path) void this.loadFile(this.place, true);
  }

  private async resolveRoot() {
    const workspaceId = this.route?.workspaceId;
    if (!workspaceId) return;

    this.failed = false;
    this.rootRequest?.abort();
    const request = new AbortController();
    this.rootRequest = request;
    if (!this.list.value?.hasCachedDirectory("")) this.list.value?.setLoading();
    if (this.route?.path)
      this.viewer.value?.setLoading({
        title: fileNameFromPath(this.route.path),
      });
    try {
      const { path } = await getWorkspaceFilesRoot(workspaceId, request.signal);
      if (request.signal.aborted) return;
      this.place = {
        rootPath: path,
        get rootName() {
          return message(copy.files);
        },
        showPath: (file) =>
          file.startsWith(`${path}/`) ? file.slice(path.length + 1) : "",
      };
      this.viewer.value?.setPlace(this.place);
      void this.loadRoot(this.place, true);
      void this.loadFile(this.place);
    } catch {
      if (request.signal.aborted) return;
      this.failed = true;
      this.list.value?.setError(localizedError(copy.folderError));
      if (this.route?.path)
        this.viewer.value?.setError(null, localizedError(copy.fileError));
    }
  }

  private async loadRoot(place: FilePlace, resume = false) {
    const list = this.list.value;
    if (!list) return;

    this.listRequest?.abort();
    const request = new AbortController();
    this.listRequest = request;
    const cached = list.hasCachedDirectory("");
    this.failed = false;
    if (cached) list.setRefreshState("refreshing");
    else list.setLoading();
    let directory: DirectoryListing;
    try {
      directory = await listDirectory(place.rootPath, request.signal);
      if (request.signal.aborted) return;
      this.rootMissing = false;
    } catch (error) {
      if (request.signal.aborted) return;
      if ((error as TaskResponseError).code !== "not_found") {
        this.failed = true;
        list.setError(localizedError(copy.folderError));
        this.syncWatches();
        return;
      }
      this.rootMissing = true;
      directory = { path: "", entries: [] };
    }

    const listing = relativeDirectory("", directory);
    const tree = {
      rootPath: "",
      loadDirectory: async (path: string, signal: AbortSignal) => {
        try {
          return relativeDirectory(
            path,
            await listDirectory(join(place.rootPath, path), signal),
          );
        } catch {
          throw localizedError(copy.folderError);
        }
      },
    };
    if (cached) list.updateDirectories([listing], tree);
    else list.setDirectory(listing, tree);

    await list.updateComplete;
    if (request.signal.aborted) return;
    this.syncWatches();
    if (!cached || resume || this.returningTo) void this.restore();
    if (resume && cached) {
      for (const path of list.expandedDirectoryPaths())
        void list.refreshDirectory(path);
    }
  }

  private async loadFile(place: FilePlace, recheck = false) {
    this.textRequest?.abort();
    this.textRequest = undefined;
    const viewer = this.viewer.value;
    const file = this.route?.path;
    if (!viewer || !file) {
      viewer?.setEmpty();
      return;
    }

    const path = join(place.rootPath, file);
    const name = fileNameFromPath(file);
    const { previewKind, documentKind, source } =
      fileRepresentationCapabilities(file);
    const preview = !source || this.route?.view !== "source";
    const position =
      this.reading?.path === file && this.reading.view === this.route?.view
        ? this.reading.position
        : null;

    if (documentKind) {
      viewer.setDocument(
        { path, name, kind: documentKind },
        { recheck, position },
      );
      return;
    }

    if (preview && previewKind === "image") {
      viewer.setImage(
        {
          path,
          name,
          get imageType() {
            return imageTypeLabel(name);
          },
        },
        { recheck },
      );
      return;
    }

    const request = new AbortController();
    this.textRequest = request;
    const presentation = sourceViewerPresentation({ path, name }, place);
    if (!recheck) viewer.setLoading(presentation);
    try {
      const content = await readFile(path, { signal: request.signal });
      if (request.signal.aborted) return;
      const options = recheck ? { preserveScroll: true } : { position };
      if (preview && previewKind === "markdown") {
        viewer.setMarkdown(content, { ...options, imageRoot: place.rootPath });
      } else {
        viewer.setFile(content, options);
      }
    } catch {
      if (!request.signal.aborted)
        viewer.setError(presentation, localizedError(copy.fileError));
    } finally {
      if (this.textRequest === request) this.textRequest = undefined;
    }
  }

  protected override updateLocalizedContent() {
    this.updateChoices();
  }

  private updateChoices() {
    const file = this.route?.path;
    const capabilities = file ? fileRepresentationCapabilities(file) : null;
    this.viewer.value?.setChangeChoices({
      selected: this.route?.view || "preview",
      choices:
        capabilities?.source && capabilities.previewKind
          ? [
              { value: "source", label: message(copy.source), icon: "CodeXml" },
              { value: "preview", label: message(copy.preview), icon: "Eye" },
            ]
          : [],
    });
  }

  private openFile(event: CustomEvent<OpenEntryDetail>) {
    this.split.value?.closeDrawer();
    this.navigate({ path: event.detail.path });
  }

  private changeView(event: CustomEvent<FileViewerChangeIntentDetail>) {
    this.navigate({
      path: this.route?.path,
      view: event.detail.representation,
    });
  }

  private back() {
    if (this.route) this.requestRoute(parentRoute(this.route));
  }

  private navigate(selection: Pick<ParsedRoute, "path" | "view">) {
    if (this.route?.workspaceId)
      this.requestRoute(
        botFilesRoute(this.route.workspaceId, {
          ...selection,
          botId: this.route.botId,
        }),
      );
  }

  private requestRoute(route: ParsedRoute | null) {
    if (!route) return;
    this.dispatchEvent(
      new CustomEvent("caffold:request-tasks-route", {
        bubbles: true,
        composed: true,
        detail: { route },
      }),
    );
  }

  sidePane() {
    return this.split.value?.sidePane() ?? null;
  }

  actionHintScope(scopeId: string) {
    const split = this.split.value;
    const clipRoots = [this];
    return mergeActionHintScopes(
      split?.actionHintScope({
        scopeId: `${scopeId}:split`,
        clipRoots,
        actionId: ACTION_HINT_ACTION.CONTROL_SEPARATOR_FOCUS,
      }),
      split?.listShown() ? this.hints.scope({ scopeId, clipRoots }) : null,
      split?.listShown()
        ? this.list.value?.actionHintScope({
            scopeId: `${scopeId}:files`,
            clipRoots,
            actions: {
              file: ACTION_HINT_ACTION.FILE_OPEN,
              disclosure: ACTION_HINT_ACTION.DISCLOSURE_TOGGLE,
              refresh: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            },
          })
        : null,
      split?.detailShown()
        ? this.viewer.value?.actionHintScope({
            scopeId: `${scopeId}:viewer`,
            clipRoots,
            actions: {
              axis: ACTION_HINT_ACTION.REVIEW_AXIS,
              parent: ACTION_HINT_ACTION.PARENT,
              details: ACTION_HINT_ACTION.FILE_DETAILS_OPEN,
              link: ACTION_HINT_ACTION.LINK_OPEN,
              button: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            },
          })
        : null,
    );
  }

  keyboardNavigationContexts(scopeId: string) {
    return this.split.value?.detailShown()
      ? (this.viewer.value?.keyboardNavigationContexts({ scopeId }) ?? [])
      : [];
  }

  scrollSurfaceScope() {
    const split = this.split.value;
    const scopeId = `bot:${this.route?.workspaceId}`;
    return mergeScrollSurfaceScopes(
      split?.listShown()
        ? this.list.value?.scrollSurfaceScope({
            scopeId: `${scopeId}:files`,
            clipRoots: [this],
          })
        : null,
      split?.detailShown()
        ? this.viewer.value?.scrollSurfaceScope({
            scopeId: `${scopeId}:viewer`,
            clipRoots: [this],
          })
        : null,
    );
  }
}

// Server snapshots admit at most 64 Watch subscriptions. Keep an
// oversized tree usable through manual refresh without breaking the stream.
const WATCH_LIMIT = 64;

interface FolderWatch {
  scope: string;
  close: () => void;
  unavailable: boolean;
}

// Every level uses paths relative to the Bot's files/ folder. Omit the
// workspace path, repository and Git status even for nested repositories.
function relativeDirectory(
  folder: string,
  directory: DirectoryListing,
): DirectoryListing {
  return {
    path: folder,
    entries: directory.entries.map(({ name, kind, supported, isSymlink }) => ({
      name,
      path: join(folder, name),
      kind,
      supported,
      isSymlink,
    })),
  };
}

function parentPath(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

function join(directory: string, name: string) {
  return directory && name ? `${directory}/${name}` : directory || name;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-bot-files": CaffoldBotFiles;
  }
}
