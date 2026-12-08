import { html, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type DirectoryEntry,
  type DirectoryListing,
  listDirectory,
} from "#app/api.js";
import {
  countMessage,
  directionalValue,
  message as translate,
} from "#app/localization.js";
import {
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  ScrollSurfaces,
} from "#app/scroll-scope.js";
import { entryKindLabel } from "../../dom.js";
import {
  type CaffoldFileTree,
  errorFileTreeChildren,
  type FileTreeChildren,
  type FileTreeNode,
  type FileTreeSelectDetail,
  loadingFileTreeChildren,
  readyFileTreeChildren,
  unloadedFileTreeChildren,
} from "../../file-tree.js";
import { inlineIcon } from "../../icons.js";
import { copy } from "./list.locale.js";
import "../../loading-text.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { directoryFileStatus } from "#app/file-status.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "../../drawn-refs.js";
import type { FileTreeLoadChildrenDetail } from "../../file-tree.js";

import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./list.css.js";

export interface OpenEntryDetail {
  path: string;
  entry: DirectoryEntry;
}

// A changed file and its status letter, as git reports it.
export interface FileChange {
  path: string;
  status?: string;
}

const TREE_LOADING_DELAY_MS = 180;

type ListState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; error: Error }
  | { status: "ready"; directory: DirectoryListing };

export type RefreshButtonState = "idle" | "refreshing" | "unavailable";

export interface FileRevealOptions {
  isCurrent: () => boolean;
  scroll: boolean;
}

// The directories of the repository the listed directory belongs to, read as
// the tree opens them.
interface TreeState {
  rootPath: string;
  cache: Map<string, DirectoryListing>;
  loading: Set<string>;
  errors: Map<string, Error>;
  timers: Map<string, number>;
  requests: Map<string, Promise<void>>;
  pendingExpandedPaths: Set<string>;
}

@customElement("caffold-file-list")
export class CaffoldFileList extends CaffoldElement {
  @state()
  private accessor state: ListState = { status: "idle" };
  @state()
  private accessor refreshState: RefreshButtonState = "idle";
  @state()
  private accessor refreshVisible = true;

  static override styles = [
    scopedStyle(compactIconButton, ".file-refresh-button"),
    styles,
  ];

  private selectedPath = "";
  private keyByPath = new Map<string, string>();
  private statusByPath: ReadonlyMap<string, string> = new Map();
  private treeState: TreeState | null = null;
  // The tree is handed its model again once the list it shows is drawn, and a
  // directory shown anew starts at its top.
  private modelPending = false;
  private scrollToTop = false;
  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly tree = new DrawnRef<CaffoldFileTree>(this);

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.clearTreeLoadingTimers();
  }

  override render() {
    const state = this.state;
    const tree = html`<caffold-file-tree
      use-direction-setting
      ${drawn(this.tree)}
      @caffold:file-tree-select=${this.openTreeEntry}
      @caffold:file-tree-load-children=${this.loadTreeChildren}
    ></caffold-file-tree>`;
    // One heading stays through loading, a failure, and the listing, so what
    // the owner puts at its end keeps its place and focus.
    let panelClass = "file-list-panel";
    let content = tree;
    let actions: TemplateResult | typeof nothing = nothing;
    let gitSummary: TemplateResult | typeof nothing = nothing;
    if (state.status === "loading") {
      content = html`<p class="surface-message"><caffold-loading-text>${translate(copy.loadingFiles)}</caffold-loading-text></p>`;
    } else if (state.status === "error") {
      panelClass = "file-list-panel error-panel";
      if (state.error.message) {
        content = html`<p class="surface-message">${state.error.message}</p>`;
      }
    } else if (state.status === "ready") {
      const { directory } = state;
      const git = directory.git;
      const branch = git?.branch ?? translate(copy.detached);
      const entryCount = countMessage(
        directory.entries.length,
        copy.oneEntry,
        copy.entryCount,
      );
      const refreshClass = {
        idle: "file-refresh-button",
        refreshing: "file-refresh-button is-refreshing",
        unavailable: "file-refresh-button is-unavailable",
      }[this.refreshState];
      const refreshTitle =
        this.refreshState === "unavailable"
          ? translate(copy.liveUpdatesUnavailableRefreshManually)
          : translate(copy.refreshFiles);
      const refreshIcon = inlineIcon(
        "RefreshCw",
        translate(copy.refreshFiles),
        "file-refresh-icon",
      );
      actions = html`<div class="file-list-actions">
        <span class="entry-count">${entryCount}</span>
        ${
          this.refreshVisible
            ? html`
                <button
                  ${this.hints.button({
                    id: "refresh",
                    label: refreshTitle,
                    role: "refresh",
                    clipRoots: () => [this],
                  })}
                  type="button"
                  class=${refreshClass}
                  data-action="refresh-files"
                  aria-label=${refreshTitle}
                  title=${refreshTitle}
                  @click=${this.requestRefresh}
                >
                  ${refreshIcon}
                </button>
              `
            : nothing
        }
      </div>`;
      if (git) {
        gitSummary = html`<span
          class="git-summary${git.dirty ? " is-dirty" : ""}"
          title=${translate(git.dirty ? copy.gitBranchChanges : copy.gitBranchClean, { branch: directionalValue(branch, "ltr") })}
        >
          ${branch}${git.dirty ? " *" : ""}
        </span>`;
      }
    }
    return html`
      <section
        class=${panelClass}
        data-content=${state.status === "ready" ? "ready" : nothing}
        aria-busy=${state.status === "loading" ? "true" : nothing}
      >
        <header>
          <div class="file-list-heading">
            <div class="file-list-title-row">
              <h2>${translate(copy.files)}</h2>
              ${actions}
            </div>
            ${gitSummary}
          </div>
          <slot name="header-end"></slot>
        </header>
        ${content}
      </section>
    `;
  }

  protected override updateLocalizedContent() {
    this.modelPending = true;
  }

  override updated() {
    if (!this.modelPending) {
      return;
    }
    this.modelPending = false;
    this.updateTreeModel();
    const scroller = this.scrollToTop ? this.fileTree()?.scroller() : null;
    this.scrollToTop = false;
    if (scroller) {
      scroller.scrollTop = 0;
      scroller.scrollLeft = 0;
    }
  }

  setLoading() {
    this.resetTreeState();
    this.state = { status: "loading" };
  }

  setIdle() {
    this.resetTreeState();
    this.state = { status: "idle" };
  }

  setDirectory(directory: DirectoryListing) {
    this.prepareTreeState(directory);
    this.state = { status: "ready", directory };
    this.modelPending = true;
    this.scrollToTop = true;
  }

  updateDirectories(directories: DirectoryListing[]) {
    if (!directories.length || this.state.status !== "ready") {
      return;
    }
    const currentPath = this.state.directory.path;
    const current = directories.find(
      (directory) => directory.path === currentPath,
    );
    let changed = false;
    if (current) {
      changed ||= !sameDirectoryPresentation(this.state.directory, current);
      this.prepareTreeState(current);
      this.state = { status: "ready", directory: current };
    }
    if (this.treeState) {
      for (const directory of directories) {
        changed ||= !sameDirectoryPresentation(
          this.treeState.cache.get(directory.path),
          directory,
        );
        this.treeState.cache.set(directory.path, directory);
      }
    }
    if (changed) {
      this.modelPending = true;
      this.requestUpdate();
    }
  }

  cachedDirectoryPaths() {
    if (this.treeState) {
      return Array.from(this.treeState.cache.keys());
    }
    return this.state.status === "ready" ? [this.state.directory.path] : [];
  }

  hasCachedDirectory(path: string) {
    return this.cachedDirectoryPaths().includes(path);
  }

  setRefreshState(state: RefreshButtonState) {
    this.refreshState = state;
  }

  setRefreshVisible(visible: boolean) {
    this.refreshVisible = visible;
  }

  setError(error: Error) {
    this.resetTreeState();
    this.state = { status: "error", error };
  }

  fileTree() {
    return this.tree.value ?? null;
  }

  captureScroll() {
    return this.fileTree()?.captureScroll() ?? null;
  }

  restoreScroll(scroll: { top: number; left: number } | null | undefined) {
    this.fileTree()?.restoreScroll(scroll);
  }

  // `actions` names what `refresh` does and, for the tree, what opening a
  // `file` and toggling a `disclosure` do.
  actionHintScope(pull: ActionHintPull = {}) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      this.state.status === "ready"
        ? this.fileTree()?.actionHintScope({
            ...pull,
            clipRoots: [this, ...(pull.clipRoots ?? [])],
          })
        : null,
    );
  }

  scrollSurfaceScope({
    label = translate(copy.files),
    ...pull
  }: ScrollSurfacePull = {}) {
    return mergeScrollSurfaceScopes(
      this.surfaces.scope(pull),
      this.state.status === "ready"
        ? this.fileTree()?.scrollSurfaceScope({
            ...pull,
            label,
            clipRoots: [this, ...(pull.clipRoots ?? [])],
          })
        : null,
    );
  }

  setSelectedPath(path: string | null | undefined) {
    this.selectedPath = path ?? "";
    this.fileTree()?.setSelectedKey(
      this.keyByPath.get(this.selectedPath) ?? "",
    );
  }

  // A changed file's row carries its letter, and a folder's row the letter
  // of the changes under it, a deleted file's included.
  setChanges(changes: Iterable<FileChange>) {
    const statusByPath = new Map<string, string>();
    const statusesByDirectory = new Map<string, string[]>();
    for (const { path, status = "" } of changes) {
      statusByPath.set(path, status);
      for (
        let directory = parentDirectory(path);
        directory;
        directory = parentDirectory(directory)
      ) {
        const statuses = statusesByDirectory.get(directory) ?? [];
        statuses.push(status);
        statusesByDirectory.set(directory, statuses);
      }
    }
    for (const [directory, statuses] of statusesByDirectory) {
      statusByPath.set(directory, directoryFileStatus(statuses));
    }
    this.statusByPath = statusByPath;
    this.updateTreeModel();
  }

  async revealPath(path: string, { isCurrent, scroll }: FileRevealOptions) {
    await this.updateComplete;
    const treeState = this.treeState;
    const stillSelected = () =>
      this.selectedPath === path && this.treeState === treeState && isCurrent();
    if (!stillSelected()) {
      return;
    }
    if (treeState) {
      const directories = ancestorDirectories(path, treeState.rootPath);
      for (const directory of directories) {
        treeState.pendingExpandedPaths.add(directory);
        await this.loadTreeDirectory(directory);
        if (!stillSelected()) {
          return;
        }
      }
      this.updateTreeModel();
    }
    const key = this.keyByPath.get(path);
    if (scroll && key) {
      this.fileTree()?.requestRevealKey(key);
    }
  }

  cancelRequestedReveal() {
    this.fileTree()?.cancelRequestedReveal();
  }

  entryForPath(path: string | null | undefined) {
    if (!path) {
      return null;
    }
    const currentEntry =
      this.state.status === "ready"
        ? this.state.directory.entries.find((entry) => entry.path === path)
        : undefined;
    if (currentEntry) {
      return currentEntry;
    }
    for (const directory of this.treeState?.cache.values() ?? []) {
      const entry = directory.entries.find(
        (candidate) => candidate.path === path,
      );
      if (entry) {
        return entry;
      }
    }
    return null;
  }

  private requestRefresh() {
    this.dispatchEvent(
      new CustomEvent("caffold:refresh-file-list", { bubbles: true }),
    );
  }

  private openTreeEntry(event: CustomEvent<FileTreeSelectDetail>) {
    event.stopPropagation();
    const entry = listedEntry(event.detail.node);
    if (!entry) {
      return;
    }
    const eventName =
      entry.kind === "directory"
        ? "caffold:open-directory"
        : "caffold:open-file";
    this.dispatchEvent(
      new CustomEvent<OpenEntryDetail>(eventName, {
        bubbles: true,
        detail: {
          path: entry.path,
          entry: this.entryForPath(entry.path) ?? entry,
        },
      }),
    );
  }

  private loadTreeChildren(event: CustomEvent<FileTreeLoadChildrenDetail>) {
    event.stopPropagation();
    const path = event.detail.path;
    this.treeState?.errors.delete(path);
    this.updateTreeModel();
    void this.loadTreeDirectory(path);
  }

  private updateTreeModel() {
    const tree = this.fileTree();
    if (this.state.status !== "ready" || !tree) {
      return;
    }
    const { directory } = this.state;
    const { nodes, keyByPath } = directory.git
      ? repositoryTreeNodes(directory, this.treeState, this.statusByPath)
      : flatDirectoryNodes(directory);
    this.keyByPath = keyByPath;
    tree.setModel({
      entityKey: directory.git?.rootPath ?? `directory:${directory.path}`,
      nodes,
      selectedKey: keyByPath.get(this.selectedPath) ?? "",
      // A repository keeps the column while nothing in it changed, so names
      // do not move sideways as its first change comes and its last goes.
      statusColumn: Boolean(directory.git),
      expandNewDirectories: false,
    });
    const pending = this.treeState?.pendingExpandedPaths;
    if (pending?.size) {
      tree.expandKeys([...pending].map(fileNodeKey));
      for (const path of [...pending]) {
        if (tree.hasKey(fileNodeKey(path))) {
          pending.delete(path);
        }
      }
    }
  }

  private prepareTreeState(directory: DirectoryListing) {
    if (!directory.git) {
      this.resetTreeState();
      return;
    }
    const rootPath = directory.git.rootPath;
    if (!this.treeState || this.treeState.rootPath !== rootPath) {
      this.resetTreeState();
      this.treeState = {
        rootPath,
        cache: new Map(),
        loading: new Set(),
        errors: new Map(),
        timers: new Map(),
        requests: new Map(),
        pendingExpandedPaths: new Set(),
      };
    }
    this.treeState.cache.set(directory.path, directory);
    for (const path of ancestorDirectories(
      `${directory.path}/__current__`,
      rootPath,
    )) {
      this.treeState.pendingExpandedPaths.add(path);
    }
    if (!this.treeState.cache.has(rootPath)) {
      void this.loadTreeDirectory(rootPath);
    }
  }

  private loadTreeDirectory(path: string) {
    const treeState = this.treeState;
    if (!treeState || treeState.cache.has(path)) {
      return;
    }
    const pending = treeState.requests.get(path);
    if (pending) {
      return pending;
    }
    treeState.timers.set(
      path,
      window.setTimeout(() => {
        if (this.treeState === treeState) {
          treeState.loading.add(path);
          this.updateTreeModel();
        }
      }, TREE_LOADING_DELAY_MS),
    );
    const request = listDirectory(path)
      .then(
        (directory) => {
          if (this.treeState === treeState) {
            treeState.cache.set(path, directory);
            treeState.errors.delete(path);
          }
        },
        (error: Error) => {
          if (this.treeState === treeState) {
            treeState.errors.set(path, error);
          }
        },
      )
      .finally(() => {
        window.clearTimeout(treeState.timers.get(path));
        treeState.timers.delete(path);
        treeState.requests.delete(path);
        treeState.loading.delete(path);
        if (this.treeState === treeState) {
          this.updateTreeModel();
        }
      });
    treeState.requests.set(path, request);
    return request;
  }

  private resetTreeState() {
    this.clearTreeLoadingTimers();
    this.treeState = null;
  }

  private clearTreeLoadingTimers() {
    for (const timer of this.treeState?.timers.values() ?? []) {
      window.clearTimeout(timer);
    }
  }
}

function listedEntry(node: FileTreeNode) {
  return node.source as DirectoryEntry | undefined;
}

function repositoryTreeNodes(
  directory: DirectoryListing,
  treeState: TreeState | null,
  statusByPath: ReadonlyMap<string, string>,
) {
  const keyByPath = new Map<string, string>();
  const nodes = parentNode(directory.path);
  const rootDirectory = treeState?.cache.get(treeState.rootPath);
  if (rootDirectory && treeState) {
    nodes.push(
      ...directoryEntryNodes(
        rootDirectory,
        treeState,
        keyByPath,
        true,
        statusByPath,
      ),
    );
  } else if (treeState) {
    const error = treeState.errors.get(treeState.rootPath);
    if (error || treeState.loading.has(treeState.rootPath)) {
      nodes.push({
        key: "files:repository-state",
        kind: "status",
        name: error?.message ?? translate(copy.loadingRepository),
        tone: error ? "error" : "muted",
        loading: !error,
      });
    }
  }
  addParentKey(nodes, keyByPath);
  return { nodes, keyByPath };
}

function flatDirectoryNodes(directory: DirectoryListing) {
  const keyByPath = new Map<string, string>();
  const nodes = [
    ...parentNode(directory.path),
    ...directory.entries.map((entry) =>
      entryNode(entry, null, keyByPath, false, new Map()),
    ),
  ];
  addParentKey(nodes, keyByPath);
  return { nodes, keyByPath };
}

function directoryEntryNodes(
  directory: DirectoryListing,
  treeState: TreeState,
  keyByPath: Map<string, string>,
  lazy: boolean,
  statusByPath: ReadonlyMap<string, string>,
) {
  return directory.entries.map((entry) =>
    entryNode(entry, treeState, keyByPath, lazy, statusByPath),
  );
}

function entryNode(
  entry: DirectoryEntry,
  treeState: TreeState | null,
  keyByPath: Map<string, string>,
  lazy: boolean,
  statusByPath: ReadonlyMap<string, string>,
) {
  const key = fileNodeKey(entry.path);
  if (!keyByPath.has(entry.path)) {
    keyByPath.set(entry.path, key);
  }
  const ignoredLabel = entry.gitIgnored ? translate(copy.ignoredByGit) : "";
  const node: FileTreeNode = {
    key,
    kind: entry.kind,
    name: entry.name,
    path: entry.path,
    isSymlink: Boolean(entry.isSymlink),
    git: entry.git,
    supported: entry.supported !== false,
    disabled: entry.supported === false,
    hidden: isHiddenEntry(entry),
    ignored: Boolean(entry.gitIgnored),
    title: titleForEntry(entry),
    ariaLabel: `${entry.name} ${entryKindLabel(entry)}${ignoredLabel}`,
    status: statusByPath.get(entry.path),
    source: entry,
  };
  if (lazy && treeState && isExpandableDirectory(entry)) {
    node.children = childrenForDirectory(
      entry.path,
      treeState,
      keyByPath,
      statusByPath,
    );
  }
  return node;
}

function childrenForDirectory(
  path: string,
  treeState: TreeState,
  keyByPath: Map<string, string>,
  statusByPath: ReadonlyMap<string, string>,
): FileTreeChildren {
  const directory = treeState.cache.get(path);
  if (directory) {
    return readyFileTreeChildren(
      directoryEntryNodes(directory, treeState, keyByPath, true, statusByPath),
    );
  }
  if (treeState.loading.has(path)) {
    return loadingFileTreeChildren();
  }
  const error = treeState.errors.get(path);
  if (error) {
    return errorFileTreeChildren(error.message);
  }
  return unloadedFileTreeChildren();
}

function parentNode(path: string): FileTreeNode[] {
  if (!path) {
    return [];
  }
  const parentPath = parentDirectory(path);
  return [
    {
      key: `files:parent:${path}`,
      kind: "directory",
      name: "..",
      path: parentPath,
      variant: "parent",
      selection: false,
      title: translate(copy.goParentDirectory),
      ariaLabel: translate(copy.parentDirectory),
      source: {
        name: "..",
        path: parentPath,
        kind: "directory",
        isSymlink: false,
        supported: true,
      },
    },
  ];
}

function addParentKey(nodes: FileTreeNode[], keyByPath: Map<string, string>) {
  const parent = nodes.find((node) => node.variant === "parent");
  if (parent?.path !== undefined && !keyByPath.has(parent.path)) {
    keyByPath.set(parent.path, parent.key);
  }
}

function fileNodeKey(path: string) {
  return `files:entry:${path}`;
}

function parentDirectory(path: string) {
  const parts = `${path ?? ""}`.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

function isHiddenEntry(entry: DirectoryEntry) {
  return (
    entry.name.startsWith(".") && entry.name !== "." && entry.name !== ".."
  );
}

function titleForEntry(entry: DirectoryEntry) {
  if (!entry.supported) {
    return translate(copy.pathResolvesOutsideRoot);
  }
  if (entry.gitIgnored) {
    return translate(copy.ignoredByGit2);
  }
  return "";
}

function isExpandableDirectory(entry: DirectoryEntry) {
  return entry.kind === "directory" && entry.supported;
}

function ancestorDirectories(path: string, rootPath: string) {
  const root = `${rootPath ?? ""}`.split("/").filter(Boolean);
  const parent = parentDirectory(path).split("/").filter(Boolean);
  if (!root.every((segment, index) => parent[index] === segment)) {
    return [];
  }
  const directories: string[] = [];
  for (let length = root.length; length <= parent.length; length += 1) {
    directories.push(parent.slice(0, length).join("/"));
  }
  return directories.filter(Boolean);
}

function sameDirectoryPresentation(
  left: DirectoryListing | undefined,
  right: DirectoryListing | undefined,
) {
  if (
    !left ||
    !right ||
    left.path !== right.path ||
    left.git?.rootPath !== right.git?.rootPath ||
    left.git?.branch !== right.git?.branch ||
    Boolean(left.git?.dirty) !== Boolean(right.git?.dirty) ||
    left.entries.length !== right.entries.length
  ) {
    return false;
  }
  return left.entries.every((entry, index) => {
    const other = right.entries[index];
    return (
      entry.name === other.name &&
      entry.path === other.path &&
      entry.kind === other.kind &&
      Boolean(entry.isSymlink) === Boolean(other.isSymlink) &&
      Boolean(entry.supported) === Boolean(other.supported) &&
      Boolean(entry.gitIgnored) === Boolean(other.gitIgnored)
    );
  });
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-file-list": CaffoldFileList;
  }

  interface HTMLElementEventMap {
    "caffold:open-directory": CustomEvent<OpenEntryDetail>;
    "caffold:open-file": CustomEvent<OpenEntryDetail>;
  }
}
