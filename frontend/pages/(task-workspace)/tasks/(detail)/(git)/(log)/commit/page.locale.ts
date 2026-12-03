import type { Messages } from "#app/localization.js";

export const copy = {
  sidePanel: { en: "review side panel", ko: "리뷰 사이드 패널" },
  resizePane: {
    en: "Resize review side panel",
    ko: "리뷰 사이드 패널 크기 조절",
  },
  backCommit: { en: "Back to commit", ko: "커밋으로 돌아가기" },
  commitFiles: { en: "Commit files", ko: "커밋 파일" },
  fileNoLongerPartCommit: {
    en: "This file is no longer part of the commit.",
    ko: "이 파일은 더 이상 이 커밋에 포함되지 않습니다.",
  },
  changes: { en: "Changes", ko: "변경 사항" },
} satisfies Messages;
