import { installTaskLoopFixture } from "./task-loop-fixture.js";

export async function seedNoteLinkTask(page, threadId) {
  await stubLinkedNotes(page);
  const scenario = await installTaskLoopFixture(page, {
    completedAssistantResponse: [
      "Saved it as [Storage decision](/notes/storage).",
      "Compare it with [Storage beside Inbox](/notes/storage?beside=inbox).",
      "[Settings](/settings)",
    ].join("\n\n"),
    threadId,
  });
  await scenario.seedCompletedTask();
  return scenario;
}

async function stubLinkedNotes(page) {
  const writer = { threadId: "task-writer", state: "active", displayName: "Write storage notes" };
  const notes = {
    storage: { id: "storage", name: "Storage decision", content: "# Storage\n\nKeep one copy. See [Inbox](/notes/inbox).\n" },
    inbox: { id: "inbox", name: "Inbox", content: "# Inbox\n" },
  };
  await page.route(/\/api\/notes(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        directories: [],
        notes: Object.values(notes).map(({ id, name }) => ({ id, name, updatedAtMs: 2_000 })),
      },
    }),
  );
  await page.route(/\/api\/notes\/[^/?]+(?:\?|$)/, (route) => {
    const noteId = new URL(route.request().url()).pathname.split("/").pop();
    return route.fulfill({
      json: {
        ...notes[noteId],
        location: [],
        createdAtMs: 1_000,
        updatedAtMs: 2_000,
        createdBy: writer,
        updatedBy: writer,
      },
    });
  });
}
