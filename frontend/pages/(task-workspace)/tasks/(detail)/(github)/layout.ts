import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  emptyActionHintScope,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type GitHubStatus,
  type GitRepository,
  getGitHubStatus,
} from "#app/api.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import { routeMode } from "#app/navigation-routes.js";
import { emptyScrollSurfaceScope } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import type { FilePlace } from "#components/file-viewer-presentation.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy } from "./layout.locale.js";
import "./(issues)/layout.js";
import type { CaffoldGithubIssuesLayout } from "./(issues)/layout.js";
import "./(pulls)/layout.js";
import type { CaffoldGithubPullsLayout } from "./(pulls)/layout.js";
import "./components/task-start-dialog.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import type {
  ChangeGithubIssuesPageDetail,
  OpenGithubIssueDetail,
} from "./(issues)/list/page.js";
import type { OpenGithubPullFilesDetail } from "./(pulls)/detail/page.js";
import type { OpenGithubPullFileDetail } from "./(pulls)/files/components/tree.js";
import type {
  ChangeGithubPullsPageDetail,
  OpenGithubPullDetail,
} from "./(pulls)/list/page.js";
import type {
  CaffoldGithubTaskStartDialog,
  TaskStartSource,
} from "./components/task-start-dialog.js";

import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./layout.css.js";

export interface RequestGithubRouteDetail {
  route: GithubRoute;
  options: { status?: string };
}

export type StartGithubTaskDetail = TaskStartSource & {
  opener: EventTarget | null;
};

type GithubMode = "issues" | "pulls";

interface GithubRoute {
  kind: string;
  page?: number;
  number?: number | null;
  files?: boolean;
  path?: string;
}

interface RouteOptions {
  activationGeneration?: number;
  status?: string;
  resolvePath?: (path: string) => string;
}

// What the header shows, and which route view is on screen.
interface Chrome {
  mode: GithubMode | null;
  title: string;
  subtitle: string;
  backLabel: string;
  backShown: boolean;
  // Which route Back returns to, empty where there is none.
  parentKey: string;
}

@customElement("caffold-task-github-layout")
export class CaffoldTaskGithubLayout extends CaffoldElement {
  @state()
  private accessor readChrome: () => Chrome = () => ({
    mode: null,
    title: "GitHub",
    subtitle: "",
    backLabel: message(copy.back),
    backShown: false,
    parentKey: "",
  });

  static override styles = [
    scopedStyle(compactIconButton, ".task-domain-back"),
    styles,
  ];

  // Whether Detail has this layout on screen for a repository.
  active = false;
  private activationGeneration = 0;
  private mode: GithubMode | null = null;
  private currentPath = "";
  private repository: GitRepository | null = null;
  private composerSettings: unknown = null;
  private githubStatus: GitHubStatus | null = null;
  private githubStatusRequestId = 0;
  private readonly iconsReady = () => this.requestUpdate();
  private readonly hints = new ActionHints(this);
  private readonly body = new DrawnRef<HTMLDivElement>(this);
  private readonly issues = new DrawnRef<CaffoldGithubIssuesLayout>(this);
  private readonly pulls = new DrawnRef<CaffoldGithubPullsLayout>(this);
  private readonly startDialog = new DrawnRef<CaffoldGithubTaskStartDialog>(
    this,
  );

  override connectedCallback() {
    super.connectedCallback();
    this.performUpdate();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
  }

  override render() {
    const chrome = this.readChrome();
    const backIcon = inlineIcon(
      "ArrowLeft",
      chrome.backLabel,
      "task-domain-back-icon",
    );
    return html`
      <section class="task-github-surface" aria-label="GitHub">
        <header class="task-domain-header">
          <button
            ${this.hints.button({
              id: `parent:${chrome.parentKey}`,
              label: chrome.backLabel,
              action: ACTION_HINT_ACTION.PARENT,
              when: Boolean(chrome.parentKey),
            })}
            type="button"
            class="task-domain-back"
            data-action="domain-back"
            aria-label=${chrome.backLabel}
            title=${chrome.backLabel}
            ?hidden=${!chrome.backShown}
            @click=${this.goBack}
          >${backIcon}</button>
          <div class="task-domain-title">
            <h2>${chrome.title}</h2>
            <span class="task-domain-subtitle">${chrome.subtitle}</span>
          </div>
        </header>
        <div ${drawn(this.body)} class="task-domain-body">
          <div
            class="github-review-view github-mode-issues"
            ?hidden=${chrome.mode !== "issues"}
          >
            <caffold-github-issues-layout
              ${drawn(this.issues)}
              @caffold:github-issues-state-change=${this.updateChrome}
              @caffold:open-github-issue=${this.openIssue}
              @caffold:change-github-issues-page=${this.changeIssuesPage}
              @caffold:start-github-task=${this.startTask}
            ></caffold-github-issues-layout>
          </div>
          <div
            class="github-review-view github-mode-pulls"
            ?hidden=${chrome.mode !== "pulls"}
          >
            <caffold-github-pulls-layout
              ${drawn(this.pulls)}
              @caffold:github-pulls-state-change=${this.updateChrome}
              @caffold:open-github-pull=${this.openPull}
              @caffold:change-github-pulls-page=${this.changePullsPage}
              @caffold:open-github-pull-files=${this.openPullFiles}
              @caffold:open-github-pull-file=${this.openPullFile}
              @caffold:close-file-viewer=${this.closePullFile}
              @caffold:start-github-task=${this.startTask}
            ></caffold-github-pulls-layout>
          </div>
        </div>
      </section>
      <caffold-github-task-start-dialog
        ${drawn(this.startDialog)}
      ></caffold-github-task-start-dialog>
    `;
  }

  reset() {
    this.mode = null;
    this.dataset.githubMode = "";
    this.currentPath = "";
    this.repository = null;
    this.composerSettings = null;
    this.githubStatus = null;
    this.githubStatusRequestId += 1;
    this.taskStartDialog.deactivate();
    this.issuesLayout.reset();
    this.pullsLayout.reset();
    this.updateChrome();
  }

  async activate(
    route: GithubRoute,
    options: {
      context?: {
        path?: string;
        repository?: GitRepository | null;
        place?: FilePlace;
        composerSettings?: unknown;
      };
      routeOptions?: RouteOptions;
    } = {},
  ) {
    this.active = true;
    const generation = ++this.activationGeneration;
    this.githubStatusRequestId += 1;
    this.taskStartDialog.deactivate();
    this.issuesLayout.invalidateRequests();
    this.pullsLayout.invalidateRequests();
    this.setContext({ ...options.context, githubStatus: null });
    const result = await this.openRoute(route, {
      ...options.routeOptions,
      activationGeneration: generation,
    });
    return this.active && generation === this.activationGeneration
      ? result
      : null;
  }

  deactivate() {
    this.taskStartDialog.deactivate();
    this.pullsLayout.deactivate();
    if (!this.active) {
      return;
    }
    this.active = false;
    this.activationGeneration += 1;
    this.githubStatusRequestId += 1;
    this.issuesLayout.invalidateRequests();
    this.pullsLayout.invalidateRequests();
  }

  // Detail hands over the Section's Composer settings here as they change.
  setContext(
    options: {
      path?: string;
      repository?: GitRepository | null;
      place?: FilePlace;
      composerSettings?: unknown;
      githubStatus?: GitHubStatus | null;
    } = {},
  ) {
    this.currentPath = options.path ?? this.currentPath;
    this.repository = options.repository ?? this.repository;
    if (Object.hasOwn(options, "composerSettings")) {
      this.composerSettings = options.composerSettings ?? null;
      this.taskStartDialog.setComposerSettings(this.composerSettings);
    }
    if (Object.hasOwn(options, "githubStatus")) {
      this.githubStatus = options.githubStatus ?? null;
    }
    const context = {
      path: this.currentPath,
      repository: this.repository,
      githubStatus: this.githubStatus,
    };
    this.issuesLayout.setContext(context);
    this.pullsLayout.setContext({ ...context, place: options.place });
  }

  prepareRoute(route: GithubRoute) {
    this.taskStartDialog.deactivate();
    const mode = routeMode(route);
    if (mode === "issues") {
      this.setMode("issues");
      this.issuesLayout.prepareRoute(route);
    } else if (mode === "pulls") {
      this.setMode("pulls");
      this.pullsLayout.prepareRoute(route);
    }
    this.updateChrome();
  }

  sidePane() {
    if (!this.active || this.hidden || this.mode !== "pulls") {
      return null;
    }
    return this.pullsLayout.sidePane();
  }

  actionHintScope() {
    if (!this.active || this.hidden || !this.mode) {
      return emptyActionHintScope();
    }
    const scopeId = this.scopeId();
    const own = this.hints.scope({ scopeId, clipRoots: [this] });
    const body = this.body.value;
    const clipRoots = body ? [this, body] : [this];
    return mergeActionHintScopes(
      own,
      this.mode === "issues"
        ? this.issuesLayout.actionHintScope({
            scopeId: `${scopeId}:issues`,
            clipRoots,
          })
        : this.pullsLayout.actionHintScope({
            scopeId: `${scopeId}:pulls`,
            clipRoots,
          }),
    );
  }

  scrollSurfaceScope() {
    if (!this.active || this.hidden || !this.mode) {
      return emptyScrollSurfaceScope();
    }
    const body = this.body.value;
    const options = {
      scopeId: `${this.scopeId()}:${this.mode}`,
      clipRoots: body ? [this, body] : [this],
    };
    return this.mode === "issues"
      ? this.issuesLayout.scrollSurfaceScope(options)
      : this.pullsLayout.scrollSurfaceScope(options);
  }

  keyboardNavigationContexts() {
    if (!this.active || this.hidden || !this.mode) {
      return [];
    }
    return mergeKeyboardNavigationContexts(
      this.mode === "pulls"
        ? this.pullsLayout.keyboardNavigationContexts({
            scopeId: `${this.scopeId()}:pulls`,
          })
        : [],
      this.taskStartDialog.keyboardNavigationContexts(),
    );
  }

  private async loadStatus(path: string) {
    if (!this.active || !this.repository) {
      return null;
    }
    const requestId = ++this.githubStatusRequestId;
    this.setContext({ path, githubStatus: null });
    let status: GitHubStatus;
    try {
      status = await getGitHubStatus(path);
    } catch (error) {
      status = {
        repository: this.repository,
        github: null,
        ghAvailable: false,
        authenticated: false,
        issuesAvailable: false,
        pullsAvailable: false,
        message: (error as Error).message,
      };
    }
    if (!this.active || requestId !== this.githubStatusRequestId) {
      return null;
    }
    this.setContext({ githubStatus: status });
    if (this.mode === "issues") {
      this.issuesLayout.setGithubStatus(status);
    } else if (this.mode === "pulls") {
      this.pullsLayout.setGithubStatus(status);
    }
    this.updateChrome();
    return status;
  }

  private async openRoute(route: GithubRoute, options: RouteOptions = {}) {
    this.prepareRoute(route);
    const status =
      this.repository && !this.githubStatus
        ? await this.loadStatus(this.currentPath)
        : this.githubStatus;
    if (!this.isCurrentActivation(options.activationGeneration)) {
      return null;
    }
    this.setContext({ githubStatus: status });
    const mode = routeMode(route);
    if (!this.repository || (mode !== "issues" && mode !== "pulls")) {
      return null;
    }
    if (mode === "issues") {
      this.setMode("issues");
      const result = route.number
        ? await this.issuesLayout.openIssue(route.number, { page: route.page })
        : await this.issuesLayout.openList({
            path: this.currentPath,
            repository: this.repository,
            githubStatus: this.githubStatus,
            page: route.page ?? 1,
          });
      this.updateChrome();
      return result;
    }
    this.setMode("pulls");
    if (!route.number) {
      const pulls = await this.pullsLayout.openList({
        path: this.currentPath,
        repository: this.repository,
        githubStatus: this.githubStatus,
        page: route.page ?? 1,
      });
      this.updateChrome();
      return pulls;
    }
    if (!route.files) {
      const pull = await this.pullsLayout.openPull(route.number, {
        page: route.page,
      });
      this.updateChrome();
      return pull;
    }
    const files = await this.pullsLayout.openFiles(route.number, {
      page: route.page,
      preserveViewer: Boolean(route.path),
      skipReload:
        this.mode === "pulls" && this.pullsLayout.canReuseFiles(route.number),
    });
    this.updateChrome();
    if (!this.isCurrentActivation(options.activationGeneration)) {
      return null;
    }
    if (!route.path) {
      this.pullsLayout.showFilesList();
      this.updateChrome();
      return files;
    }
    const fullPath = options.resolvePath
      ? options.resolvePath(route.path)
      : route.path;
    if (!fullPath) {
      return null;
    }
    const file = this.pullsLayout.findFile(fullPath);
    const diff = await this.pullsLayout.openFile(
      fullPath,
      file?.status ?? options.status ?? "",
    );
    this.updateChrome();
    return diff;
  }

  private isCurrentActivation(generation: number | undefined) {
    return (
      this.active &&
      (generation === undefined || generation === this.activationGeneration)
    );
  }

  private routeForWorkspaceBack(): GithubRoute | null {
    if (this.mode === "issues" && this.issuesLayout.view === "detail") {
      return { kind: "issues", page: this.issuesLayout.page };
    }
    if (this.mode === "pulls" && this.pullsLayout.view === "detail") {
      return { kind: "pulls", page: this.pullsLayout.page };
    }
    if (this.mode === "pulls" && this.pullsLayout.view === "files") {
      const number = this.pullsLayout.currentPullNumber();
      return number
        ? { kind: "pulls", page: this.pullsLayout.page, number }
        : null;
    }
    return null;
  }

  private goBack() {
    const route = this.routeForWorkspaceBack();
    if (route) {
      this.requestGithubRoute(route);
    }
  }

  private openIssue(event: CustomEvent<OpenGithubIssueDetail>) {
    event.stopPropagation();
    this.requestGithubRoute({
      kind: "issues",
      page: this.issuesLayout.page,
      number: event.detail.number,
    });
  }

  private changeIssuesPage(event: CustomEvent<ChangeGithubIssuesPageDetail>) {
    event.stopPropagation();
    this.requestGithubRoute({ kind: "issues", page: event.detail.page });
  }

  private openPull(event: CustomEvent<OpenGithubPullDetail>) {
    event.stopPropagation();
    this.requestGithubRoute({
      kind: "pulls",
      page: this.pullsLayout.page,
      number: event.detail.number,
    });
  }

  private changePullsPage(event: CustomEvent<ChangeGithubPullsPageDetail>) {
    event.stopPropagation();
    this.requestGithubRoute({ kind: "pulls", page: event.detail.page });
  }

  private openPullFiles(event: CustomEvent<OpenGithubPullFilesDetail>) {
    event.stopPropagation();
    this.requestGithubRoute({
      kind: "pulls",
      page: this.pullsLayout.page,
      number: event.detail.number,
      files: true,
      path: "",
    });
  }

  private openPullFile(event: CustomEvent<OpenGithubPullFileDetail>) {
    event.stopPropagation();
    const number = this.pullsLayout.currentPullNumber();
    if (!number) {
      return;
    }
    this.requestGithubRoute(
      {
        kind: "pulls",
        page: this.pullsLayout.page,
        number,
        files: true,
        path: event.detail.path,
      },
      { status: event.detail.status },
    );
  }

  private closePullFile(event: Event) {
    event.stopPropagation();
    const number = this.pullsLayout.currentPullNumber();
    if (!number) {
      return;
    }
    this.requestGithubRoute({
      kind: "pulls",
      page: this.pullsLayout.page,
      number,
      files: true,
      path: "",
    });
  }

  private startTask(event: CustomEvent<StartGithubTaskDetail>) {
    event.stopPropagation();
    this.taskStartDialog.open({
      ...event.detail,
      repository: this.repository,
      composerSettings: this.composerSettings,
    });
  }

  private requestGithubRoute(
    route: GithubRoute,
    options: { status?: string } = {},
  ) {
    this.dispatchEvent(
      new CustomEvent<RequestGithubRouteDetail>(
        "caffold:request-github-route",
        {
          bubbles: true,
          detail: { route, options },
        },
      ),
    );
  }

  private setMode(mode: GithubMode) {
    if (this.mode === mode) {
      return;
    }
    if (mode !== "pulls") {
      this.pullsLayout.deactivate();
    }
    this.mode = mode;
    this.dataset.githubMode = mode;
  }

  // Reads what the header shows from the open route's layout and draws it
  // before Detail reads the layout again.
  private updateChrome() {
    const mode = this.mode;
    const issues = this.issuesLayout;
    const pulls = this.pullsLayout;
    const pullsView = mode === "pulls" ? pulls.view : null;
    const fileOpen = pullsView === "files" && pulls.filesView === "viewer";
    const parentKey = githubParentKey(this.routeForWorkspaceBack());
    this.readChrome = () => {
      const details =
        mode === "issues"
          ? issues.view === "detail"
            ? {
                title: message(copy.issue),
                subtitle: issues.issueSubtitle(),
                backLabel: message(copy.backIssues),
              }
            : { title: message(copy.issues), subtitle: issues.issuesSubtitle() }
          : pullsView === "detail"
            ? {
                title: "PR",
                subtitle: pulls.pullSubtitle(),
                backLabel: message(copy.backPullRequests),
              }
            : pullsView === "files"
              ? {
                  title: message(copy.pRFiles),
                  subtitle: pulls.pullSubtitle(),
                  backLabel: message(copy.backPR),
                }
              : pullsView === "list"
                ? {
                    title: message(copy.pullRequests),
                    subtitle: pulls.pullsSubtitle(),
                  }
                : { title: "GitHub", subtitle: "" };
      return {
        mode,
        title: details.title,
        subtitle: details.subtitle,
        backLabel: details.backLabel ?? message(copy.back),
        backShown: Boolean(details.backLabel) && !fileOpen,
        parentKey,
      };
    };
    this.performUpdate();
  }

  private scopeId() {
    return `github:${encodeURIComponent(
      this.repository?.rootPath || this.currentPath || "repository",
    )}`;
  }

  // The children are drawn the first time one is needed, which can be before
  // the layout is in the document.
  private get issuesLayout() {
    this.performUpdate();
    return this.issues.value as CaffoldGithubIssuesLayout;
  }

  private get pullsLayout() {
    this.performUpdate();
    return this.pulls.value as CaffoldGithubPullsLayout;
  }

  private get taskStartDialog() {
    this.performUpdate();
    return this.startDialog.value as CaffoldGithubTaskStartDialog;
  }
}

function githubParentKey(route: GithubRoute | null) {
  if (!route?.kind) {
    return "";
  }
  if (route.kind === "pulls" && route.number) {
    return `pull:${encodeURIComponent(route.number)}`;
  }
  return route.kind;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-github-layout": CaffoldTaskGithubLayout;
  }

  interface HTMLElementEventMap {
    "caffold:start-github-task": CustomEvent<StartGithubTaskDetail>;
    "caffold:request-github-route": CustomEvent<RequestGithubRouteDetail>;
  }
}
