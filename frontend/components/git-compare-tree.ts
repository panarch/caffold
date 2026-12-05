import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  countMessage,
  directionalValue,
  message as translate,
} from "#app/localization.js";
import {
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "../action-hints.js";
import type { GitCompare, GitCompareFile, GitRepository } from "../api.js";
import {
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  ScrollSurfaces,
} from "../scroll-scope.js";
import { formatLineStats } from "./dom.js";
import {
  buildFileTreeNodes,
  type CaffoldFileTree,
  type FileTreeNode,
  type FileTreeSelectDetail,
} from "./file-tree.js";
import { copy } from "./git-compare-tree.locale.js";
import "./loading-text.js";
import { CaffoldElement } from "../caffold-element.js";
import { DrawnRef, drawn } from "./drawn-refs.js";
import { inlineIcon, warmIcons } from "./icons.js";

import styles from "./git-compare-tree.css.js";

export interface SelectCompareBaseDetail {
  baseRef: string;
}

export interface SelectCompareHeadDetail {
  headRef: string;
}

export interface OpenCompareDiffDetail {
  path: string;
  status: string | undefined;
}

type CompareState =
  | { status: "idle" }
  | {
      status: "loading";
      repository: GitRepository | null;
      baseRef: string;
      headRef: string;
    }
  | { status: "ready"; comparePayload: GitCompare }
  | { status: "error"; error: Error; repository: GitRepository | null };

interface CompareRef {
  name: string;
  kind: string;
}

interface RefSelection {
  enabled: boolean;
  refs: CompareRef[];
  value: string;
}

const NO_SELECTION: RefSelection = { enabled: false, refs: [], value: "" };

@customElement("caffold-git-compare-tree")
export class CaffoldGitCompareTree extends CaffoldElement {
  // Git Compare's range of two refs, both chosen in the heading, rather than
  // Branch's files against one base.
  @property({ type: Boolean, reflect: true })
  accessor range = false;
  @state()
  private accessor state: CompareState = { status: "idle" };
  @state()
  private accessor baseSelection: RefSelection = NO_SELECTION;
  @state()
  private accessor headSelection: RefSelection = NO_SELECTION;
  @state()
  private accessor emptyMessage = "";

  static override styles = styles;

  selectedPath = "";
  private fileKeyByPath = new Map<string, string>();
  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly compareBase = new DrawnRef<HTMLSpanElement>(this);
  private readonly baseRefSelect = new DrawnRef<HTMLSelectElement>(this);
  private readonly compareHead = new DrawnRef<HTMLSpanElement>(this);
  private readonly headRefSelect = new DrawnRef<HTMLSelectElement>(this);
  private readonly tree = new DrawnRef<CaffoldFileTree>(this);
  private readonly iconsReady = () => this.requestUpdate();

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
    const compare = state.status === "ready" ? state.comparePayload : null;
    const files = compare?.files ?? [];
    const message =
      state.status === "loading"
        ? html`<caffold-loading-text>${translate(copy.loadingCompare)}</caffold-loading-text>`
        : state.status === "error"
          ? state.error.message
          : compare && files.length === 0
            ? this.emptyMessage || translate(copy.noFilesChanged)
            : "";
    const panelClass =
      state.status === "error"
        ? "compare-tree-panel error-panel"
        : "compare-tree-panel";
    const range = this.range;
    const base = this.baseSelection;
    const head = this.headSelection;
    const baseRef = base.enabled
      ? base.value
      : `${(state.status === "loading" ? state.baseRef : compare?.baseRef) ?? ""}`;
    const headRef = head.enabled
      ? head.value
      : `${(state.status === "loading" ? state.headRef : compare?.headRef) ?? ""}`;
    let baseTitle = translate(copy.compareWithBaseRef, {
      baseRef: directionalValue(baseRef, "ltr"),
    });
    let baseChoice = base.value
      ? translate(copy.chooseComparisonBaseCurrentValue, { value: base.value })
      : translate(copy.chooseComparisonBase);
    if (range) {
      baseTitle = translate(copy.baseBaseRef, {
        baseRef: directionalValue(baseRef, "ltr"),
      });
      baseChoice = refChoiceLabel(translate(copy.base), base.value);
    }
    const fileCount = compare
      ? countMessage(files.length, copy.oneFile, copy.fileCount)
      : "";
    const stats = formatLineStats(compare);
    return html`
      <section
        class=${panelClass}
        data-content=${message ? "message" : "tree"}
        ?aria-busy=${state.status === "loading"}
      >
        <header>
          <div class="compare-tree-primary">
            <h2>${range ? translate(copy.compare) : translate(copy.files)}</h2>
            <span
              ${drawn(this.compareBase)}
              class="compare-base"
              title=${baseRef ? baseTitle : nothing}
            >
              <span class="compare-base-label" ?hidden=${!baseRef}
                >${range ? nothing : html`<span>${translate(copy.vs)}</span> `}<span
                  class="compare-base-ref"
                >${baseRef}</span></span
              >
              ${
                base.enabled
                  ? inlineIcon("ChevronDown", "", "compare-base-icon")
                  : nothing
              }
            </span>
            <select
              ${drawn(this.baseRefSelect)}
              ${this.hints.select({
                id: "base-ref",
                label: baseChoice,
                role: "select",
                when: base.enabled,
                anchor: () => this.compareBase.value,
                clipRoots: () => [this],
              })}
              data-compare-base-ref
              aria-label=${range ? translate(copy.baseRef) : translate(copy.branchComparisonBase)}
              ?hidden=${!base.enabled}
              title=${base.enabled && baseRef ? baseRef : nothing}
              @change=${this.chooseBase}
            >
              ${refOptions(base.refs)}
            </select>
            ${
              range
                ? html`<span class="compare-ref-separator" aria-hidden="true"
                      >...</span
                    >
                    <span
                      ${drawn(this.compareHead)}
                      class="compare-head"
                      title=${headRef ? translate(copy.headHeadRef, { headRef: directionalValue(headRef, "ltr") }) : nothing}
                    >
                      <span class="compare-head-label" ?hidden=${!headRef}
                        ><span class="compare-head-ref">${headRef}</span></span
                      >
                      ${
                        head.enabled
                          ? inlineIcon("ChevronDown", "", "compare-head-icon")
                          : nothing
                      }
                    </span>
                    <select
                      ${drawn(this.headRefSelect)}
                      ${this.hints.select({
                        id: "head-ref",
                        label: refChoiceLabel(translate(copy.head), head.value),
                        role: "select",
                        when: head.enabled,
                        anchor: () => this.compareHead.value,
                        clipRoots: () => [this],
                      })}
                      data-compare-head-ref
                      aria-label=${translate(copy.headRef)}
                      ?hidden=${!head.enabled}
                      title=${head.enabled && headRef ? headRef : nothing}
                      @change=${this.chooseHead}
                    >
                      ${refOptions(head.refs)}
                    </select>`
                : nothing
            }
          </div>
          <div class="compare-tree-secondary">
            <span class="compare-file-count">${fileCount}</span>
            <span
              class="compare-line-stats"
              ?hidden=${!stats}
              aria-label=${stats?.label ?? nothing}
            >
              <span class="is-addition">${stats?.additions ?? ""}</span>
              <span class="is-deletion">${stats?.deletions ?? ""}</span>
            </span>
          </div>
          <slot name="header-end"></slot>
        </header>
        ${
          message
            ? html`<p
                class="surface-message compare-tree-content"
              >${message}</p>`
            : html`<caffold-file-tree
                use-direction-setting
                ${drawn(this.tree)}
                class="compare-tree-content"
                @caffold:file-tree-select=${this.openFile}
              ></caffold-file-tree>`
        }
      </section>
    `;
  }

  // A `.value` binding would land before the options it names, and the tree
  // is handed the compared files once it is drawn.
  override updated(changed: PropertyValues) {
    for (const [select, { enabled, value }] of [
      [this.baseRefSelect.value, this.baseSelection],
      [this.headRefSelect.value, this.headSelection],
    ] as const) {
      if (enabled && select && select.value !== value) {
        select.value = value;
      }
    }
    if (changed.has("state")) this.updateTreeModel();
  }

  protected override updateLocalizedContent() {
    this.updateTreeModel();
  }

  private updateTreeModel() {
    const state = this.state;
    const tree = this.fileTree();
    if (state.status !== "ready" || !tree) {
      return;
    }
    const { nodes, fileKeyByPath } = compareNodes(
      state.comparePayload.files ?? [],
    );
    this.fileKeyByPath = fileKeyByPath;
    tree.setModel({
      entityKey: compareEntityKey(state.comparePayload),
      nodes,
      selectedKey: this.selectedKey(),
      statusColumn: true,
    });
  }

  setLoading(
    repository: GitRepository | null,
    comparison: { baseRef?: string | null; headRef?: string | null } = {},
  ) {
    this.state = {
      status: "loading",
      repository,
      baseRef: `${comparison.baseRef ?? ""}`,
      headRef: `${comparison.headRef ?? ""}`,
    };
  }

  setCompare(comparePayload: GitCompare) {
    this.state = { status: "ready", comparePayload };
  }

  updateCompare(comparePayload: GitCompare) {
    this.state = { status: "ready", comparePayload };
  }

  setError(error: Error, repository: GitRepository | null = null) {
    this.state = { status: "error", error, repository };
  }

  setSelectedPath(path: string | null | undefined) {
    this.selectedPath = path ?? "";
    this.fileTree()?.setSelectedKey(this.selectedKey());
  }

  setBaseSelection(selection: RefSelectionInput = {}) {
    this.baseSelection = refSelection(selection);
  }

  // Only a `range` tree draws the head's choice.
  setHeadSelection(selection: RefSelectionInput = {}) {
    this.headSelection = refSelection(selection);
  }

  setEmptyMessage(message: string | null | undefined) {
    this.emptyMessage = message || translate(copy.noFilesChanged);
  }

  reset() {
    this.selectedPath = "";
    this.baseSelection = NO_SELECTION;
    this.headSelection = NO_SELECTION;
    this.state = { status: "idle" };
  }

  listScroller() {
    return this.fileTree()?.scroller() ?? null;
  }

  captureListScroll() {
    return this.fileTree()?.captureScroll() ?? null;
  }

  restoreListScroll(scroll: { top: number; left: number } | null | undefined) {
    this.fileTree()?.restoreScroll(scroll);
  }

  // The changed files in the order the list shows them, each once.
  changedPathsInOrder() {
    this.performUpdate();
    return [...new Set(this.fileTree()?.filePathsInOrder() ?? [])];
  }

  fileTree() {
    return this.tree.value ?? null;
  }

  // `actions` names what choosing a ref (`select`) does and, for the tree,
  // what opening a `file` and toggling a `disclosure` do.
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
    label = translate(copy.comparedFiles),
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

  private chooseBase(event: Event) {
    const baseRef = (event.currentTarget as HTMLSelectElement).value;
    if (!baseRef || baseRef === this.baseSelection.value) {
      return;
    }
    this.baseSelection = { ...this.baseSelection, value: baseRef };
    this.dispatchEvent(
      new CustomEvent<SelectCompareBaseDetail>("caffold:select-compare-base", {
        bubbles: true,
        composed: true,
        detail: { baseRef },
      }),
    );
  }

  private chooseHead(event: Event) {
    const headRef = (event.currentTarget as HTMLSelectElement).value;
    if (!headRef || headRef === this.headSelection.value) {
      return;
    }
    this.headSelection = { ...this.headSelection, value: headRef };
    this.dispatchEvent(
      new CustomEvent<SelectCompareHeadDetail>("caffold:select-compare-head", {
        bubbles: true,
        composed: true,
        detail: { headRef },
      }),
    );
  }

  // Opens a compared file as choosing its row does.
  openPath(path: string) {
    const files =
      this.state.status === "ready" ? this.state.comparePayload.files : [];
    const file = (files ?? []).find((entry) => entry.path === path);
    if (file) {
      this.open(file);
    }
  }

  private openFile(event: CustomEvent<FileTreeSelectDetail>) {
    const file = comparedFile(event.detail.node);
    if (file) {
      this.open(file);
    }
  }

  private open(file: GitCompareFile) {
    this.selectedPath = file.path;
    this.dispatchEvent(
      new CustomEvent<OpenCompareDiffDetail>("caffold:open-compare-diff", {
        bubbles: true,
        composed: true,
        detail: { path: file.path, status: file.status },
      }),
    );
  }

  private selectedKey() {
    return this.fileKeyByPath.get(this.selectedPath) ?? "";
  }
}

function comparedFile(node: FileTreeNode) {
  return node.source as GitCompareFile | undefined;
}

interface RefSelectionInput {
  refs?: Array<{ name?: string; kind?: string } | null> | null;
  value?: string | null;
}

function refSelection({ refs, value }: RefSelectionInput): RefSelection {
  const choices = (Array.isArray(refs) ? refs : [])
    .map((ref) => ({
      name: `${ref?.name ?? ""}`,
      kind: `${ref?.kind ?? "local"}`,
    }))
    .filter((ref) => ref.name);
  return {
    enabled: choices.length > 0,
    refs: choices,
    value: `${value ?? ""}`,
  };
}

function refChoiceLabel(name: string, ref: string) {
  return ref
    ? translate(copy.chooseNameRefCurrentRef, {
        name: directionalValue(name),
        ref: directionalValue(ref, "ltr"),
      })
    : translate(copy.chooseNameRef, { name: directionalValue(name) });
}

function refOptions(refs: CompareRef[]) {
  return refGroups(refs).map(
    (group) => html`<optgroup label=${refKindLabel(group.kind)}>
      ${group.refs.map(
        (ref) => html`<option value=${ref.name}>${ref.name}</option>`,
      )}
    </optgroup>`,
  );
}

// Consecutive refs of one kind share an option group.
function refGroups(refs: CompareRef[]) {
  const groups: Array<{ kind: string; refs: CompareRef[] }> = [];
  for (const ref of refs) {
    const group = groups.at(-1);
    if (group?.kind === ref.kind) {
      group.refs.push(ref);
    } else {
      groups.push({ kind: ref.kind, refs: [ref] });
    }
  }
  return groups;
}

function refKindLabel(kind: string) {
  if (kind === "head") {
    return translate(copy.current);
  }
  return kind === "remote" ? translate(copy.remote) : translate(copy.local);
}

function compareNodes(files: GitCompareFile[]) {
  const fileKeyByPath = new Map<string, string>();
  const leaves = files.map((file) => {
    const key = `compare:file:${file.repoRelativePath}`;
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
      ariaLabel: translate(copy.showCompareDiffForRepoRelativePath, {
        repoRelativePath: file.repoRelativePath,
      }),
      source: file,
    };
  });
  return {
    nodes: buildFileTreeNodes(leaves, { namespace: "compare" }),
    fileKeyByPath,
  };
}

function compareEntityKey(payload: GitCompare) {
  return [
    payload.repository?.rootPath ??
      payload.repository?.root ??
      payload.repository?.path ??
      "",
    payload.baseRef ?? "",
    payload.headRef ?? "",
  ].join("\u0000");
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-git-compare-tree": CaffoldGitCompareTree;
  }

  interface HTMLElementEventMap {
    "caffold:open-compare-diff": CustomEvent<OpenCompareDiffDetail>;
    "caffold:select-compare-base": CustomEvent<SelectCompareBaseDetail>;
    "caffold:select-compare-head": CustomEvent<SelectCompareHeadDetail>;
  }
}
