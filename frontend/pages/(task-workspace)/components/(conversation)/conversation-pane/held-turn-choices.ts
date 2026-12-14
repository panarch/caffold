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

  hold(taskId: string, revision: number | null) {
    this.transition(taskId, "confirm", revision ?? 0);
  }

  // Release is delivered once. The caller shows the Task settings to the
  // Composer before resetting the choices that were covering them.
  forSettings(taskId: string, revision = 0): "none" | "hold" | "release" {
    const minimum = this.minimumRevision.get(taskId);
    if (minimum !== undefined && revision < minimum) return "hold";
    return this.transition(taskId, "settingsReady") === "unheld"
      ? "release"
      : "none";
  }

  restartRevision(taskId: string) {
    this.transition(taskId, "restart");
  }

  forget(taskId: string) {
    this.transition(taskId, "forget");
  }

  clear() {
    for (const taskId of this.minimumRevision.keys()) this.forget(taskId);
  }

  private transition(taskId: string, event: Event, revision = 0) {
    const phase = this.minimumRevision.has(taskId) ? "held" : "unheld";
    const next = TRANSITIONS[phase][event];
    if (next === "held") this.minimumRevision.set(taskId, revision);
    if (next === "unheld") this.minimumRevision.delete(taskId);
    return next;
  }
}
