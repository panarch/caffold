// The server behind Settings → Voice Input, and the changes it was sent.
export async function installVoiceSettings(page, overrides = {}) {
  const state = {
    selected: "whisper",
    installed: false,
    downloading: false,
    downloadError: null,
    openai: false,
    gemini: false,
    grok: false,
    keywords: [],
    ...overrides,
  };
  const requests = [];
  const settings = () => ({
    selected: state.selected,
    whisper: {
      model: "large-v3-turbo",
      bytes: 1_624_555_275,
      installed: state.installed,
      downloading: state.downloading,
      downloadError: state.downloadError,
    },
    openai: { model: "gpt-transcribe", keyConfigured: state.openai },
    gemini: { model: "gemini-transcribe-1", keyConfigured: state.gemini },
    grok: { model: "grok-voice-transcribe-2.0", keyConfigured: state.grok },
    keywords: state.keywords,
  });
  await page.route("**/api/voice/settings", (route) =>
    route.fulfill({ json: settings() }),
  );
  // Tidies the lines as the server does: trimmed, without blank or repeated lines.
  await page.route("**/api/voice/keywords", (route) => {
    const body = route.request().postDataJSON();
    requests.push(["keywords", body]);
    state.keywords = [
      ...new Set(body.keywords.map((line) => line.trim()).filter(Boolean)),
    ];
    return route.fulfill({ json: settings() });
  });
  await page.route("**/api/voice/provider", (route) => {
    const body = route.request().postDataJSON();
    requests.push(["provider", body]);
    state.selected = body.provider;
    return route.fulfill({ json: settings() });
  });
  await page.route("**/api/voice/model/install", (route) => {
    requests.push(["download"]);
    state.downloading = true;
    return route.fulfill({ json: settings() });
  });
  await page.route("**/api/voice/model", (route) => {
    requests.push(["remove-model"]);
    state.downloading = false;
    state.installed = false;
    return route.fulfill({ json: settings() });
  });
  await page.route("**/api/voice/keys/*", (route) => {
    const request = route.request();
    const provider = new URL(request.url()).pathname.split("/").at(-1);
    requests.push([
      request.method(),
      provider,
      request.method() === "PUT" ? request.postDataJSON() : null,
    ]);
    state[provider] = request.method() === "PUT";
    return route.fulfill({ json: settings() });
  });
  return { state, requests };
}
