import type { Messages } from "#app/localization.js";

export const copy = {
  details: { en: "Note details", ko: "노트 상세 정보" },
  updated: { en: "Updated", ko: "수정일" },
  created: { en: "Created", ko: "작성일" },
  createdIn: { en: "Created in", ko: "작성한 작업" },
  changedIn: { en: "Changed in", ko: "수정한 작업" },
  deletedTask: { en: "a deleted task", ko: "삭제된 작업" },
  archivedTask: { en: "{name} (archived)", ko: "{name} (보관됨)" },
} satisfies Messages;
