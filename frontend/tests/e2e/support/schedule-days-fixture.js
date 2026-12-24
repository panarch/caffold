// Answers what schedules did by day, as the server counts it.

// The edges a request gives its days, in milliseconds.
export function askedDays(query) {
  return query.get("days").split(",").map(Date.parse);
}

export function within(edges, at) {
  return at >= edges[0] && at < edges.at(-1);
}

// What each day holds, by schedule. An occurrence is `{ scheduleId, at }`,
// with the `result` of one that ran.
export function countByDay(edges, occurrences) {
  const days = edges.slice(1).map(() => new Map());
  for (const { scheduleId, at, result } of occurrences.toSorted((a, b) => a.at - b.at)) {
    if (!within(edges, at)) continue;
    const day = days[edges.findLastIndex((edge) => edge <= at)];
    const row = day.get(scheduleId) ?? {
      scheduleId,
      firstAt: instant(at),
      count: 0,
      ...(result && { rejected: 0, unconfirmed: 0 }),
    };
    row.lastAt = instant(at);
    row.count++;
    if (result && result !== "accepted") row[result]++;
    day.set(scheduleId, row);
  }
  return days.map((day) => [...day.values()]);
}

// Runs of one schedule: `{ runId, scheduledAt, attemptedAt, result, reason }`.
export function runPage(query, runs) {
  const edges = askedDays(query);
  const limit = Number(query.get("limit"));
  const found = runs
    .filter(({ attemptedAt }) => within(edges, Date.parse(attemptedAt)))
    .toSorted((a, b) =>
      (a.result === "accepted") - (b.result === "accepted")
      || Date.parse(b.attemptedAt) - Date.parse(a.attemptedAt));
  return {
    runs: found.slice(0, limit).map(({ runId, scheduledAt, attemptedAt, result, reason }) =>
      ({ runId, scheduledAt, attemptedAt, result, reason })),
    more: found.length > limit,
  };
}

// One Bot's run history. A run names its `schedule`. The list can change under
// the page, and every request for days is kept.
export async function mockRunHistory(page, botId, runs = []) {
  const history = { runs, requests: [] };
  await page.route("**/api/bots/*/schedule-runs?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const edges = askedDays(query);
    history.requests.push(edges);
    const all = history.runs.map(({ schedule, attemptedAt, result }) =>
      ({ schedule, scheduleId: schedule.scheduleId, at: Date.parse(attemptedAt), result }));
    const earlier = all.map(({ at }) => at).filter((at) => at < edges[0]);
    const found = new Map(all.filter(({ at }) => within(edges, at))
      .map(({ schedule: { scheduleId, name } }) => [scheduleId, { scheduleId, botId, name }]));
    return route.fulfill({
      json: {
        schedules: [...found.values()],
        days: countByDay(edges, all).map((rows) => ({ runs: rows })),
        earlierAt: earlier.length ? instant(Math.max(...earlier)) : null,
      },
    });
  });
  await page.route("**/api/bots/*/schedules/*/runs?*", (route) => {
    const url = new URL(route.request().url());
    const scheduleId = decodeURIComponent(url.pathname.split("/").at(-2));
    const own = history.runs.filter(({ schedule }) => schedule.scheduleId === scheduleId);
    return route.fulfill({ json: runPage(url.searchParams, own) });
  });
  return history;
}

function instant(at) {
  return new Date(at).toISOString().replace(".000Z", "Z");
}
