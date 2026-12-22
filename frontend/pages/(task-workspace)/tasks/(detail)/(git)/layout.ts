import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { emptyActionHintScope } from "#app/action-hints.js";
import type { GitRepository } from "#app/api.js";
import { routeMode } from "#app/navigation-routes.js";
import { emptyScrollSurfaceScope } from "#app/scroll-scope.js";
import { createRefreshCoordinator, subscribeToWatch } from "#app/watch.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import type { FilePlace } from "#components/file-viewer-presentation.js";
import "./(log)/layout.js";
import type { CaffoldGitLogLayout } from "./(log)/layout.js";
import "./compare/page.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { ChangeCompareRefsDetail } from "#components/git-compare-browser.js";
import type { OpenCompareDiffDetail } from "#components/git-compare-tree.js";
import type { OpenCommitDiffDetail } from "./(log)/commit/components/changes-tree.js";
import type {
  ChangeLogPageDetail,
  OpenGitCommitDetail,
} from "./(log)/list/page.js";
import type { CaffoldGitComparePage } from "./compare/page.js";

import styles from "./layout.css.js";

export interface RequestGitRouteDetail {
  route: GitRoute;
  options: { status?: string; updateCurrentRoute?: boolean };
}

type GitMode = "compare" | "log";

interface GitRoute {
  kind: string;
  baseRef?: string;
  headRef?: string;
  path?: string;
  page?: number;
  sha?: string;
}

interface RouteOptions {
  activationGeneration?: number;
  forceRefresh?: boolean;
  status?: string;
  resolvePath?: (path: string) => string;
}

// Compare and Log draw their own headings in their lists; this layout keeps
// the route, which mode is on screen, and the repository's refs watch, which
// rereads the open mode whenever a ref moves.
@customElement("caffold-task-git-layout")
export class CaffoldTaskGitLayout extends CaffoldElement {
  @state()
  private accessor mode: GitMode | null = null;

  static override styles = styles;

  // Whether Detail has this layout on screen for a repository.
  active = false;
  private activationGeneration = 0;
  private currentPath = "";
  private repository: GitRepository | null = null;
  private pendingRefresh = false;
  private liveUpdates: unknown = null;
  private watchScopePath: string | null = null;
  private watchUnsubscribe: (() => void) | null = null;
  private readonly refreshCoordinator = createRefreshCoordinator(() =>
    this.performPendingRefresh(),
  );

  private readonly compare = new DrawnRef<CaffoldGitComparePage>(this);
  private readonly log = new DrawnRef<CaffoldGitLogLayout>(this);

  override connectedCallback() {
    super.connectedCallback();
    this.performUpdate();
    if (this.active && this.watchScopePath) {
      this.subscribeWatchScope(this.watchScopePath);
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
  }

  override render() {
    return html`
      <section class="task-git-surface" aria-label="Git">
        <div
          class="git-review-view git-mode-compare"
          ?hidden=${this.mode !== "compare"}
        >
          <caffold-git-compare-page
            ${drawn(this.compare)}
            @caffold:git-compare-state-change=${this.followCompare}
            @caffold:change-compare-refs=${this.changeCompareRefs}
            @caffold:open-compare-diff=${this.openCompareDiff}
            @caffold:close-file-viewer=${this.closeCompareFile}
          ></caffold-git-compare-page>
        </div>
        <div
          class="git-review-view git-mode-log"
          ?hidden=${this.mode !== "log"}
        >
          <caffold-git-log-layout
            ${drawn(this.log)}
            @caffold:open-git-commit=${this.openCommit}
            @caffold:close-git-commit=${this.backToLog}
            @caffold:change-log-page=${this.changeLogPage}
            @caffold:open-commit-diff=${this.openCommitDiff}
            @caffold:close-file-viewer=${this.closeCommitFile}
          ></caffold-git-log-layout>
        </div>
      </section>
    `;
  }

  setLiveUpdates(liveUpdates: unknown) {
    if (this.liveUpdates === liveUpdates) {
      return;
    }
    const path = this.watchScopePath;
    this.unsubscribeWatchScope();
    this.liveUpdates = liveUpdates ?? null;
    if (path && this.active && this.isConnected) {
      this.subscribeWatchScope(path);
    }
  }

  async activate(
    route: GitRoute,
    options: {
      context?: {
        path?: string;
        repository?: GitRepository | null;
        place?: FilePlace;
      };
      routeOptions?: RouteOptions;
    } = {},
  ) {
    this.active = true;
    const generation = ++this.activationGeneration;
    this.comparePage.invalidateRequests();
    this.logLayout.invalidateRequests();
    this.setContext(options.context);
    this.setWatchScope(this.repository?.rootPath ?? null);
    const result = await this.openRoute(route, {
      ...options.routeOptions,
      activationGeneration: generation,
      forceRefresh: true,
    });
    return this.active && generation === this.activationGeneration
      ? result
      : null;
  }

  deactivate() {
    this.comparePage.deactivate();
    this.logLayout.deactivate();
    if (!this.active) {
      return;
    }
    this.active = false;
    this.activationGeneration += 1;
    this.pendingRefresh = false;
    this.unsubscribeWatchScope();
    this.comparePage.invalidateRequests();
    this.logLayout.invalidateRequests();
  }

  reset() {
    this.deactivate();
    this.setMode(null);
    this.currentPath = "";
    this.repository = null;
    this.watchScopePath = null;
    this.comparePage.reset();
    this.logLayout.reset();
  }

  prepareRoute(route: GitRoute) {
    const mode = routeMode(route);
    if (mode === "compare") {
      this.setMode("compare");
      this.comparePage.setContext({
        path: this.currentPath,
        repository: this.repository,
        baseRef: route.baseRef,
        headRef: route.headRef,
      });
      if (route.path) {
        this.comparePage.setView("viewer");
      } else {
        this.comparePage.showList();
        this.comparePage.setSelectedPath("");
        this.comparePage.setEmpty();
      }
    } else if (mode === "log") {
      this.setMode("log");
      this.logLayout.setContext({
        path: this.currentPath,
        repository: this.repository,
      });
      this.logLayout.prepareRoute(route);
    }
  }

  sidePane() {
    if (!this.active || this.hidden || !this.mode) {
      return null;
    }
    return this.mode === "compare"
      ? this.comparePage.sidePane()
      : this.logLayout.sidePane();
  }

  actionHintScope() {
    if (!this.active || this.hidden || !this.mode) {
      return emptyActionHintScope();
    }
    const scopeId = this.scopeId();
    const clipRoots = [this];
    return this.mode === "compare"
      ? this.comparePage.actionHintScope({
          scopeId: `${scopeId}:compare`,
          clipRoots,
        })
      : this.logLayout.actionHintScope({
          scopeId: `${scopeId}:log`,
          clipRoots,
        });
  }

  scrollSurfaceScope() {
    if (!this.active || this.hidden || !this.mode) {
      return emptyScrollSurfaceScope();
    }
    const scopeId = this.scopeId();
    const clipRoots = [this];
    return this.mode === "compare"
      ? this.comparePage.scrollSurfaceScope({
          scopeId: `${scopeId}:compare`,
          clipRoots,
        })
      : this.logLayout.scrollSurfaceScope({
          scopeId: `${scopeId}:log`,
          clipRoots,
        });
  }

  keyboardNavigationContexts() {
    if (!this.active || this.hidden || !this.mode) {
      return [];
    }
    const scopeId = this.scopeId();
    return this.mode === "compare"
      ? this.comparePage.keyboardNavigationContexts({
          scopeId: `${scopeId}:compare`,
        })
      : this.logLayout.keyboardNavigationContexts({
          scopeId: `${scopeId}:log`,
        });
  }

  private setContext({
    path,
    repository,
    place,
  }: {
    path?: string;
    repository?: GitRepository | null;
    place?: FilePlace;
  } = {}) {
    const nextPath = path ?? this.currentPath;
    const nextRepository = repository ?? this.repository;
    const contextChanged =
      nextPath !== this.currentPath ||
      nextRepository?.rootPath !== this.repository?.rootPath;
    this.currentPath = nextPath;
    this.repository = nextRepository;
    this.comparePage.setContext({
      path: nextPath,
      repository: nextRepository,
      place,
    });
    this.logLayout.setContext({
      path: nextPath,
      repository: nextRepository,
      place,
    });
    this.setWatchScope(nextRepository?.rootPath ?? null);
    if (contextChanged) {
      this.pendingRefresh = false;
    }
  }

  private setWatchScope(path: string | null) {
    if (this.watchScopePath === path && this.watchUnsubscribe) {
      return;
    }
    this.watchScopePath = path;
    this.unsubscribeWatchScope();
    if (path && this.active && this.isConnected) {
      this.subscribeWatchScope(path);
    }
  }

  private subscribeWatchScope(path: string) {
    if (this.watchUnsubscribe || !this.active) {
      return;
    }
    this.watchUnsubscribe = subscribeToWatch(this.liveUpdates, path, {
      onReady: ({ recovered }) => {
        if (recovered) {
          void this.requestRefresh();
        }
      },
      onChange: (change) => {
        if (change.gitRefsChanged) {
          void this.requestRefresh();
        }
      },
      onRecover: () => void this.requestRefresh(),
    });
  }

  private unsubscribeWatchScope() {
    this.watchUnsubscribe?.();
    this.watchUnsubscribe = null;
  }

  private requestRefresh() {
    if (!this.active || !this.repository) {
      return Promise.resolve();
    }
    this.pendingRefresh = true;
    return this.refreshCoordinator.request();
  }

  private async performPendingRefresh() {
    if (!this.active || !this.pendingRefresh) {
      this.pendingRefresh = false;
      return;
    }
    this.pendingRefresh = false;
    if (this.mode === "compare") {
      await this.comparePage.refresh();
    } else if (this.mode === "log") {
      await this.logLayout.refresh();
    }
  }

  private async openRoute(route: GitRoute, options: RouteOptions = {}) {
    this.prepareRoute(route);
    const mode = routeMode(route);
    if (!this.repository) {
      return null;
    }

    if (mode === "compare") {
      this.comparePage.setContext({
        path: this.currentPath,
        repository: this.repository,
        baseRef: route.baseRef || null,
        headRef: route.headRef || null,
      });
      const compare = options.forceRefresh
        ? await this.comparePage.refresh()
        : await this.comparePage.openCompare({
            path: this.currentPath,
            repository: this.repository,
            baseRef: route.baseRef || null,
            headRef: route.headRef || null,
            preserveViewer: Boolean(route.path),
          });
      if (!this.isCurrentActivation(options.activationGeneration)) {
        return null;
      }
      if (!route.path) {
        this.comparePage.showList();
        this.comparePage.setSelectedPath("");
        return compare;
      }

      const fullPath = this.resolveRoutePath(route.path, options);
      const file = this.comparePage.fileForPath(fullPath);
      return fullPath
        ? await this.comparePage.openDiff(
            fullPath,
            file?.status ?? options.status ?? "",
          )
        : null;
    }

    if (mode !== "log") {
      return null;
    }
    if (!route.sha) {
      const log = await this.logLayout.openList({
        path: this.currentPath,
        repository: this.repository,
        page: route.page ?? 1,
      });
      if (!this.isCurrentActivation(options.activationGeneration)) {
        return null;
      }
      return log;
    }

    const commit = await this.logLayout.openCommit(route.sha, {
      path: this.currentPath,
      repository: this.repository,
      page: route.page,
      preserveViewer: Boolean(route.path),
    });
    if (!this.isCurrentActivation(options.activationGeneration)) {
      return null;
    }
    if (!route.path) {
      return commit;
    }

    const fullPath = this.resolveRoutePath(route.path, options);
    const file = this.logLayout.findCommitFile(fullPath);
    return fullPath
      ? await this.logLayout.openCommitDiff(
          route.sha,
          fullPath,
          file?.status ?? options.status ?? "",
        )
      : null;
  }

  private isCurrentActivation(generation: number | undefined) {
    return (
      this.active &&
      (generation === undefined || generation === this.activationGeneration)
    );
  }

  private resolveRoutePath(path: string, options: RouteOptions) {
    return options.resolvePath ? options.resolvePath(path) : path;
  }

  private changeCompareRefs(event: CustomEvent<ChangeCompareRefsDetail>) {
    event.stopPropagation();
    const { baseRef, headRef } = event.detail;
    this.requestGitRoute(
      { kind: "compare", baseRef, headRef, path: "" },
      { updateCurrentRoute: true },
    );
  }

  private backToLog(event: Event) {
    event.stopPropagation();
    if (this.mode === "log" && this.logLayout.view === "detail") {
      this.requestGitRoute({ kind: "log", page: this.logLayout.page });
    }
  }

  private followCompare() {
    if (this.comparePage.repository) {
      this.repository = this.comparePage.repository;
    }
  }

  private openCompareDiff(event: CustomEvent<OpenCompareDiffDetail>) {
    event.stopPropagation();
    this.requestGitRoute(
      {
        kind: "compare",
        baseRef: this.comparePage.baseRef ?? "",
        headRef: this.comparePage.headRef ?? "",
        path: event.detail.path,
      },
      { status: event.detail.status },
    );
  }

  private closeCompareFile(event: Event) {
    event.stopPropagation();
    this.requestGitRoute({
      kind: "compare",
      baseRef: this.comparePage.baseRef ?? "",
      headRef: this.comparePage.headRef ?? "",
      path: "",
    });
  }

  private openCommit(event: CustomEvent<OpenGitCommitDetail>) {
    event.stopPropagation();
    this.requestGitRoute({
      kind: "log",
      page: this.logLayout.page,
      sha: event.detail.sha,
    });
  }

  private changeLogPage(event: CustomEvent<ChangeLogPageDetail>) {
    event.stopPropagation();
    this.requestGitRoute({ kind: "log", page: event.detail.page });
  }

  private openCommitDiff(event: CustomEvent<OpenCommitDiffDetail>) {
    event.stopPropagation();
    this.requestGitRoute(
      {
        kind: "log",
        page: this.logLayout.page,
        sha: event.detail.sha,
        path: event.detail.path,
      },
      { status: event.detail.status },
    );
  }

  private closeCommitFile(event: Event) {
    const sha = this.logLayout.currentCommitSha();
    if (!sha) {
      return;
    }
    event.stopPropagation();
    this.requestGitRoute({
      kind: "log",
      page: this.logLayout.page,
      sha,
      path: "",
    });
  }

  private requestGitRoute(
    route: GitRoute,
    options: RequestGitRouteDetail["options"] = {},
  ) {
    this.dispatchEvent(
      new CustomEvent<RequestGitRouteDetail>("caffold:request-git-route", {
        bubbles: true,
        detail: { route, options },
      }),
    );
  }

  private setMode(mode: GitMode | null) {
    if (this.mode === mode) {
      return;
    }
    if (mode === "compare") {
      this.logLayout.deactivate();
    } else if (mode === "log") {
      this.comparePage.deactivate();
    }
    this.mode = mode;
    this.dataset.gitMode = mode ?? "";
    // Detail reads which mode is on screen right after a route opens.
    this.performUpdate();
  }

  private scopeId() {
    return `git:${encodeURIComponent(
      this.repository?.rootPath || this.currentPath || "repository",
    )}`;
  }

  // The children are drawn the first time one is needed, which can be before
  // the layout is in the document.
  private get comparePage() {
    this.performUpdate();
    return this.compare.value as CaffoldGitComparePage;
  }

  private get logLayout() {
    this.performUpdate();
    return this.log.value as CaffoldGitLogLayout;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-git-layout": CaffoldTaskGitLayout;
  }

  interface HTMLElementEventMap {
    "caffold:request-git-route": CustomEvent<RequestGitRouteDetail>;
  }
}
