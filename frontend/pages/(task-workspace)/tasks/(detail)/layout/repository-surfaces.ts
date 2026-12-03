import { routeUrl } from "#app/navigation-routes.js";
import type { WorkspaceLiveUpdates } from "#app/pages/(task-workspace)/live-updates.js";
import type { DrawnRef } from "#components/drawn-refs.js";
import type { FilePlace } from "#components/file-viewer-presentation.js";
import "../(git)/layout.js";
import type { CaffoldTaskGitLayout } from "../(git)/layout.js";
import "../(github)/layout.js";
import type { CaffoldTaskGithubLayout } from "../(github)/layout.js";
import { repositoryFilePath, routeForChild } from "./routes.js";
import type { DetailSubject } from "./subject.js";

type RepositorySurface = "git" | "github";

/** Mounts Detail's Git and GitHub screens and binds them to the selected repository. */
export class RepositorySurfaces {
  private contextKey = "";
  private lastRouteUrl = "";

  constructor(
    private readonly gitSlot: DrawnRef<HTMLDivElement>,
    private readonly githubSlot: DrawnRef<HTMLDivElement>,
  ) {}

  get git() {
    return (
      this.gitSlot.value?.querySelector<CaffoldTaskGitLayout>(
        ":scope > caffold-task-git-layout",
      ) ?? null
    );
  }

  get github() {
    return (
      this.githubSlot.value?.querySelector<CaffoldTaskGithubLayout>(
        ":scope > caffold-task-github-layout",
      ) ?? null
    );
  }

  // Changing the subject, directory, or repository availability invalidates both screens.
  rebind(subject: DetailSubject) {
    const key = JSON.stringify([
      subject.identityKey,
      subject.repositoryRoot,
      subject.hasRepository,
    ]);
    if (key === this.contextKey) return false;

    this.deactivate();
    this.git?.reset();
    this.github?.reset();
    this.contextKey = key;
    return true;
  }

  activate(
    surface: RepositorySurface,
    subject: DetailSubject,
    liveUpdates: WorkspaceLiveUpdates | null,
    place: FilePlace,
  ) {
    const route = routeForChild(subject);
    if (!route) return null;
    if (surface === "git") this.github?.deactivate();
    else this.git?.deactivate();

    const child = this.mount(surface, liveUpdates);
    if (!child) return null;
    const repository = subject.repository;
    if (!repository?.rootPath) {
      child.deactivate();
      child.reset();
      child.prepareRoute(route);
      return child;
    }

    // The same address needs a fresh read after leaving and returning.
    const url = routeUrl(subject.route);
    if (child.active && this.lastRouteUrl === url) return child;
    this.lastRouteUrl = url;
    const { rootPath } = repository;
    return child.activate(route, {
      context: {
        path: rootPath,
        repository,
        place,
        composerSettings: subject.section?.composerSettings ?? null,
      },
      routeOptions: {
        resolvePath: (path: string) => repositoryFilePath(rootPath, path),
      },
    });
  }

  deactivate() {
    this.git?.deactivate();
    this.github?.deactivate();
    this.lastRouteUrl = "";
  }

  clear() {
    this.git?.remove();
    this.github?.remove();
    this.contextKey = "";
    this.lastRouteUrl = "";
  }

  private mount(
    surface: RepositorySurface,
    liveUpdates: WorkspaceLiveUpdates | null,
  ) {
    const current = this[surface];
    const slot = surface === "git" ? this.gitSlot.value : this.githubSlot.value;
    if (current || !slot) return current;

    let child: CaffoldTaskGitLayout | CaffoldTaskGithubLayout;
    if (surface === "git") {
      child = document.createElement("caffold-task-git-layout");
      child.setLiveUpdates(liveUpdates);
    } else {
      child = document.createElement("caffold-task-github-layout");
    }
    slot.replaceChildren(child);
    return child;
  }
}
