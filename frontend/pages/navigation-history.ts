import {
  isWorkspaceList,
  type ParsedRoute,
  parentRoute,
  parseLinkRoute,
  routeAscentSteps,
  routeEquals,
  routeSamePlace,
  routeTab,
  routeUrl,
} from "../navigation-routes.js";

export const NAVIGATION_HISTORY_ACTION = {
  PUSH: "push",
  REPLACE: "replace",
  TRAVERSE: "traverse",
  NONE: "none",
};

const WORKSPACE_TABS = ["tasks", "notes", "settings"] as const;

type WorkspaceTab = (typeof WORKSPACE_TABS)[number];

export type NavigationSource = "task-switcher" | "workspace-tab";

// A route to write or traverse to, and the preceding route for a new entry.
export interface HistoryEntry {
  route: ParsedRoute | null | undefined;
  action: string;
  beneath: ParsedRoute | null;
  // A native link has already appended the entry whose state we replace.
  browserPushed?: boolean;
  steps?: number;
}

// Older entries record only the address under them.
export interface HistoryRecord {
  beneath: string | null;
  depth?: number;
}

// The browser owns Back and Forward. A workspace list opens
// on the first Caffold entry, where the browser's next Back leaves the app.
// A Task chosen in the switcher and a Note reopened from its tab each sit
// directly above their workspace list.
// Other moves to another screen add an entry. Changing only
// how the same screen is shown replaces the current entry. A request for a
// screen the current one sits under, which is what a visible Back asks for,
// never adds an entry: it rewinds when the entry under the current one shows
// that screen, and otherwise takes the current entry's place, so the screen
// left by going up drops out of the history.
//
// Each tab remembers the screen it last showed, however the person arrived
// there, so choosing a tab reopens that screen.
//
// Every resolver answers with the entries the history should hold, in the order
// they are written, so a request that needs several is not a special case.
export class NavigationHistory {
  private tabs: Record<WorkspaceTab, ParsedRoute | null> = emptyTabs();
  // The route of the entry under the current one, which decides whether going
  // up can rewind.
  private beneath: ParsedRoute | null = null;
  // Distance from the start of this visit. Older entries identify only
  // their immediate predecessor, so they can be followed one at a time.
  private depth: number | undefined = 0;

  // What to do with the browser history for an ordinary route request.
  resolve(
    currentRoute: ParsedRoute | null | undefined,
    route: ParsedRoute | null | undefined,
    source?: NavigationSource,
  ): HistoryEntry[] {
    if (!route || (currentRoute && routeEquals(currentRoute, route))) {
      return [noChange(route, this.beneath)];
    }

    if (isWorkspaceList(route)) {
      return [this.workspaceListEntry(route)];
    }

    const switchedTask =
      source === "task-switcher" &&
      currentRoute?.threadId &&
      currentRoute.threadId !== route.threadId;
    const reopenedNote = source === "workspace-tab" && route.kind === "notes";
    if (switchedTask || reopenedNote) {
      const list = parentRoute(route);
      if (list && isWorkspaceList(list)) {
        return [this.workspaceListEntry(list), step(route, list)];
      }
    }

    if (!currentRoute || routeSamePlace(currentRoute, route)) {
      return [replacement(route, this.beneath)];
    }

    if (routeAscentSteps(currentRoute, route) !== null) {
      return [
        routeSamePlace(this.beneath, route)
          ? rewind(route)
          : replacement(route, this.beneath),
      ];
    }

    return [step(route, currentRoute)];
  }

  // A detail link keeps its source beneath it, whichever tab it lands in.
  // A committed browser navigation needs only its record. On the History
  // fallback the shell creates the entry in the current document.
  resolveFollowedLink(
    beneath: ParsedRoute | null | undefined,
    route: ParsedRoute,
    alreadyCommitted = true,
  ): HistoryEntry[] {
    return alreadyCommitted
      ? [{ ...replacement(route, beneath ?? null), browserPushed: true }]
      : [step(route, beneath ?? null)];
  }

  // What the history needs for a route that arrived from outside a route
  // request: an address the browser loaded or a notification opening its
  // Task. Neither is a move from where the person was, so the screens the route
  // sits under go in beneath it and Back walks up them instead of leaving the
  // application or returning to whatever the arrival interrupted. Each entry
  // records the one written before it, so the caller writes them in order.
  //
  // `beneath` is the route the entry under this arrival holds, and screens it
  // already covers are not written again. `takesCurrentEntry` says the browser
  // has already put the route in an entry, which the chain grows from instead
  // of adding one more.
  resolveEntry(
    beneath: ParsedRoute | null | undefined,
    route: ParsedRoute,
    takesCurrentEntry: boolean,
  ): HistoryEntry[] {
    const chain: ParsedRoute[] = [];
    for (let above = parentRoute(route); above; above = parentRoute(above)) {
      chain.unshift(above);
    }
    chain.push(route);

    const held = beneath
      ? chain.findIndex((screen) => routeEquals(screen, beneath))
      : -1;
    let under = takesCurrentEntry ? this.beneath : (beneath ?? null);
    return (held < 0 ? chain : chain.slice(held + 1)).map((screen, index) => {
      const entry =
        takesCurrentEntry && index === 0
          ? replacement(screen, under)
          : step(screen, under);
      under = screen;
      return entry;
    });
  }

  // Canonicalizing a URL, replacing an unreachable subject, or settling a
  // rewind on the screen it was asked for refines where the person already is,
  // so it never adds an entry.
  resolveCorrection(route: ParsedRoute): HistoryEntry[] {
    return [replacement(route, this.beneath)];
  }

  // Use the browser's first entry for this visit even when the list was
  // reached by Back, Forward, a link, or a reload.
  workspaceListEntry(route: ParsedRoute): HistoryEntry {
    if (!this.beneath) {
      return replacement(route, null);
    }
    return { ...rewind(route), steps: this.depth ?? 1 };
  }

  // Moves the record onto an entry the caller has written, and remembers its
  // screen for its tab. A rewind is committed when the browser reaches the
  // entry, through `restore`.
  commit(entry: HistoryEntry | null | undefined, firstRetainedDepth = 0) {
    if (
      !entry?.route ||
      (entry.action !== NAVIGATION_HISTORY_ACTION.PUSH &&
        entry.action !== NAVIGATION_HISTORY_ACTION.REPLACE)
    ) {
      return;
    }

    if (!entry.beneath) {
      this.depth = firstRetainedDepth;
    } else if (
      this.depth !== undefined &&
      (entry.action === NAVIGATION_HISTORY_ACTION.PUSH || entry.browserPushed)
    ) {
      this.depth++;
    }
    this.beneath = entry.beneath;
    this.remember(entry.route);
  }

  // Takes up the entry the browser reached: its record, and its screen as the
  // last one its tab showed.
  restore(
    record: Partial<HistoryRecord> | null | undefined,
    route: ParsedRoute | null | undefined,
  ) {
    this.beneath = routeAt(record?.beneath);
    const depth = record?.depth;
    this.depth =
      depth !== undefined &&
      Number.isSafeInteger(depth) &&
      depth >= (this.beneath ? 1 : 0)
        ? depth
        : this.beneath
          ? undefined
          : 0;
    if (route) {
      this.remember(route);
    }
  }

  // What the current entry records.
  record(): HistoryRecord {
    return {
      beneath: this.beneath ? routeUrl(this.beneath) : null,
      ...(this.depth !== undefined && { depth: this.depth }),
    };
  }

  // Where a bottom tab reopens. A tab that has not been visited opens the
  // route its owner supplies.
  routeForTab(tab: unknown, fallbackRoute?: ParsedRoute | null) {
    return this.tabs[tab as WorkspaceTab] ?? fallbackRoute ?? null;
  }

  // Each tab's last screen as an address, for keeping across a reload.
  tabRoutes() {
    return Object.fromEntries(
      WORKSPACE_TABS.map((tab) => {
        const route = this.tabs[tab];
        return [tab, route ? routeUrl(route) : null];
      }),
    );
  }

  // Takes back addresses kept by `tabRoutes`, each only for the tab it
  // belongs to.
  restoreTabRoutes(stored: unknown) {
    const routes = (stored ?? {}) as Partial<Record<WorkspaceTab, unknown>>;
    for (const tab of WORKSPACE_TABS) {
      const route = routeAt(routes[tab]);
      if (route && routeTab(route) === tab) {
        this.tabs[tab] = route;
      }
    }
  }

  private remember(route: ParsedRoute) {
    this.tabs[routeTab(route)] = route;
  }
}

function step(route: ParsedRoute, beneath: ParsedRoute | null): HistoryEntry {
  return { route, action: NAVIGATION_HISTORY_ACTION.PUSH, beneath };
}

function replacement(
  route: ParsedRoute,
  beneath: ParsedRoute | null,
): HistoryEntry {
  return { route, action: NAVIGATION_HISTORY_ACTION.REPLACE, beneath };
}

function rewind(route: ParsedRoute): HistoryEntry {
  return { route, action: NAVIGATION_HISTORY_ACTION.TRAVERSE, beneath: null };
}

function noChange(
  route: ParsedRoute | null | undefined,
  beneath: ParsedRoute | null,
): HistoryEntry {
  return { route, action: NAVIGATION_HISTORY_ACTION.NONE, beneath };
}

// The route an address names, when it is one of this application's.
function routeAt(address: unknown) {
  return typeof address === "string" ? parseLinkRoute(address) : null;
}

function emptyTabs(): Record<WorkspaceTab, ParsedRoute | null> {
  return { tasks: null, notes: null, settings: null };
}
