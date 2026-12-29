import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export default async function registerFixture(config) {
  const { baseURL, storageState } = config.projects[0].use;
  const state = await registerBrowser(baseURL, dirname(dirname(storageState)));

  writeFileSync(storageState, JSON.stringify(state), { mode: 0o600 });
}

// Pair with the same local server the test started, through the real routes.
export async function registerBrowser(origin, directory) {
  const url = new URL(origin);
  if (url.hostname !== "127.0.0.1") throw new Error("Expected a local fixture");

  const [port, host] = readFileSync(resolve(directory, "auth/host.key"), "utf8").split("\n");
  if (url.port !== port) throw new Error("Wrong fixture server");

  const issued = await fetch(origin + "/api/auth/pairing-keys", {
    method: "POST",
    redirect: "error",
    headers: { "x-caffold-host": host },
  });
  const { key } = await issued.json();

  const paired = await fetch(origin + "/api/auth/pair", {
    method: "POST",
    headers: { origin, "x-caffold": "1", "content-type": "application/json" },
    body: JSON.stringify({ key }),
  });

  if (paired.status !== 204) throw new Error("Fixture browser could not register");

  const cookie = paired.headers.get("set-cookie");
  const [name, value] = cookie.split(";")[0].split("=");

  return {
    cookies: [
      {
        name,
        value,
        domain: url.hostname,
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: cookie.includes("Secure"),
        sameSite: "Strict",
      },
    ],
    origins: [],
  };
}
