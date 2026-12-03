import type { Messages } from "#app/localization.js";

export const copy = {
  toolCall: {
    en: "Tool call",
    ko: "도구 호출",
    ja: "ツールコール",
    es: "Llamada de herramienta",
    "zh-Hans": "工具呼叫",
    "zh-Hant": "工具呼叫",
  },
  completed: {
    en: "Completed",
    ko: "완료",
    ja: "完了",
    es: "Completada",
    "zh-Hans": "已完成",
    "zh-Hant": "已完成",
  },
  failed: {
    en: "Failed",
    ko: "실패",
    ja: "失敗",
    es: "Error",
    "zh-Hans": "失败",
    "zh-Hant": "失敗",
  },
  declined: {
    en: "Declined",
    ko: "거절됨",
    ja: "拒否",
    es: "Rechazada",
    "zh-Hans": "拒绝的",
    "zh-Hant": "拒絕了",
  },
  inProgress: {
    en: "In progress",
    ko: "진행 중",
    ja: "進行中",
    es: "En curso",
    "zh-Hans": "正在进行中",
    "zh-Hant": "正在進行中",
  },
} satisfies Messages;
