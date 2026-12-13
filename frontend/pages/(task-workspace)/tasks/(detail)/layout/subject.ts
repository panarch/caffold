import type { Task } from "#app/api.js";
import {
  type ParsedRoute,
  routeDomain,
  type SectionDetailRoute,
  sectionDetailRoute,
} from "#app/navigation-routes.js";
import { cleanLogicalPath } from "#app/pages/(task-workspace)/task-format.js";
import { taskIdOf } from "#app/pages/(task-workspace)/task-identity.js";
import type { ListedTask } from "../../task-list-model.js";
import type { DetailSection } from "../(section)/layout.js";
import type { TaskSubjectSnapshot } from "../(task)/layout.js";

interface ListedTaskHeader {
  task: ListedTask;
  repository: boolean;
  pinned: boolean;
}

// A Task route binds its identity immediately. Only its own Detail can
// confirm a record, withdraw it, or report the Task absent. A Section comes
// with its record from the navigator, so it needs no pending state.
type TaskBinding = {
  route: ParsedRoute & { threadId: string };
  listed: ListedTaskHeader | null;
};
type TaskState =
  | { node: "taskPending"; snapshot: TaskSubjectSnapshot | null }
  | { node: "taskReady"; snapshot: TaskSubjectSnapshot & { task: Task } }
  | { node: "taskAbsent"; snapshot: TaskSubjectSnapshot };

type State =
  | { node: "none" }
  | (TaskBinding & TaskState)
  | { node: "section"; section: DetailSection; route: SectionDetailRoute };

// Selecting another Task, selecting a Section, and releasing are accepted
// everywhere. Only the bound Task accepts its session's observations. A
// reopened session can publish restored detail with its first observation.
const BIND = ["none", "taskPending", "section"] as const;
const OBSERVE_TASK = [...BIND, "taskReady", "taskAbsent"] as const;
const EDGES: Record<State["node"], readonly State["node"][]> = {
  none: BIND,
  taskPending: OBSERVE_TASK,
  taskReady: OBSERVE_TASK,
  taskAbsent: OBSERVE_TASK,
  section: BIND,
};

export class DetailSubject {
  private state: State = { node: "none" };

  private transition(next: State) {
    if (!EDGES[this.state.node].includes(next.node)) return false;
    this.state = next;
    return true;
  }

  release() {
    this.transition({ node: "none" });
  }

  selectTask(threadId: string, route?: ParsedRoute | null) {
    const id = threadId.trim();
    if (!id) return false;
    const current = this.taskBinding;
    if (current?.route.threadId === id) {
      if (route) current.route = { ...route, threadId: id };
      return true;
    }
    return this.transition({
      node: "taskPending",
      route: { kind: "tasks", ...route, threadId: id },
      listed: null,
      snapshot: null,
    });
  }

  observeTask(snapshot: TaskSubjectSnapshot) {
    const current = this.taskBinding;
    if (!current || current.route.threadId !== snapshot.threadId) return false;
    const task = snapshot.task;
    if (task && taskIdOf(task) !== snapshot.threadId) return false;
    if (snapshot.absent) {
      return this.transition({ ...current, node: "taskAbsent", snapshot });
    }
    if (task) {
      return this.transition({
        ...current,
        node: "taskReady",
        snapshot: { ...snapshot, task },
      });
    }
    return this.transition({ ...current, node: "taskPending", snapshot });
  }

  setListedTask(listed: ListedTaskHeader | null) {
    const current = this.taskBinding;
    if (
      !current ||
      (listed && taskIdOf(listed.task) !== current.route.threadId)
    ) {
      return false;
    }
    const previous = current.listed;
    if (
      previous?.task === listed?.task &&
      previous?.repository === listed?.repository &&
      previous?.pinned === listed?.pinned
    ) {
      return false;
    }
    current.listed = listed;
    return true;
  }

  selectSection(
    section: DetailSection,
    requested?: Record<string, unknown> | null,
  ) {
    const route = sectionDetailRoute({
      ...requested,
      sectionId: section.id,
      ...(sectionDirectoryAvailable(section) ? {} : { sectionSurface: "new" }),
    });
    if (!route) return false;
    return this.transition({ node: "section", section: { ...section }, route });
  }

  matchesSection(section: DetailSection | null | undefined) {
    const current = this.section;
    return Boolean(
      current &&
        section &&
        current.id === section.id &&
        cleanLogicalPath(current.name) === cleanLogicalPath(section.name) &&
        Boolean(current.repository) === Boolean(section.repository),
    );
  }

  // The Section surface and GitHub need a new settings handoff only when
  // those settings changed. The selection always keeps the latest record.
  updateSection(section: DetailSection) {
    if (this.state.node !== "section" || !this.matchesSection(section))
      return false;
    const previous = this.state.section.composerSettings ?? null;
    this.state.section = { ...section };
    return (
      JSON.stringify(previous) !==
      JSON.stringify(section.composerSettings ?? null)
    );
  }

  private get taskBinding() {
    const state = this.state;
    return state.node === "none" || state.node === "section" ? null : state;
  }

  get kind() {
    if (this.state.node === "none") return "";
    return this.state.node === "section" ? "section" : "task";
  }

  get identity() {
    const state = this.state;
    if (state.node === "none") return null;
    return state.node === "section"
      ? { kind: "section" as const, id: state.section.id }
      : { kind: "task" as const, id: state.route.threadId };
  }

  get identityKey() {
    const identity = this.identity;
    return identity ? `${identity.kind}:${identity.id}` : "";
  }

  get route() {
    return this.state.node === "none" ? null : this.state.route;
  }

  get browserRoute() {
    const route = this.taskBinding?.route;
    return route?.browser ? route : null;
  }

  get section() {
    return this.state.node === "section" ? this.state.section : null;
  }

  get snapshot() {
    return this.taskBinding?.snapshot ?? null;
  }

  get canonicalTask() {
    return this.state.node === "taskReady" ? this.state.snapshot.task : null;
  }

  get listed() {
    return this.state.node === "taskAbsent"
      ? null
      : (this.taskBinding?.listed ?? null);
  }

  get requestedSurface() {
    const state = this.state;
    if (state.node === "none") return "";
    if (state.node === "section") return state.route.sectionSurface;
    if (state.route.browser) return "browser";
    if (state.route.terminal) return "terminal";
    return (
      routeDomain(state.route) ||
      (state.route.review ? "review" : "conversation")
    );
  }

  get presentedSurface() {
    return this.state.node === "taskPending" || this.state.node === "taskAbsent"
      ? "conversation"
      : this.requestedSurface;
  }

  get repositoryRoot() {
    return cleanLogicalPath(
      this.section?.name ?? this.canonicalTask?.worktree?.rootPath ?? "",
    );
  }

  get hasRepository() {
    const section = this.section;
    return section
      ? Boolean(section.repository && sectionDirectoryAvailable(section))
      : Boolean(this.canonicalTask?.worktree?.rootPath);
  }

  // Review shows a Section's folder while it is there, in or outside Git.
  get reviewAvailable() {
    const section = this.section;
    return section ? sectionDirectoryAvailable(section) : true;
  }

  get repository() {
    return this.hasRepository
      ? { ...this.canonicalTask?.worktree, rootPath: this.repositoryRoot }
      : null;
  }

  get reviewRoot() {
    if (this.state.node !== "taskReady") return this.repositoryRoot;
    const { task, contextPath } = this.state.snapshot;
    return cleanLogicalPath(
      contextPath ?? task.worktree?.rootPath ?? task.cwdPath ?? "",
    );
  }

  get terminalDirectory() {
    const section = this.section;
    if (section) {
      return sectionDirectoryAvailable(section) ? section.name : "";
    }
    if (this.state.node !== "taskReady") return "";
    const { task, workspaceAccess } = this.state.snapshot;
    return workspaceAccess && workspaceAccess.mode !== "readWrite"
      ? ""
      : (task.cwdPath ?? "");
  }
}

function sectionDirectoryAvailable(section: DetailSection) {
  return !section.directory || section.directory.status === "available";
}
