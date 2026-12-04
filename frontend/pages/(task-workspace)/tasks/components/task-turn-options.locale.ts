import type { Messages } from "#app/localization.js";

export const copy = {
  noAgentOfferedModel: {
    en: "No agent offered a model.",
    ko: "사용 가능한 모델을 제공한 에이전트가 없습니다.",
    ja: "モデルを提供したエージェントはありません。",
    es: "Ningún agente ofreció un modelo.",
    "zh-Hans": "没有智能体提供模型。",
    "zh-Hant": "沒有代理程式提供模型。",
    pt: "Nenhum agente ofereceu um modelo.",
    fr: "Aucun agent n'a offert de modèle.",
    de: "Kein Agent bot ein Modell an.",
    it: "Nessun agente ha offerto un modello.",
    ru: "Ни один агент не предложил модель.",
    ar: "لم يقدم أي وكيل نموذجا.",
  },
  requestFailed: {
    en: "The request failed.",
    ko: "요청에 실패했습니다.",
    ja: "リクエストに失敗しました。",
    es: "La solicitud falló.",
    "zh-Hans": "请求失败。",
    "zh-Hant": "請求失敗。",
    pt: "O pedido falhou.",
    fr: "La demande a échoué.",
    de: "Der Antrag ist fehlgeschlagen.",
    it: "La richiesta è fallita.",
    ru: "Запрос провалился.",
    ar: "فشل الطلب.",
  },
} satisfies Messages;
