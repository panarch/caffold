import type { Messages } from "#app/localization.js";

export const copy = {
  unknown: { en: "Unknown", ko: "알 수 없음" },
  added: { en: "Added", ko: "추가됨" },
  modified: { en: "Modified", ko: "수정됨" },
  deleted: { en: "Deleted", ko: "삭제됨" },
  renamed: { en: "Renamed", ko: "이름 변경됨" },
  copied: { en: "Copied", ko: "복사됨" },
  typeChanged: { en: "Type changed", ko: "유형 변경됨" },
  unmerged: { en: "Unmerged", ko: "병합되지 않음" },
} satisfies Messages;
