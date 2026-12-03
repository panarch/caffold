import type { Messages } from "#app/localization.js";

export const copy = {
  toolCall: {
    en: "Tool call",
    ko: "도구 호출",
    ja: "ツールコール",
    es: "Llamada de herramienta",
  },
  completed: { en: "Completed", ko: "완료", ja: "完了", es: "Completada" },
  failed: { en: "Failed", ko: "실패", ja: "失敗", es: "Error" },
  declined: { en: "Declined", ko: "거절됨", ja: "拒否", es: "Rechazada" },
  inProgress: {
    en: "In progress",
    ko: "진행 중",
    ja: "進行中",
    es: "En curso",
  },
} satisfies Messages;
