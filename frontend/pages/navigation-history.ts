import {
  type ParsedRoute,
  parseLinkRoute,
  routeTab,
  routeUrl,
} from "../navigation-routes.js";
import {
  type NavigationEvent,
  type NavigationState,
  transitionNavigation,
} from "./navigation-history/machine.js";
import {
  type HistoryEntry,
  initialWorkspace,
  isNote,
  isTask,
  type TabPosition,
  transitionWorkspace,
  type WorkspaceIntent,
  type WorkspaceTab,
} from "./navigation-history/policy.js";

export {
  type HistoryEntry,
  NAVIGATION_HISTORY_ACTION,
  type WorkspaceIntent,
  type WorkspacePlan,
  type WorkspaceTab,
} from "./navigation-history/policy.js";

const WORKSPACE_TABS = ["tasks", "bots", "notes", "settings"] as const;

export type NoteBackTarget = "task" | "note" | "list";

// Older entries record only the address under them.
export interface HistoryRecord {
  beneath: string | null;
  depth?: number;
  taskTrail?: string[];
}

type StoredPosition = string | { route: string; taskTrail: string[] } | null;

export interface HistoryBrowser {
  index?: number;
  length: number;
  firstRetainedDepth: number;
  write(entry: HistoryEntry, record: HistoryRecord): void;
  go(distance: number): void;
  saveTabs(): void;
  showAfterInterruptedWrite(route: ParsedRoute): void;
}

// Coordinates workspace decisions with the browser. The policy owns the
// remembered positions. The execution machine controls writes and traversal.
export class NavigationHistory {
  private workspace = initialWorkspace;
  private control: NavigationState = { node: "ready" };

  get ready() {
    return this.control.node === "ready";
  }

  get writing() {
    return this.control.node === "writing";
  }

  get selectedTab() {
    return this.workspace.tab;
  }

  get noteBackTarget(): NoteBackTarget {
    const target = this.plan({ type: "note-back" }).destination?.route;
    if (target && isTask(target)) return "task";
    return target && isNote(target) ? "note" : "list";
  }

  plan(intent: WorkspaceIntent) {
    return transitionWorkspace(this.workspace, intent).plan;
  }

  apply(entries: HistoryEntry[], browser: HistoryBrowser): boolean {
    if (!this.execute(entries, browser)) {
      return false;
    }
    const last = entries.at(-1);
    return !last || Boolean(this.settle(last.route, browser));
  }

  arrive(
    route: ParsedRoute,
    record: Partial<HistoryRecord> | null,
    cause: "initial" | "traversal" | "navigation",
    browser: HistoryBrowser,
  ) {
    const effect = this.dispatch({
      type: "arrival",
      traversal: cause === "traversal",
      index: browser.index,
      depth: record?.depth,
    });
    if (effect.type !== "restore") {
      return null;
    }

    const reached = transitionWorkspace(this.workspace, {
      type: "browser-arrived",
      route,
      record: record && readRecord(record, route),
      initial: cause === "initial",
      rewind: effect.rewind,
    });
    this.workspace = reached.state;
    const { entries, destination } = reached.plan;
    if (!destination) {
      return null;
    }

    if (entries.length) {
      if (!this.execute(entries, browser)) {
        return null;
      }
    } else if (record) {
      browser.saveTabs();
    }
    return this.settle(destination.route, browser);
  }

  private settle(route: ParsedRoute, browser: HistoryBrowser) {
    const { entries, destination } = transitionWorkspace(this.workspace, {
      type: "settle-entry",
      route,
      firstRetainedDepth: browser.firstRetainedDepth,
      canGoBack: (browser.index ?? browser.length - 1) > 0,
    }).plan;
    return !entries.length || this.execute(entries, browser)
      ? destination
      : null;
  }

  private execute(entries: HistoryEntry[], browser: HistoryBrowser): boolean {
    const depth = this.workspace.depth;
    const available =
      browser.index ??
      Math.min(
        browser.length - 1,
        depth === undefined ? Infinity : depth - browser.firstRetainedDepth,
      );
    const effect = this.dispatch({
      type: "request",
      entries,
      available,
      index: browser.index,
      depth,
    });
    if (effect.type === "go") {
      try {
        browser.go(-effect.distance);
      } catch (error) {
        this.dispatch({ type: "failed" });
        throw error;
      }
      return false;
    }
    if (effect.type !== "write") {
      return effect.type === "settled";
    }

    let lastWritten: HistoryEntry | undefined;
    try {
      for (const entry of effect.entries) {
        const record = this.recordAfter(entry, browser.firstRetainedDepth);
        browser.write(entry, record);
        this.commit(entry, record);
        lastWritten = entry;
      }
      this.dispatch({ type: "written" });
    } catch (error) {
      this.dispatch({ type: "failed" });
      if (lastWritten) {
        browser.showAfterInterruptedWrite(lastWritten.route);
      }
      throw error;
    } finally {
      browser.saveTabs();
    }
    return true;
  }

  private dispatch(event: NavigationEvent) {
    const { state, effect } = transitionNavigation(this.control, event);
    this.control = state;
    return effect;
  }

  // Accept each entry only after the History API has written its record.
  private commit(entry: HistoryEntry, record: HistoryRecord) {
    if (entry.action === "push" || entry.action === "replace") {
      this.workspace = transitionWorkspace(this.workspace, {
        type: "entry-written",
        position: { route: entry.route, taskTrail: entry.taskTrail },
        visit: { beneath: entry.beneath, depth: record.depth },
      }).state;
    }
  }

  private recordAfter(
    entry: HistoryEntry,
    firstRetainedDepth: number,
  ): HistoryRecord {
    let depth = this.workspace.depth;
    if (!entry.beneath) {
      depth = firstRetainedDepth;
    } else if (
      depth !== undefined &&
      (entry.action === "push" || entry.browserPushed)
    ) {
      depth++;
    }
    return {
      beneath: entry.beneath ? routeUrl(entry.beneath) : null,
      ...(depth !== undefined && { depth }),
      ...(entry.taskTrail && { taskTrail: entry.taskTrail.map(routeUrl) }),
    };
  }

  tabRoutes() {
    const stored: Record<WorkspaceTab, StoredPosition> = {
      tasks: null,
      bots: null,
      notes: null,
      settings: null,
    };
    for (const tab of WORKSPACE_TABS) {
      const position = this.workspace.tabs[tab];
      if (!position) continue;
      const route = routeUrl(position.route);
      stored[tab] = position.taskTrail
        ? { route, taskTrail: position.taskTrail.map(routeUrl) }
        : route;
    }
    return stored;
  }

  restoreTabRoutes(stored: unknown) {
    if (!stored || typeof stored !== "object") return;
    const tabs: Partial<Record<WorkspaceTab, TabPosition>> = {};
    for (const tab of WORKSPACE_TABS) {
      const value = (stored as Record<string, unknown>)[tab];
      if (
        (tab === "tasks" || tab === "bots") &&
        value &&
        typeof value === "object" &&
        "route" in value &&
        "taskTrail" in value
      ) {
        const route = routeAt(value.route);
        const taskTrail = route && readTaskTrail(value.taskTrail, route);
        if (route && taskTrail?.[0] && routeTab(taskTrail[0]) === tab)
          tabs[tab] = { route, taskTrail };
      } else {
        const route = routeAt(value);
        if (route && routeTab(route) === tab) tabs[tab] = { route };
      }
    }
    this.workspace = transitionWorkspace(this.workspace, {
      type: "restore-tabs",
      tabs,
    }).state;
  }
}

function readRecord(record: Partial<HistoryRecord>, route: ParsedRoute) {
  const beneath = routeAt(record.beneath);
  const depth = record.depth;
  return {
    beneath,
    depth:
      depth !== undefined &&
      Number.isSafeInteger(depth) &&
      depth >= (beneath ? 1 : 0)
        ? depth
        : beneath
          ? undefined
          : 0,
    taskTrail: readTaskTrail(record.taskTrail, route),
  };
}

function routeAt(address: unknown) {
  return typeof address === "string" ? parseLinkRoute(address) : null;
}

function readTaskTrail(
  value: unknown,
  destination: ParsedRoute,
): ParsedRoute[] | undefined {
  if (!isNote(destination) || !Array.isArray(value) || !value.length)
    return undefined;
  const trail: ParsedRoute[] = [];
  for (const address of value) {
    const route = routeAt(address);
    if (!route || !(trail.length ? isNote(route) : isTask(route)))
      return undefined;
    trail.push(route);
  }
  return trail;
}
