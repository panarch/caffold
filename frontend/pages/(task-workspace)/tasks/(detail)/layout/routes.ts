import {
  type ParsedRoute,
  routeMode,
  sectionDetailRoute,
} from "#app/navigation-routes.js";
import { cleanLogicalPath } from "#app/pages/(task-workspace)/task-format.js";
import type { DetailSubject } from "./subject.js";

type RouteSubject = Pick<
  DetailSubject,
  "identity" | "route" | "canonicalTask" | "repositoryRoot" | "hasRepository"
>;
type RepositoryRoute = Pick<
  ParsedRoute,
  "kind" | "baseRef" | "headRef" | "page" | "sha" | "number" | "files" | "path"
>;

// Shared screens use Task-shaped routes. A Section keeps its own identity in
// the address, even when the selected file and tool match those of a Task.
export function routeForChild({
  identity,
  route,
}: RouteSubject): ParsedRoute | null {
  if (!route || identity?.kind !== "section") return route;

  const taskId = `section:${identity.id}`;
  if (route.sectionSurface === "review") {
    return {
      kind: "tasks",
      threadId: taskId,
      review: true,
      reviewScope: route.reviewScope,
      reviewNavigator: route.reviewNavigator,
      reviewViewer: route.reviewViewer,
      reviewFind: route.reviewFind,
      reviewFindAt: route.reviewFindAt,
      path: route.path,
      line: route.line,
      baseRef: route.baseRef,
    };
  }
  return {
    kind: routeMode(route) ?? "tasks",
    threadId: taskId,
    ...repositoryFields(route),
  };
}

// The header can reopen the subject's last Review or choose its home screen.
export function routeForView(
  subject: RouteSubject,
  view: string | undefined,
  savedReview?: ParsedRoute | null,
): ParsedRoute | null {
  const identity = subject.identity;
  if (!identity) return null;
  const reviewScope = view === "branch" ? "branch" : "working";
  if (identity.kind === "section") {
    const sectionId = identity.id;
    if (view === "new") return sectionDetailRoute({ sectionId });
    // A folder outside Git opens Review on its files, as a Task's does.
    const files = !savedReview && !subject.hasRepository;
    return sectionDetailRoute({
      ...(savedReview ?? subject.route),
      sectionId,
      sectionSurface: "review",
      reviewScope,
      ...(files ? { reviewNavigator: "files", reviewViewer: "source" } : {}),
    });
  }

  const taskId = identity.id;
  if (view === "conversation") return { kind: "tasks", threadId: taskId };
  const worktree = subject.canonicalTask?.worktree;
  return {
    ...savedReview,
    kind: "tasks",
    threadId: taskId,
    review: true,
    reviewScope,
    reviewNavigator:
      savedReview?.reviewNavigator ?? (worktree ? "changes" : "files"),
    reviewViewer: savedReview?.reviewViewer ?? (worktree ? "diff" : "source"),
    path: savedReview?.path ?? "",
    baseRef: savedReview?.baseRef ?? "",
  };
}

export function routeFromReview(
  subject: RouteSubject,
  route: ParsedRoute | undefined,
): ParsedRoute | null {
  const identity = subject.identity;
  if (!identity) return null;
  return identity.kind === "section"
    ? sectionDetailRoute({
        ...route,
        sectionId: identity.id,
        sectionSurface: "review",
      })
    : (route ?? null);
}

export function routeFromRepository(
  subject: RouteSubject,
  surface: "git" | "github",
  route: RepositoryRoute | undefined,
  updateCurrentRoute = false,
): ParsedRoute | null {
  const identity = subject.identity;
  if (!identity || !route) return null;
  const relativeRoute = route.path
    ? {
        ...route,
        path: repositoryRelativePath(subject.repositoryRoot, route.path),
      }
    : route;
  if (identity.kind === "task") {
    return { ...relativeRoute, threadId: identity.id };
  }
  return sectionDetailRoute({
    // Changing Compare refs keeps the Section's Review choices.
    ...(updateCurrentRoute ? subject.route : {}),
    sectionId: identity.id,
    sectionSurface: surface,
    sectionTool: route.kind,
    ...repositoryFields(relativeRoute),
  });
}

// Git and GitHub open a file from Caffold's root using its repository-relative URL path.
export function repositoryFilePath(root: string, relativePath: string) {
  const base = cleanLogicalPath(root);
  const relative = cleanLogicalPath(relativePath);
  return relative ? cleanLogicalPath(`${base}/${relative}`) : base;
}

function repositoryRelativePath(root: string, path: string) {
  const target = cleanLogicalPath(path);
  if (target === root || path.split(/[/\\]/).includes("..")) return "";
  const prefix = `${root}/`;
  return target.startsWith(prefix) ? target.slice(prefix.length) : target;
}

function repositoryFields(route: Partial<RepositoryRoute>) {
  return {
    baseRef: route.baseRef ?? "",
    headRef: route.headRef ?? "",
    page: route.page ?? 1,
    sha: route.sha ?? "",
    number: route.number ?? null,
    files: Boolean(route.files),
    path: route.path ?? "",
  };
}
