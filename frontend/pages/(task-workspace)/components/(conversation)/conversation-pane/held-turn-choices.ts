// A Task holds its confirmed turn's choices until the Composer can be shown
// the settings that recorded them. A held Task remembers the minimum session
// revision. Zero lets the next settings through, including after a restart.
type Phase = "unheld" | "held";
type Event = "confirm" | "settingsReady" | "restart" | "forget";

const TRANSITIONS: Record<Phase, Partial<Record<Event, Phase>>> = {
  unheld: { confirm: "held" },
  held: {
    confirm: "held",
    settingsReady: "unheld",
    restart: "held",
    forget: "unheld",
  },
};

export class HeldTurnChoices {
  private readonly minimumRevision = new Map<string, number>();

  hold(threadId: string, revision: number | null) {
    this.transition(threadId, "confirm", revision ?? 0);
  }

  // Release is delivered once. The caller shows the Task settings to the
  // Composer before resetting the choices that were covering them.
  forSettings(threadId: string, revision = 0): "none" | "hold" | "release" {
    const minimum = this.minimumRevision.get(threadId);
    if (minimum !== undefined && revision < minimum) return "hold";
    return this.transition(threadId, "settingsReady") === "unheld"
      ? "release"
      : "none";
  }

  restartRevision(threadId: string) {
    this.transition(threadId, "restart");
  }

  forget(threadId: string) {
    this.transition(threadId, "forget");
  }

  clear() {
    for (const threadId of this.minimumRevision.keys()) this.forget(threadId);
  }

  private transition(threadId: string, event: Event, revision = 0) {
    const phase = this.minimumRevision.has(threadId) ? "held" : "unheld";
    const next = TRANSITIONS[phase][event];
    if (next === "held") this.minimumRevision.set(threadId, revision);
    if (next === "unheld") this.minimumRevision.delete(threadId);
    return next;
  }
}
