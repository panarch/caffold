import type { Messages } from "#app/localization.js";

export const copy = {
  details: { en: "Note details", ko: "노트 상세 정보", ja: "ノートの詳細" },
  updated: { en: "Updated", ko: "수정일", ja: "更新日時" },
  created: { en: "Created", ko: "작성일", ja: "作成日時" },
  createdIn: { en: "Created in", ko: "작성한 작업", ja: "作成元" },
  changedIn: { en: "Changed in", ko: "수정한 작업", ja: "更新元" },
  deletedTask: {
    en: "a deleted task",
    ko: "삭제된 작업",
    ja: "削除されたタスク",
  },
  archivedTask: {
    en: "{name} (archived)",
    ko: "{name} (보관됨)",
    ja: "{name}（アーカイブ済み）",
  },
} satisfies Messages;
