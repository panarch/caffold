// The Bots the shared calendar shows, chosen in this browser. All of them is a
// choice of its own, so a Bot with its first schedule joins it, while a chosen
// few stay as they are.
export type BotChoice = ReadonlySet<string> | null;

const STORAGE_KEY = "caffold:schedule-calendar-bots";

// What cannot be read shows every Bot.
export function storedChoice(): BotChoice {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(STORAGE_KEY) ?? "null",
    );
    return Array.isArray(stored)
      ? new Set(stored.filter((id): id is string => typeof id === "string"))
      : null;
  } catch {
    return null;
  }
}

export function storeChoice(choice: BotChoice) {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(choice && [...choice]),
    );
  } catch {
    // localStorage can be unavailable in private or restricted contexts.
  }
}

// Turning on the last Bot left out is choosing all of them.
export function toggled(choice: BotChoice, botId: string, bots: string[]) {
  const next = new Set(choice ?? bots);
  if (!next.delete(botId)) next.add(botId);
  return bots.every((id) => next.has(id)) ? null : next;
}
