import { requestJson } from "./request.js";

export async function getDecisionModelSettings() {
  return requestJson("/api/decision-model/settings");
}

export async function selectDecisionModelProvider(provider: string) {
  return requestJson(
    "/api/decision-model/provider",
    {},
    {
      method: "PUT",
      body: { provider },
    },
  );
}

export async function saveDecisionModelCriteria(criteria: string) {
  return requestJson(
    "/api/decision-model/criteria",
    {},
    {
      method: "PUT",
      body: { criteria },
    },
  );
}

export async function storeDecisionModelKey(provider: string, key: string) {
  return requestJson(
    `/api/decision-model/keys/${encodeURIComponent(provider)}`,
    {},
    {
      method: "PUT",
      body: { key },
    },
  );
}

export async function removeDecisionModelKey(provider: string) {
  return requestJson(
    `/api/decision-model/keys/${encodeURIComponent(provider)}`,
    {},
    { method: "DELETE" },
  );
}
