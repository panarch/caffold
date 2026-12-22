import { html, nothing, type PropertyValues } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  type ActionHintPull,
  emptyActionHintScope,
} from "#app/action-hints.js";
import type { GitHubPullFile, GitHubPullFiles } from "#app/api.js";
import { countMessage, message as translate } from "#app/localization.js";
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
import { copy } from "./tree.locale.js";
import "#components/loading-text.js";
import { CaffoldElement } from "#app/caffold-element.js";

import styles from "./tree.css.js";

export interface OpenGithubPullFileDetail {
  path: string;
  status: string;
}

const LOADING_FILES = copy.loadingPullRequestFiles;

type FilesState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; payload: GitHubPullFiles }
  | { status: "error"; error: Error };

@customElement("caffold-github-pull-files-tree")
export class CaffoldGithubPullFilesTree extends CaffoldElement {
  @state()
  private accessor state: FilesState = { status: "idle" };

  static override styles = styles;

  private readonly treeElement = new DrawnRef<CaffoldFileTree>(this);
  selectedPath = "";
  private fileKeyByPath = new Map<string, string>();

  override render() {
    const state = this.state;
    const payload = state.status === "ready" ? state.payload : null;
    const files = payload?.files ?? [];
    const message =
      state.status === "loading"
        ? html`<caffold-loading-text>${translate(LOADING_FILES)}</caffold-loading-text>`
        : state.status === "error"
          ? state.error.message
          : payload && files.length === 0
            ? translate(copy.noFilesChanged)
            : "";
    const panelClass =
      state.status === "error"
        ? "github-pull-files-panel error-panel"
        : "github-pull-files-panel";
    const countLabel = payload
      ? countMessage(files.length, copy.oneFile, copy.fileCount)
      : "";

    return html`
      <section
        class=${panelClass}
        data-content=${payload ? (files.length ? "tree" : "empty") : nothing}
        aria-busy=${state.status === "loading" ? "true" : nothing}
      >
        <header>
          <div class="github-pull-files-title-row">
            <h2>${translate(copy.files)}</h2>
            <span class="github-pull-files-count">${countLabel}</span>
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

  // The tree is handed the pull request's files once it is drawn.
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
    const { nodes, fileKeyByPath } = pullFileNodes(state.payload.files);
    this.fileKeyByPath = fileKeyByPath;
    tree.setModel({
      entityKey: pullEntityKey(state.payload),
      nodes,
      selectedKey: this.selectedKey(),
      statusColumn: true,
    });
  }

  setLoading() {
    this.state = { status: "loading" };
  }

  setFiles(payload: GitHubPullFiles) {
    this.state = { status: "ready", payload };
  }

  setError(error: Error) {
    this.state = { status: "error", error };
  }

  setSelectedPath(path: string | null | undefined) {
    this.selectedPath = path ?? "";
    this.fileTree()?.setSelectedKey(this.selectedKey());
  }

  reset() {
    this.selectedPath = "";
    this.state = { status: "idle" };
  }

  actionHintScope({ clipRoots = [], ...pull }: ActionHintPull = {}) {
    const tree = this.fileTree();
    return this.state.status === "ready" && tree
      ? tree.actionHintScope({ ...pull, clipRoots: [this, ...clipRoots] })
      : emptyActionHintScope();
  }

  scrollSurfaceScope({
    label = translate(copy.pullRequestFiles),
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

  // Opens a file of the pull request as choosing its row does.
  openPath(path: string) {
    const files = this.state.status === "ready" ? this.state.payload.files : [];
    const file = files.find((entry) => entry.path === path);
    if (file) {
      this.open(file);
    }
  }

  private openFile(event: CustomEvent<FileTreeSelectDetail>) {
    const file = pullFile(event.detail.node);
    if (file) {
      this.open(file);
    }
  }

  private open(file: GitHubPullFile) {
    this.selectedPath = file.path;
    this.dispatchEvent(
      new CustomEvent<OpenGithubPullFileDetail>(
        "caffold:open-github-pull-file",
        {
          bubbles: true,
          composed: true,
          detail: { path: file.path, status: file.status },
        },
      ),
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

function pullFile(node: FileTreeNode) {
  return node.source as GitHubPullFile | undefined;
}

function pullFileNodes(files: GitHubPullFile[]) {
  const fileKeyByPath = new Map<string, string>();
  const leaves = files.map((file) => {
    const key = `pull:file:${file.repoRelativePath}`;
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
      ariaLabel: translate(copy.showPullRequestDiffForRepoRelativePath, {
        repoRelativePath: file.repoRelativePath,
      }),
      source: file,
    };
  });
  return {
    nodes: buildFileTreeNodes(leaves, { namespace: "pull" }),
    fileKeyByPath,
  };
}

function pullEntityKey(payload: GitHubPullFiles) {
  return [
    payload.repository?.rootPath ??
      payload.repository?.root ??
      payload.repository?.path ??
      "",
    payload.number,
  ].join("\u0000");
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-github-pull-files-tree": CaffoldGithubPullFilesTree;
  }

  interface HTMLElementEventMap {
    "caffold:open-github-pull-file": CustomEvent<OpenGithubPullFileDetail>;
  }
}
