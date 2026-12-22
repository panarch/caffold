import type { HistoryEntry, Rewind } from "./policy.js";

export type NavigationState =
  | { node: "ready" }
  | { node: "writing" }
  | { node: "traversing"; rewind: Rewind; index?: number; depth?: number };

// Only ready starts a write or a traversal. Writing is synchronous but the
// browser can report each write before it returns. A traversal ends later,
// when the browser delivers the reached entry.
const edges = {
  ready: ["writing", "traversing"],
  writing: ["ready"],
  traversing: ["ready"],
} satisfies Record<NavigationState["node"], NavigationState["node"][]>;

interface NavigationRequest {
  type: "request";
  entries: HistoryEntry[];
  available: number;
  index?: number;
  depth?: number;
}

export type NavigationEvent =
  | NavigationRequest
  | { type: "arrival"; traversal: boolean; index?: number; depth?: number }
  | { type: "written" }
  | { type: "failed" };

type Effect =
  | { type: "ignore" }
  | { type: "settled" }
  | { type: "write"; entries: HistoryEntry[] }
  | { type: "go"; distance: number }
  | { type: "restore"; rewind?: Rewind };

interface Transition {
  state: NavigationState;
  effect: Effect;
}

export function transitionNavigation(
  state: NavigationState,
  event: NavigationEvent,
): Transition {
  switch (event.type) {
    case "request":
      if (state.node === "ready") {
        return startRequest(state, event);
      }
      break;
    case "arrival": {
      if (state.node === "writing") {
        break;
      }
      if (state.node === "ready") {
        return { state, effect: { type: "restore" } };
      }
      // A competing browser navigation wins. A legacy entry can lack a depth,
      // in which case the reached record supplies the next step of the rewind.
      const expected =
        event.traversal &&
        (state.index === undefined ||
          event.index === undefined ||
          state.index === event.index) &&
        (state.depth === undefined ||
          event.depth === undefined ||
          state.depth === event.depth);
      return move(
        state,
        { node: "ready" },
        {
          type: "restore",
          rewind: expected ? state.rewind : undefined,
        },
      );
    }
    case "written":
      if (state.node === "writing") {
        return move(state, { node: "ready" }, { type: "settled" });
      }
      break;
    case "failed":
      if (state.node !== "ready") {
        return move(state, { node: "ready" }, { type: "settled" });
      }
      break;
  }
  return { state, effect: { type: "ignore" } };
}

function startRequest(
  state: Extract<NavigationState, { node: "ready" }>,
  request: NavigationRequest,
): Transition {
  const [first, ...then] = request.entries;
  if (!first || first.action === "none") {
    return { state, effect: { type: "settled" } };
  }
  if (first.action !== "traverse") {
    return move(
      state,
      { node: "writing" },
      { type: "write", entries: request.entries },
    );
  }

  const distance = Math.min(first.steps ?? 1, request.available);
  if (distance <= 0) {
    const root: HistoryEntry = {
      route: first.route,
      action: "replace",
      beneath: null,
      ...(first.taskTrail && { taskTrail: first.taskTrail }),
    };
    return move(
      state,
      { node: "writing" },
      { type: "write", entries: [root, ...then] },
    );
  }
  return move(
    state,
    {
      node: "traversing",
      rewind: { route: first.route, then },
      index: request.index === undefined ? undefined : request.index - distance,
      depth: request.depth === undefined ? undefined : request.depth - distance,
    },
    { type: "go", distance },
  );
}

function move(
  previous: NavigationState,
  state: NavigationState,
  effect: Effect,
): Transition {
  const allowed: readonly NavigationState["node"][] = edges[previous.node];
  if (!allowed.includes(state.node)) {
    throw new Error(
      `Invalid navigation transition: ${previous.node} -> ${state.node}`,
    );
  }
  return { state, effect };
}
