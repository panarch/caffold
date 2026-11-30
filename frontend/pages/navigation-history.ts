import {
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

// One entry the browser history should hold: its route, whether it is pushed,
// replaces the current entry, rewinds one entry to it, or leaves the history
// alone, and the route of the entry under it.
export interface HistoryEntry {
  route: ParsedRoute | null | undefined;
  action: string;
  beneath: ParsedRoute | null;
}

// What a history entry records: the address of the entry under it.
export interface HistoryRecord {
  beneath: string | null;
}

// The browser keeps one history list, and its Back and Forward walk it in the
// order the person moved, so Back returns to the screen just left. This
// decides what each route request does to that list. Moving to another screen
// adds an entry, whatever the screen and whichever tab it is in. Changing only
// how the same screen is shown replaces the current entry. A request for a
// screen the current one sits under, which is what a visible Back asks for,
// never adds an entry: it rewinds when the entry under the current one shows
// that screen, and otherwise takes the current entry's place, so the screen
// left by going up drops out of the history.
//
// Each tab remembers the screen it last showed, however the person arrived
// there, so choosing a tab reopens that screen as one more entry.
//
// Every resolver answers with the entries the history should hold, in the order
// they are written, so a request that needs several is not a special case.
export class NavigationHistory {
  private tabs: Record<WorkspaceTab, ParsedRoute | null> = emptyTabs();
  // The route of the entry under the current one, which decides whether going
  // up can rewind.
  private beneath: ParsedRoute | null = null;

  // What to do with the browser history for an ordinary route request.
  resolve(
    currentRoute: ParsedRoute | null | undefined,
    route: ParsedRoute | null | undefined,
  ): HistoryEntry[] {
    if (!route || (currentRoute && routeEquals(currentRoute, route))) {
      return [noChange(route, this.beneath)];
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

  // A native link is the browser's own navigation, so its entry already
  // exists and only the record is missing: the screen it was followed from is
  // under it, in whichever tab the link lands.
  resolveFollowedLink(
    beneath: ParsedRoute | null | undefined,
    route: ParsedRoute,
  ): HistoryEntry[] {
    return [replacement(route, beneath ?? null)];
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

  // Moves the record onto an entry the caller has written, and remembers its
  // screen for its tab. A rewind is committed when the browser reaches the
  // entry, through `restore`.
  commit(entry: HistoryEntry | null | undefined) {
    if (
      !entry?.route ||
      (entry.action !== NAVIGATION_HISTORY_ACTION.PUSH &&
        entry.action !== NAVIGATION_HISTORY_ACTION.REPLACE)
    ) {
      return;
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
    if (route) {
      this.remember(route);
    }
  }

  // What the current entry records.
  record(): HistoryRecord {
    return { beneath: this.beneath ? routeUrl(this.beneath) : null };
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
