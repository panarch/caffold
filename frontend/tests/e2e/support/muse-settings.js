export const museSettings = {
  installation: { state: "ready", version: "Muse Code 1.4.29" },
  cliPath: "/opt/" + "local-workspace-".repeat(10) + "/bin/muse",
  daemonVersion: "1.4.28",
  workspaceTrust: true,
  account: { state: "accountLogin", credentialRequired: true, label: "Muse Tester" },
  usage: { tier: "Test", window: { usedPercent: 25, windowDurationMins: 300, resetsAtMs: null }, weekly: { usedPercent: 100, resetsAtMs: null, windowDurationMins: null } },
  models: [{ model: "muse-test", displayName: "Muse " + "Model".repeat(28) }],
  error: null,
};
