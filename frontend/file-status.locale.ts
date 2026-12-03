import type { Messages } from "#app/localization.js";

export const copy = {
  unknown: { en: "Unknown", ko: "알 수 없음", ja: "不明", es: "Desconocido" },
  added: { en: "Added", ko: "추가됨", ja: "追加", es: "Añadido" },
  modified: { en: "Modified", ko: "수정됨", ja: "変更", es: "Modificado" },
  deleted: { en: "Deleted", ko: "삭제됨", ja: "削除", es: "Eliminado" },
  renamed: {
    en: "Renamed",
    ko: "이름 변경됨",
    ja: "名前変更",
    es: "Renombrado",
  },
  copied: { en: "Copied", ko: "복사됨", ja: "コピー", es: "Copiado" },
  typeChanged: {
    en: "Type changed",
    ko: "유형 변경됨",
    ja: "種類変更",
    es: "Cambio de tipo",
  },
  unmerged: {
    en: "Unmerged",
    ko: "병합되지 않음",
    ja: "未マージ",
    es: "Sin fusionar",
  },
} satisfies Messages;
