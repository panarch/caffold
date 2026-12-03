import type { Messages } from "#app/localization.js";

export const copy = {
  unknown: { en: "Unknown", ko: "알 수 없음", ja: "不明" },
  added: { en: "Added", ko: "추가됨", ja: "追加" },
  modified: { en: "Modified", ko: "수정됨", ja: "変更" },
  deleted: { en: "Deleted", ko: "삭제됨", ja: "削除" },
  renamed: { en: "Renamed", ko: "이름 변경됨", ja: "名前変更" },
  copied: { en: "Copied", ko: "복사됨", ja: "コピー" },
  typeChanged: { en: "Type changed", ko: "유형 변경됨", ja: "種類変更" },
  unmerged: { en: "Unmerged", ko: "병합되지 않음", ja: "未マージ" },
} satisfies Messages;
