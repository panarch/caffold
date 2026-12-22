import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./page.js");
const grok = registry.element("caffold-settings-grok-page").prototype;
after(() => registry.restore());

test("reads each block for itself, so one silent source costs one block", () => {
  const owner = {
    status: {
      executable: { path: "/Users/example/.local/bin/grok", version: "grok 1.0.100 (a43f92cc35ed) [alpha]" },
      leader: { socketPath: "/Users/example/.grok/leader-caffold.sock", running: true, socketStale: false, pid: 36832, version: "1.0.98" },
      connection: { state: "ready", agentVersion: "1.0.100", authMethods: ["cached_token", "Grok"], defaultAuthMethod: "cached_token" },
      auth: { cachedSignIn: true },
      problems: { auth: "Grok did not answer within 30 seconds" },
    },
    statusState: "loaded",
  };
  const value = (rows, key) => rows.find((row) => row.key === key);

  assert.equal(value(grok.agentRows.call(owner), "version").value, "grok 1.0.100 (a43f92cc35ed) [alpha]");
  assert.equal(value(grok.accountRows.call(owner), "account").value, "Unavailable — Grok did not answer within 30 seconds");
  assert.equal(value(grok.accountRows.call(owner), "method").value, "Unknown");
  assert.equal(value(grok.leaderRows.call(owner), "leader").value, "Running · pid 36832");
  assert.deepEqual(value(grok.leaderRows.call(owner), "leader-build"), {
    key: "leader-build",
    label: "Leader build",
    value: "1.0.98 — differs from the installed 1.0.100",
    state: "negative",
  });
  assert.equal(value(grok.connectionRows.call(owner), "connection").value, "Connected · agent 1.0.100");
  assert.equal(value(grok.connectionRows.call(owner), "auth-methods").value, "cached_token · Grok");

  owner.status = {
    leader: { socketPath: "/Users/example/.grok/leader-caffold.sock", running: false, socketStale: false },
    connection: { state: "down", authMethods: [] },
    auth: { cachedSignIn: false },
    problems: { executable: "grok was not found on PATH, in ~/.grok/bin or in ~/.local/bin. Install the Grok CLI to use Grok." },
  };
  assert.equal(value(grok.agentRows.call(owner), "version").state, "negative");
  assert.equal(value(grok.agentRows.call(owner), "path").value, "Unknown");
  assert.equal(value(grok.accountRows.call(owner), "account").value, "Signed out — no cached sign-in");
  assert.equal(value(grok.leaderRows.call(owner), "leader").value, "Not running — starts with the first Grok Task");
  assert.equal(value(grok.leaderRows.call(owner), "leader-build").value, "—");
  assert.equal(
    value(grok.connectionRows.call(owner), "connection").value,
    "Not connected — connects with the first Grok Task",
  );

  owner.statusState = "unavailable";
  assert.equal(grok.unansweredRows.call(owner)[0].value, "Unavailable — The server did not answer.");
});

test("a filled usage block shows used percent and the period the leader returned", () => {
  const owner = {
    status: {
      usage: {
        percent: 8,
        period: {
          type: "USAGE_PERIOD_TYPE_WEEKLY",
          end: "2026-09-14T06:12:36.569711+00:00",
        },
        onDemand: { used: 25, cap: 100 },
        prepaid: { balance: 12 },
      },
    },
    statusState: "loaded",
  };
  const value = (rows, key) => rows.find((row) => row.key === key);

  const rows = grok.usageRows.call(owner);
  assert.equal(value(rows, "usage").label, "Weekly");
  assert.match(value(rows, "usage").value, /^8% used · resets /);
  assert.equal(value(rows, "on-demand").value, "25 used · cap 100");
  assert.equal(value(rows, "prepaid").value, "12");
});

test("a period at zero used still says 0% used", () => {
  const owner = {
    status: {
      usage: {
        percent: 0,
        period: {
          type: "USAGE_PERIOD_TYPE_WEEKLY",
          end: "2026-09-14T06:12:36.569711+00:00",
        },
      },
    },
    statusState: "loaded",
  };

  const row = grok.usageRows.call(owner).find((row) => row.key === "usage");
  assert.match(row.value, /^0% used · resets /);
});

test("a silent billing source costs the usage block and no more", () => {
  const owner = {
    status: {
      executable: { path: "/Users/example/.local/bin/grok", version: "grok 1.0.100 (a43f92cc35ed) [alpha]" },
      leader: { socketPath: "/Users/example/.grok/leader-caffold.sock", running: true, socketStale: false, pid: 36832, version: "1.0.100" },
      connection: { state: "ready", agentVersion: "1.0.100", authMethods: ["cached_token"], defaultAuthMethod: "cached_token" },
      auth: {
        cachedSignIn: true,
        verified: { authenticated: true, mode: "Oidc", subscriptionTier: "SuperGrok", email: "user@example.com" },
      },
      problems: { usage: "Grok answered billing without usage" },
    },
    statusState: "loaded",
  };
  const value = (rows, key) => rows.find((row) => row.key === key);

  assert.equal(
    value(grok.usageRows.call(owner), "usage").value,
    "Unavailable — Grok answered billing without usage",
  );
  assert.equal(value(grok.usageRows.call(owner), "usage").state, "negative");
  assert.equal(value(grok.accountRows.call(owner), "account").value, "user@example.com · SuperGrok");
  assert.equal(value(grok.leaderRows.call(owner), "leader").value, "Running · pid 36832");
});

test("a missing leader leaves usage unanswered without starting one", () => {
  const owner = {
    status: {
      leader: { socketPath: "/Users/example/.grok/leader-caffold.sock", running: false, socketStale: false },
      connection: { state: "down", authMethods: [] },
      auth: { cachedSignIn: true },
    },
    statusState: "loaded",
  };
  const value = (rows, key) => rows.find((row) => row.key === key);

  assert.equal(
    value(grok.usageRows.call(owner), "usage").value,
    "Reported once Caffold is connected",
  );
  assert.equal(
    value(grok.accountRows.call(owner), "account").value,
    "Cached sign-in present — verified once Caffold is connected",
  );
  assert.equal(
    value(grok.leaderRows.call(owner), "leader").value,
    "Not running — starts with the first Grok Task",
  );
});
