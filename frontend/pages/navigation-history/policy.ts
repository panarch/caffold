import {
  isWorkspaceList,
  type ParsedRoute,
  parentRoute,
  routeAscentSteps,
  routeEquals,
  routeSamePlace,
  routeTab,
} from "../../navigation-routes.js";

export type WorkspaceTab = ReturnType<typeof routeTab>;

export interface TabPosition {
  route: ParsedRoute;
  // Screens followed from a Task to this Note, oldest first.
  taskTrail?: readonly ParsedRoute[];
}

export type TabPositions = Readonly<Partial<Record<WorkspaceTab, TabPosition>>>;

// What the browser has confirmed about the current entry. Legacy entries
// can name their predecessor without knowing their depth in the visit.
export interface VisitEntry {
  readonly beneath: ParsedRoute | null;
  readonly depth?: number;
}

export interface WorkspaceState extends VisitEntry {
  // Before the first arrival, even tabs restored from storage are inactive.
  readonly tab: WorkspaceTab | null;
  readonly tabs: TabPositions;
}

export const initialWorkspace: WorkspaceState = {
  tab: null,
  tabs: {},
  beneath: null,
  depth: 0,
};

export const NAVIGATION_HISTORY_ACTION = {
  PUSH: "push",
  REPLACE: "replace",
  TRAVERSE: "traverse",
  NONE: "none",
} as const;

export interface HistoryEntry extends TabPosition {
  action: (typeof NAVIGATION_HISTORY_ACTION)[keyof typeof NAVIGATION_HISTORY_ACTION];
  beneath: ParsedRoute | null;
  browserPushed?: boolean;
  steps?: number;
}

export interface Rewind {
  route: ParsedRoute;
  then: HistoryEntry[];
}

export type WorkspaceIntent =
  | { type: "open-route"; route: ParsedRoute }
  | { type: "note-back" }
  | {
      type: "select-tab";
      tab: WorkspaceTab;
      route: ParsedRoute;
      detailInPlace?: boolean;
    }
  | { type: "switch-task"; route: ParsedRoute }
  | { type: "follow-link"; route: ParsedRoute; browserPushed?: boolean }
  | { type: "open-address"; route: ParsedRoute }
  | { type: "activate-task"; route: ParsedRoute }
  | { type: "correct-route"; route: ParsedRoute }
  | { type: "canonicalize"; route: ParsedRoute };

type WorkspaceEvent =
  | WorkspaceIntent
  | { type: "restore-tabs"; tabs: TabPositions }
  | { type: "entry-written"; position: TabPosition; visit: VisitEntry }
  | {
      type: "browser-arrived";
      route: ParsedRoute;
      record: (VisitEntry & { taskTrail?: readonly ParsedRoute[] }) | null;
      initial: boolean;
      rewind?: Rewind;
    }
  | { type: "settle-arrival"; route: ParsedRoute };

export interface WorkspacePlan {
  entries: HistoryEntry[];
  destination: { route: ParsedRoute; tab: WorkspaceTab } | null;
}

interface WorkspaceTransition {
  state: WorkspaceState;
  plan: WorkspacePlan;
}

// The product transitions for one browser tab. Intents propose the entries
// needed for a screen and its Back destination. Only a confirmed write or
// arrival selects a tab and changes the position remembered for it.
export function transitionWorkspace(
  state: WorkspaceState,
  event: WorkspaceEvent,
): WorkspaceTransition {
  const current = state.tab ? state.tabs[state.tab] : undefined;
  switch (event.type) {
    case "open-route":
      return plan(state, openRoute(state, current, event.route));
    case "note-back":
      return plan(
        state,
        current && isNote(current.route) ? openParent(state, current) : [],
      );
    case "select-tab":
      return plan(state, selectTab(state, current, event));
    case "switch-task":
      return plan(state, openRoute(state, current, event.route, true));
    case "follow-link":
      if (!event.browserPushed && isWorkspaceList(event.route)) {
        return plan(state, openRoute(state, current, event.route));
      }
      return plan(state, [
        followLink(current, event.route, event.browserPushed),
      ]);
    case "open-address":
      return plan(state, externalEntry(state, undefined, event.route, true));
    case "activate-task":
      return plan(
        state,
        externalEntry(state, current?.route, event.route, false),
        { route: event.route },
      );
    case "correct-route":
      if (isWorkspaceList(event.route)) {
        return plan(state, openRoute(state, current, event.route));
      }
      return plan(state, [correctRoute(state, current, event.route)]);
    case "canonicalize":
      return plan(state, [correctRoute(state, current, event.route)]);
    case "restore-tabs": {
      const tabs = { ...state.tabs, ...event.tabs };
      if (state.tab && current) {
        tabs[state.tab] = current;
      }
      return plan({ ...state, tabs }, []);
    }
    case "entry-written":
      return plan(remember(state, event.position, event.visit), []);
    case "browser-arrived":
      return browserArrived(state, event);
    case "settle-arrival":
      // A list can arrive above older entries even when the browser just
      // created it. Its confirmed predecessor determines the remaining rewind.
      if (isWorkspaceList(event.route) && state.beneath) {
        return plan(state, [workspaceList(state, event.route)]);
      }
      return plan(state, [], {
        route: event.route,
        taskTrail: current?.taskTrail,
      });
  }
}

function selectTab(
  state: WorkspaceState,
  current: TabPosition | undefined,
  {
    tab,
    route: fallback,
    detailInPlace,
  }: Extract<WorkspaceIntent, { type: "select-tab" }>,
): HistoryEntry[] {
  if (tab === state.tab && current && (current.taskTrail || detailInPlace)) {
    return openParent(state, current);
  }
  const position = state.tabs[tab];
  if (position?.taskTrail) {
    // Reopen the Task and its links so physical Back can retrace the path.
    const path = [...position.taskTrail, position.route];
    const entries = [step(path[0], current?.route ?? null)];
    for (let index = 1; index < path.length; index++) {
      entries.push({
        ...step(path[index], path[index - 1]),
        taskTrail: path.slice(0, index),
      });
    }
    return entries;
  }
  const route = position?.route ?? fallback;
  if (tab === "notes" && state.tab !== tab) {
    const list = parentRoute(route);
    if (list) {
      return [workspaceList(state, list), step(route, list)];
    }
  }
  return openRoute(state, current, route);
}

function openParent(
  state: WorkspaceState,
  current: TabPosition,
): HistoryEntry[] {
  const trail = current.taskTrail;
  if (trail) {
    const entry = rewind(trail[trail.length - 1]);
    if (trail.length > 1) {
      entry.taskTrail = trail.slice(0, -1);
    }
    return [entry];
  }
  return openRoute(state, current, parentRoute(current.route) ?? current.route);
}

function openRoute(
  state: WorkspaceState,
  current: TabPosition | undefined,
  route: ParsedRoute,
  switchedTask = false,
): HistoryEntry[] {
  const from = current?.route;
  if (from && routeEquals(from, route)) {
    return [
      {
        route,
        action: "none",
        beneath: state.beneath,
        taskTrail: current.taskTrail,
      },
    ];
  }
  if (isWorkspaceList(route)) {
    return [workspaceList(state, route)];
  }
  if (switchedTask && from?.threadId && from.threadId !== route.threadId) {
    const list = parentRoute(route);
    if (list && isWorkspaceList(list)) {
      return [workspaceList(state, list), step(route, list)];
    }
  }
  if (!from || routeSamePlace(from, route)) {
    return [correctRoute(state, current, route)];
  }
  if (routeAscentSteps(from, route) !== null) {
    return [
      routeSamePlace(state.beneath, route)
        ? rewind(route)
        : replace(route, state.beneath),
    ];
  }
  return [step(route, from)];
}

function followLink(
  current: TabPosition | undefined,
  route: ParsedRoute,
  browserPushed = false,
): HistoryEntry {
  const from = current?.route;
  const entry = browserPushed
    ? { ...replace(route, from ?? null), browserPushed: true }
    : step(route, from ?? null);
  if (from && isNote(route)) {
    if (isTask(from)) {
      entry.taskTrail = [from];
    } else if (current.taskTrail && isNote(from)) {
      entry.taskTrail = [...current.taskTrail, from];
    }
  }
  return entry;
}

function correctRoute(
  state: WorkspaceState,
  current: TabPosition | undefined,
  route: ParsedRoute,
) {
  const entry = replace(route, state.beneath);
  if (current?.taskTrail && isNote(route)) {
    entry.taskTrail = current.taskTrail;
  }
  return entry;
}

function externalEntry(
  state: WorkspaceState,
  from: ParsedRoute | undefined,
  route: ParsedRoute,
  takesCurrentEntry: boolean,
): HistoryEntry[] {
  const path = [route];
  for (let parent = parentRoute(route); parent; parent = parentRoute(parent)) {
    path.unshift(parent);
  }
  const held = from
    ? path.findIndex((screen) => routeEquals(screen, from))
    : -1;
  let beneath = takesCurrentEntry ? state.beneath : (from ?? null);
  return path.slice(held + 1).map((screen, index) => {
    const entry =
      takesCurrentEntry && index === 0
        ? replace(screen, beneath)
        : step(screen, beneath);
    beneath = screen;
    return entry;
  });
}

function browserArrived(
  state: WorkspaceState,
  {
    route,
    record,
    initial,
    rewind: asked,
  }: Extract<WorkspaceEvent, { type: "browser-arrived" }>,
): WorkspaceTransition {
  if (asked && isWorkspaceList(asked.route)) {
    // This can be an intermediate stop on a legacy rewind. Update the
    // observed location without remembering this screen for any tab.
    const reached = {
      ...state,
      beneath: record?.beneath ?? null,
      depth: record ? record.depth : 0,
    };
    return plan(reached, [workspaceList(reached, asked.route), ...asked.then]);
  }
  const destination =
    asked && routeSamePlace(asked.route, route) ? asked.route : route;
  if (record) {
    const reached = remember(
      state,
      { route, taskTrail: record.taskTrail },
      record,
    );
    return plan(reached, [], {
      route: destination,
      taskTrail: record.taskTrail,
    });
  }
  const arrival = initial
    ? transitionWorkspace(state, { type: "open-address", route })
    : transitionWorkspace(state, {
        type: "follow-link",
        route,
        browserPushed: true,
      });
  return plan(state, arrival.plan.entries, {
    route: destination,
    taskTrail: arrival.plan.entries.at(-1)?.taskTrail,
  });
}

function remember(
  state: WorkspaceState,
  position: TabPosition,
  { beneath, depth }: VisitEntry,
): WorkspaceState {
  const tab = tabOf(position);
  return { tab, tabs: { ...state.tabs, [tab]: position }, beneath, depth };
}

function workspaceList(
  state: WorkspaceState,
  route: ParsedRoute,
): HistoryEntry {
  return state.beneath
    ? { ...rewind(route), steps: state.depth ?? 1 }
    : replace(route, null);
}

function plan(
  state: WorkspaceState,
  entries: HistoryEntry[],
  position: TabPosition | undefined = entries.at(-1),
): WorkspaceTransition {
  const destination = position
    ? { route: position.route, tab: tabOf(position) }
    : null;
  return { state, plan: { entries, destination } };
}

function tabOf(position: TabPosition) {
  return position.taskTrail ? "tasks" : routeTab(position.route);
}

function step(route: ParsedRoute, beneath: ParsedRoute | null): HistoryEntry {
  return { route, action: "push", beneath };
}

function replace(
  route: ParsedRoute,
  beneath: ParsedRoute | null,
): HistoryEntry {
  return { route, action: "replace", beneath };
}

function rewind(route: ParsedRoute): HistoryEntry {
  return { route, action: "traverse", beneath: null };
}

export function isNote(route: ParsedRoute) {
  return route.kind === "notes" && Boolean(route.noteId);
}

export function isTask(route: ParsedRoute) {
  return routeTab(route) === "tasks" && Boolean(route.threadId);
}
