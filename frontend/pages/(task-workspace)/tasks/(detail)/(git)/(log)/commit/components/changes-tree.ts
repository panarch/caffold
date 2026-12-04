import { html, nothing, type PropertyValues } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { GitCommit, GitCommitFile } from "#app/api.js";
import {
  countMessage,
  displayLocale,
  message as translate,
} from "#app/localization.js";
import {
  emptyScrollSurfaceScope,
  type ScrollSurfacePull,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import {
  buildFileTreeNodes,
  type CaffoldFileTree,
  type FileTreeNode,
  type FileTreeSelectDetail,
} from "#components/file-tree.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy } from "./changes-tree.locale.js";
import "#components/loading-text.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";

import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./changes-tree.css.js";

export interface OpenCommitDiffDetail {
  sha: string;
  path: string;
  status: string;
}

type CommitState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; commitPayload: GitCommit }
  | { status: "error"; error: Error };

@customElement("caffold-commit-changes-tree")
export class CaffoldCommitChangesTree extends CaffoldElement {
  @state()
  private accessor state: CommitState = { status: "idle" };
  // The commit's short hash and subject, known before its files are.
  @state()
  private accessor summary = "";

  static override styles = [
    scopedStyle(compactIconButton, ".commit-tree-back"),
    styles,
  ];

  private readonly treeElement = new DrawnRef<CaffoldFileTree>(this);
  private readonly hints = new ActionHints(this);
  private readonly iconsReady = () => this.requestUpdate();
  selectedPath = "";
  private fileKeyByPath = new Map<string, string>();

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
  }

  override render() {
    const state = this.state;
    const payload = state.status === "ready" ? state.commitPayload : null;
    const files = payload?.files ?? [];
    const message =
      state.status === "loading"
        ? html`<caffold-loading-text>${translate(copy.loadingCommit)}</caffold-loading-text>`
        : state.status === "error"
          ? state.error.message
          : payload && files.length === 0
            ? translate(copy.noFilesChanged)
            : "";
    const panelClass =
      state.status === "error"
        ? "commit-tree-panel error-panel"
        : "commit-tree-panel";
    const countLabel = payload
      ? countMessage(files.length, copy.oneFile, copy.fileCount)
      : "";
    const stats = payload ? lineStats(payload) : null;
    return html`
      <section
        class=${panelClass}
        data-content=${payload ? (files.length ? "tree" : "empty") : nothing}
        aria-busy=${state.status === "loading" ? "true" : nothing}
      >
        <header>
          <button
            ${this.hints.button({
              id: "parent",
              label: translate(copy.backLog),
              role: "parent",
            })}
            type="button"
            class="commit-tree-back"
            aria-label=${translate(copy.backLog)}
            title=${translate(copy.backLog)}
            @click=${this.backToLog}
          >${inlineIcon("ArrowLeft", translate(copy.backLog), "commit-tree-back-icon")}</button>
          <div class="commit-tree-primary">
            <h2>${translate(copy.commit)}</h2>
            <span
              class="commit-tree-summary"
              title=${this.summary || nothing}
            >${this.summary}</span>
          </div>
          <div class="commit-tree-secondary">
            <span class="commit-file-count">${countLabel}</span>
            ${
              stats
                ? html`<span class="commit-line-stats" aria-label=${stats.label}>
                    <span class="is-addition" dir="ltr">+${stats.additions}</span>
                    <span class="is-deletion" dir="ltr">-${stats.deletions}</span>
                  </span>`
                : nothing
            }
          </div>
        </header>
        ${
          message
            ? html`<p class="surface-message">${message}</p>`
            : html`<caffold-file-tree
                use-direction-setting
                ${drawn(this.treeElement)}
                @caffold:file-tree-select=${this.openFile}
              ></caffold-file-tree>`
        }
      </section>
    `;
  }

  // The tree is handed the commit's files once it is drawn.
  override updated(changed: PropertyValues) {
    if (changed.has("state")) this.updateTreeModel();
  }

  protected override updateLocalizedContent() {
    this.updateTreeModel();
  }

  private updateTreeModel() {
    const state = this.state;
    if (state.status !== "ready") {
      return;
    }
    const tree = this.fileTree();
    if (!tree) {
      return;
    }
    const { nodes, fileKeyByPath } = commitNodes(state.commitPayload.files);
    this.fileKeyByPath = fileKeyByPath;
    tree.setModel({
      entityKey: commitEntityKey(state.commitPayload),
      nodes,
      selectedKey: this.selectedKey(),
      statusColumn: true,
    });
  }

  setLoading() {
    this.state = { status: "loading" };
  }

  setCommit(commitPayload: GitCommit) {
    this.state = { status: "ready", commitPayload };
  }

  updateCommit(commitPayload: GitCommit) {
    this.state = { status: "ready", commitPayload };
  }

  setError(error: Error) {
    this.state = { status: "error", error };
  }

  setSelectedPath(path: string | null | undefined) {
    this.selectedPath = path ?? "";
    this.fileTree()?.setSelectedKey(this.selectedKey());
  }

  setSummary(summary: string) {
    this.summary = summary;
  }

  reset() {
    this.selectedPath = "";
    this.summary = "";
    this.state = { status: "idle" };
  }

  // `actions` names what Back to log (`parent`) does and, for the tree, what
  // opening a `file` and toggling a `disclosure` do.
  actionHintScope({ clipRoots = [], ...pull }: ActionHintPull = {}) {
    const tree = this.fileTree();
    return mergeActionHintScopes(
      this.hints.scope({ ...pull, clipRoots: [this, ...clipRoots] }),
      this.state.status === "ready" && tree
        ? tree.actionHintScope({ ...pull, clipRoots: [this, ...clipRoots] })
        : null,
    );
  }

  scrollSurfaceScope({
    label = translate(copy.commitFiles),
    clipRoots = [],
    ...pull
  }: ScrollSurfacePull = {}) {
    const tree = this.fileTree();
    return this.state.status === "ready" && tree
      ? tree.scrollSurfaceScope({
          ...pull,
          label,
          clipRoots: [this, ...clipRoots],
        })
      : emptyScrollSurfaceScope();
  }

  // Where the list scrolls, which the page keeps while a file is open.
  scroller() {
    return this.fileTree()?.scroller() ?? null;
  }

  // Opens a file of the commit as choosing its row does.
  openPath(path: string) {
    const files =
      this.state.status === "ready" ? this.state.commitPayload.files : [];
    const file = files.find((entry) => entry.path === path);
    if (file) {
      this.open(file);
    }
  }

  private backToLog() {
    this.dispatchEvent(
      new CustomEvent("caffold:close-git-commit", {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private openFile(event: CustomEvent<FileTreeSelectDetail>) {
    const file = commitFile(event.detail.node);
    if (file) {
      this.open(file);
    }
  }

  private open(file: GitCommitFile) {
    if (this.state.status !== "ready") {
      return;
    }
    this.selectedPath = file.path;
    this.dispatchEvent(
      new CustomEvent<OpenCommitDiffDetail>("caffold:open-commit-diff", {
        bubbles: true,
        composed: true,
        detail: {
          sha: this.state.commitPayload.commit.sha,
          path: file.path,
          status: file.status,
        },
      }),
    );
  }

  // The changed files in the order the list shows them, each once.
  changedPathsInOrder() {
    this.performUpdate();
    return [...new Set(this.fileTree()?.filePathsInOrder() ?? [])];
  }

  private fileTree() {
    return this.treeElement.value;
  }

  private selectedKey() {
    return this.fileKeyByPath.get(this.selectedPath) ?? "";
  }
}

function commitFile(node: FileTreeNode) {
  return node.source as GitCommitFile | undefined;
}

function lineStats({ additions, deletions }: GitCommit) {
  if (!Number.isFinite(additions) || !Number.isFinite(deletions)) {
    return null;
  }
  const format = new Intl.NumberFormat(displayLocale());
  return {
    label: translate(copy.additionsAdditionsAndDeletionsDeletions, {
      additions: format.format(additions),
      deletions: format.format(deletions),
    }),
    additions: format.format(additions),
    deletions: format.format(deletions),
  };
}

function commitNodes(files: GitCommitFile[]) {
  const fileKeyByPath = new Map<string, string>();
  const leaves = files.map((file) => {
    const key = `commit:file:${file.repoRelativePath}`;
    if (!fileKeyByPath.has(file.path)) {
      fileKeyByPath.set(file.path, key);
    }
    return {
      key,
      kind: "file",
      path: file.path,
      treePath: file.repoRelativePath,
      status: file.status,
      title: file.repoRelativePath,
      ariaLabel: translate(copy.showCommitDiffForRepoRelativePath, {
        repoRelativePath: file.repoRelativePath,
      }),
      source: file,
    };
  });
  return {
    nodes: buildFileTreeNodes(leaves, { namespace: "commit" }),
    fileKeyByPath,
  };
}

function commitEntityKey(payload: GitCommit) {
  return [
    payload.repository?.rootPath ??
      payload.repository?.root ??
      payload.repository?.path ??
      "",
    payload.commit.sha,
  ].join("\u0000");
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-commit-changes-tree": CaffoldCommitChangesTree;
  }

  interface HTMLElementEventMap {
    "caffold:open-commit-diff": CustomEvent<OpenCommitDiffDetail>;
  }
}
