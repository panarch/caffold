import type { Messages } from "#app/localization.js";

export const copy = {
  open: { en: "OPEN", ko: "열림", ja: "開いている", es: "Aire libre" },
  closed: { en: "CLOSED", ko: "닫힘", ja: "閉じた", es: "Cerrado" },
  merged: { en: "MERGED", ko: "병합됨", ja: "統合された", es: "UNIDO" },
  approved: { en: "APPROVED", ko: "승인됨", ja: "認可された", es: "APROBADO" },
  changesRequested: {
    en: "CHANGES_REQUESTED",
    ko: "변경 요청됨",
    ja: "変更要求",
    es: "CAMBIOS_SOLICITADOS",
  },
  commented: {
    en: "COMMENTED",
    ko: "의견 남김",
    ja: "コメントされた",
    es: "COMENTADO",
  },
  dismissed: {
    en: "DISMISSED",
    ko: "리뷰 취소됨",
    ja: "解雇された",
    es: "DESPEDIDO",
  },
  pending: { en: "PENDING", ko: "대기 중", ja: "目前の", es: "En espera de" },
} satisfies Messages;
