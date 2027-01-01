import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });

test("a web preview link can explain a failed module load without the workspace", { tag: "@server-steady" }, async ({ page }) => {
  await page.route("**/assets/api.js", (route) => route.abort());
  await page.goto("/previews/7d3ec596-5133-4540-bb4b-6ca281834ccb/");

  await expect(page.getByRole("alert")).toHaveText("Could not load web previews.");
  await expect(page.locator("caffold-app-shell")).toHaveCount(0);
});

test("a web preview link reloads against the latest catalog", { tag: "@server-changes" }, async ({ page }) => {
  const previewId = "7d3ec596-5133-4540-bb4b-6ca281834ccb";
  const row = { previewId, url: null, title: "Week", description: "" };
  const groups = [{ kind: "task", id: "planner", name: "Planner", items: [row] }];
  let server = null;
  await page.route("**/api/previews", (route) => route.fulfill({ json: { server, groups } }));

  await page.goto(`/previews/${previewId}/week.html#today`);
  await expect(page.getByRole("alert")).toHaveText("Link unavailable. Check the server and remote access.");
  await expect(page.locator("caffold-app-shell")).toHaveCount(0);

  server = { localUrl: "http://127.0.0.1:5241", remote: { state: "off" } };
  row.url = `${server.localUrl}/${previewId}/`;
  await page.route(`${row.url}**`, (route) => route.fulfill({ contentType: "text/html", body: "Week" }));
  await page.reload();
  await expect(page).toHaveURL(`${row.url}week.html#today`);
});

for (const [reply, reason] of [
  [{ json: { server: null, groups: [] } }, "Web preview not found. Check the link."],
  [{ status: 503 }, "Could not load web previews."],
]) {
  test(`a web preview link explains "${reason}"`, { tag: "@server-steady" }, async ({ page }) => {
    await page.route("**/api/previews", (route) => route.fulfill(reply));
    await page.goto("/previews/7d3ec596-5133-4540-bb4b-6ca281834ccb/");
    await expect(page.getByRole("alert")).toHaveText(reason);
  });
}
