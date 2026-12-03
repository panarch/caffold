import type { Messages } from "#app/localization.js";

export const copy = {
  noAgentOfferedModel: {
    en: "No agent offered a model.",
    ko: "사용 가능한 모델을 제공한 에이전트가 없습니다.",
    ja: "代理店はモデルを提供していません。",
    es: "Ningún agente ofreció un modelo.",
    "zh-Hans": "没有智能体提供模型。",
    "zh-Hant": "沒有代理程式提供模型。",
  },
  requestFailed: {
    en: "The request failed.",
    ko: "요청에 실패했습니다.",
    ja: "リクエストに失敗しました。",
    es: "La solicitud falló.",
    "zh-Hans": "请求失败。",
    "zh-Hant": "請求失敗。",
  },
} satisfies Messages;
