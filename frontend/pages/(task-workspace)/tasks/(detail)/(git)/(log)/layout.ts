import { html } from "lit";
import { customElement } from "lit/decorators.js";
import type { ActionHintPull } from "#app/action-hints.js";
import {
  fetchGitRemote,
  type GitFetchResult,
  type GitLog,
  type GitRepository,
  getGitLog,
} from "#app/api.js";
import {
  directionalValue,
  displayLocale,
  message,
  pluralRules,
} from "#app/localization.js";
import type { ScrollSurfacePull } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import type { FilePlace } from "#components/file-viewer-presentation.js";
import { copy } from "./layout.locale.js";
import "./commit/page.js";
import type { CaffoldGitLogCommitPage } from "./commit/page.js";
import "./list/page.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { CaffoldGitLogListPage, LogListHeader } from "./list/page.js";

import styles from "./layout.css.js";

const LOADING_DELAY_MS = 180;

type LogView = "list" | "detail";

type ReadyFetch = { status: "ready"; result: GitFetchResult };

// How far fetching the remote default branch has come. A fetch in flight
// keeps the result it would replace so the list's header can still name it.
export type FetchState =
  | { status: "idle" }
  | { status: "fetching"; previous: ReadyFetch | null }
  | ReadyFetch
  | { status: "error"; error: Error };

type FetchEvent =
  | { type: "clear" }
  | { type: "cancel" }
  | { type: "start" }
  | { type: "resolve"; pending: FetchState; result: GitFetchResult }
  | { type: "reject"; pending: FetchState; error: Error };

@customElement("caffold-git-log-layout")
export class CaffoldGitLogLayout extends CaffoldElement {
  static override styles = styles;

  // What the Git layout reads back.
  page = 1;
  view: LogView = "list";
  private repository: GitRepository | null = null;
  private fetchState: FetchState = { status: "idle" };
  private currentPath = "";
  private log: GitLog | null = null;
  private logRequestId = 0;

  private readonly listPage = new DrawnRef<CaffoldGitLogListPage>(this);
  private readonly detailPage = new DrawnRef<CaffoldGitLogCommitPage>(this);

  override render() {
    return html`
      <caffold-git-log-list-page
        ${drawn(this.listPage)}
        @caffold:fetch-git-remote=${this.fetchFromList}
      ></caffold-git-log-list-page>
      <caffold-git-log-commit-page
        ${drawn(this.detailPage)}
      ></caffold-git-log-commit-page>
    `;
  }

  reset() {
    this.invalidateRequests();
    this.fetchState = transitionFetchState(this.fetchState, { type: "clear" });
    this.currentPath = "";
    this.repository = null;
    this.log = null;
    this.page = 1;
    this.setView("list");
    this.commitPage.setDetailView("list");
    this.list.reset();
    this.commitPage.reset();
    this.showHeader();
  }

  invalidateRequests() {
    this.logRequestId += 1;
    this.fetchState = transitionFetchState(this.fetchState, { type: "cancel" });
    this.commitPage.invalidateRequests();
  }

  private async fetchRemote() {
    if (!this.repository) {
      return null;
    }

    const pending = transitionFetchState(this.fetchState, { type: "start" });
    if (pending === this.fetchState) {
      return null;
    }
    this.fetchState = pending;
    this.showHeader();
    try {
      const result = await fetchGitRemote(this.currentPath);
      if (!this.settleFetch({ type: "resolve", pending, result })) {
        return null;
      }
      return result;
    } catch (error) {
      this.settleFetch({ type: "reject", pending, error: error as Error });
      return null;
    }
  }

  async openList(
    options: {
      path?: string;
      repository?: GitRepository | null;
      page?: number;
      skipReload?: boolean;
    } = {},
  ) {
    this.setContext(options);
    if (!options.skipReload) {
      this.page = normalizePage(options.page ?? this.page);
    }
    this.setView("list");
    this.commitPage.setDetailView("list");
    this.commitPage.prepareForList();
    this.showHeader();
    if (options.skipReload) {
      return this.log;
    }
    return await this.loadLog(this.page);
  }

  async openCommit(
    sha: string,
    options: {
      path?: string;
      repository?: GitRepository | null;
      page?: number;
      skipReload?: boolean;
      preserveViewer?: boolean;
    } = {},
  ) {
    this.setContext(options);
    if (!sha || !this.repository) {
      return null;
    }
    this.page = normalizePage(options.page ?? this.page);
    this.setView("detail");
    const commit = await this.commitPage.openCommit({
      currentPath: this.currentPath,
      repository: this.repository,
      sha,
      skipReload: options.skipReload,
      preserveViewer: options.preserveViewer,
    });
    return commit;
  }

  async openCommitDiff(sha: string, path: string, status = "") {
    if (!sha || !path) {
      return null;
    }
    this.setView("detail");
    const diff = await this.commitPage.openDiff({
      currentPath: this.currentPath,
      sha,
      path,
      status,
    });
    return diff;
  }

  prepareRoute(route: { page?: number; sha?: string; path?: string } | null) {
    this.page = normalizePage(route?.page ?? this.page);
    if (route?.sha) {
      this.setView("detail");
      this.commitPage.prepareRoute({
        currentPath: this.currentPath,
        repository: this.repository,
        sha: route.sha,
        path: route.path,
      });
    } else {
      this.setView("list");
      this.commitPage.setDetailView("list");
      this.commitPage.prepareForList();
    }
    this.showHeader();
  }

  setContext({
    path,
    repository,
    place,
  }: {
    path?: string;
    repository?: GitRepository | null;
    place?: FilePlace;
  }) {
    if (place) {
      this.commitPage.setPlace(place);
    }

    const nextPath = path ?? this.currentPath;
    const nextRepository = repository ?? this.repository;
    const contextChanged =
      nextPath !== this.currentPath ||
      nextRepository?.rootPath !== this.repository?.rootPath ||
      nextRepository?.branch !== this.repository?.branch;
    this.currentPath = nextPath;
    this.repository = nextRepository;
    if (contextChanged) {
      this.logRequestId += 1;
      this.fetchState = transitionFetchState(this.fetchState, {
        type: "clear",
      });
      this.log = null;
      this.commitPage.reset();
    }
  }

  async refresh() {
    if (this.view === "detail") {
      return await this.commitPage.refresh();
    }
    return await this.loadLog(this.page, { preserveState: true });
  }

  currentCommitSha() {
    return this.commitPage.currentCommitSha();
  }

  sidePane() {
    return !this.hidden && this.view === "detail"
      ? this.commitPage.sidePane()
      : null;
  }

  actionHintScope({
    scopeId = "git:log",
    clipRoots = [],
  }: ActionHintPull = {}) {
    return this.view === "detail"
      ? this.commitPage.actionHintScope({
          scopeId: `${scopeId}:commit`,
          clipRoots: [this, ...clipRoots],
        })
      : this.list.actionHintScope({
          scopeId: `${scopeId}:list:${this.page}`,
          clipRoots: [this, ...clipRoots],
        });
  }

  scrollSurfaceScope({
    scopeId = "git:log",
    clipRoots = [],
  }: ScrollSurfacePull = {}) {
    return this.view === "detail"
      ? this.commitPage.scrollSurfaceScope({
          scopeId: `${scopeId}:commit`,
          clipRoots: [this, ...clipRoots],
        })
      : this.list.scrollSurfaceScope({
          scopeId: `${scopeId}:list:${this.page}`,
          clipRoots: [this, ...clipRoots],
        });
  }

  keyboardNavigationContexts({ scopeId = "git:log" } = {}) {
    return !this.hidden && this.view === "detail"
      ? this.commitPage.keyboardNavigationContexts({
          scopeId: `${scopeId}:commit`,
        })
      : [];
  }

  deactivate() {
    this.commitPage.deactivate();
  }

  findCommitFile(path: string) {
    return this.commitPage.findFile(path);
  }

  private fetchFromList(event: Event) {
    event.stopPropagation();
    void this.fetchRemote();
  }

  private settleFetch(event: FetchEvent) {
    const next = transitionFetchState(this.fetchState, event);
    if (next === this.fetchState) {
      return false;
    }
    this.fetchState = next;
    this.showHeader();
    return true;
  }

  private async loadLog(
    page = this.page,
    { preserveState = false }: { preserveState?: boolean } = {},
  ) {
    if (!this.repository) {
      return null;
    }

    const nextPage = normalizePage(page);
    const requestId = ++this.logRequestId;
    const loadingTimer = window.setTimeout(() => {
      if (requestId === this.logRequestId) {
        this.list.setLoading();
      }
    }, LOADING_DELAY_MS);

    try {
      const log = await getGitLog(this.currentPath, nextPage);
      if (requestId !== this.logRequestId) {
        return null;
      }
      const branchChanged = log.repository?.branch !== this.repository?.branch;
      this.page = log.page ?? nextPage;
      this.repository = log.repository;
      if (branchChanged) {
        this.fetchState = transitionFetchState(this.fetchState, {
          type: "clear",
        });
      }
      this.log = log;
      if (preserveState) {
        this.list.updateLog(log);
      } else {
        this.list.setLog(log);
      }
      this.showHeader();
      return log;
    } catch (error) {
      if (requestId !== this.logRequestId) {
        return null;
      }
      this.list.setError(error as Error);
      this.showHeader();
      return null;
    } finally {
      window.clearTimeout(loadingTimer);
    }
  }

  private setView(view: LogView) {
    this.view = view;
    this.dataset.logView = view;
  }

  // The list's header names the branch, how many commits it has, and where it
  // stands against the remote default branch after a Fetch.
  private showHeader() {
    const repository = this.log?.repository ?? this.repository;
    const count = this.log?.totalCommits;
    const fetchState = this.fetchState;
    const header: LogListHeader = {
      branch: repository ? (repository.branch ?? "HEAD") : "",
      get relationship() {
        return repository ? fetchRelationship(fetchState) : "";
      },
      get count() {
        if (!repository || count === undefined) return "";
        return message(
          pluralRules().select(count) === "one" ? copy.oneCommit : copy.commits,
          {
            count: count.toLocaleString(displayLocale()),
          },
        );
      },
      fetchState,
    };
    this.list.setHeader(header);
  }

  // The pages are drawn the first time one is needed, which can be before
  // the layout is in the document.
  private get list() {
    this.performUpdate();
    return this.listPage.value as CaffoldGitLogListPage;
  }

  private get commitPage() {
    this.performUpdate();
    return this.detailPage.value as CaffoldGitLogCommitPage;
  }
}

function normalizePage(page: number | string | null | undefined) {
  const value = Number.parseInt(`${page ?? 1}`, 10);
  return Number.isFinite(value) && value > 0 ? value : 1;
}

function fetchRelationship(state: FetchState) {
  if (state.status === "error") {
    return message(copy.remoteUnavailable);
  }
  const result =
    state.status === "ready"
      ? state.result
      : state.status === "fetching"
        ? (state.previous?.result ?? null)
        : null;
  if (!result) {
    return "";
  }

  const branch = result.branch || message(copy.remoteDefault);
  const ahead = Number(result.ahead ?? 0);
  const behind = Number(result.behind ?? 0);
  if (ahead === 0 && behind === 0) {
    return message(copy.upDateWithBranch, {
      branch: directionalValue(branch, "ltr"),
    });
  }
  if (ahead > 0 && behind > 0) {
    return message(copy.aheadAheadBehindBehindBranch, {
      ahead,
      behind,
      branch: directionalValue(branch, "ltr"),
    });
  }
  if (ahead > 0) {
    return message(copy.aheadAheadBranch, {
      ahead,
      branch: directionalValue(branch, "ltr"),
    });
  }
  return message(copy.behindBehindBranch, {
    behind,
    branch: directionalValue(branch, "ltr"),
  });
}

function transitionFetchState(
  current: FetchState,
  event: FetchEvent,
): FetchState {
  if (event.type === "clear") {
    return { status: "idle" };
  }
  if (event.type === "cancel") {
    return current.status === "fetching"
      ? (current.previous ?? { status: "idle" })
      : current;
  }
  if (event.type === "start") {
    return current.status === "fetching"
      ? current
      : {
          status: "fetching",
          previous: current.status === "ready" ? current : null,
        };
  }
  if (current !== event.pending || current.status !== "fetching") {
    return current;
  }
  return event.type === "resolve"
    ? { status: "ready", result: event.result }
    : { status: "error", error: event.error };
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-git-log-layout": CaffoldGitLogLayout;
  }
}
