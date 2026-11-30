import type { TerminalSubject } from "#app/api.js";
import type { ParsedRoute } from "#app/navigation-routes.js";

/** Remembers where each terminal was opened and which opening may take the shell. */
export class TerminalNavigation {
  private readonly returnRoutes = {
    task: new Map<string, ParsedRoute>(),
    section: new Map<string, ParsedRoute>(),
  };
  private pendingTake: TerminalSubject | null = null;

  enter(subject: TerminalSubject, from: ParsedRoute | null) {
    const home = homeRoute(subject);
    this.returnRoutes[subject.kind].set(subject.id, { ...(from ?? home) });
    this.pendingTake = subject;
    return subject.kind === "section"
      ? { ...home, sectionSurface: "terminal" }
      : { ...home, terminal: true };
  }

  leave(subject: TerminalSubject) {
    const routes = this.returnRoutes[subject.kind];
    const previous = routes.get(subject.id);
    routes.delete(subject.id);
    return previous ?? homeRoute(subject);
  }

  // Only the terminal requested by the toggle may still take the shell.
  followRoute(route: ParsedRoute | null) {
    const pending = this.pendingTake;
    if (!pending) return;
    const stillOpening =
      pending.kind === "section"
        ? route?.sectionSurface === "terminal" && route.sectionId === pending.id
        : route?.terminal && route.threadId === pending.id;
    if (!stillOpening) this.pendingTake = null;
  }

  consumeActivationMode(subject: TerminalSubject) {
    const pending = this.pendingTake;
    this.pendingTake = null;
    return pending?.kind === subject.kind && pending.id === subject.id
      ? "take"
      : "resume";
  }
}

function homeRoute(subject: TerminalSubject): ParsedRoute {
  return subject.kind === "section"
    ? { kind: "tasks", sectionId: subject.id }
    : { kind: "tasks", threadId: subject.id };
}
