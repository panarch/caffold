import type { Messages } from "#app/localization.js";

export const copy = {
  sidePanel: { en: "review side panel", ko: "리뷰 사이드 패널" },
  resizePane: {
    en: "Resize review side panel",
    ko: "리뷰 사이드 패널 크기 조절",
  },
  backCompare: { en: "Back to compare", ko: "비교로 돌아가기" },
  comparedFiles: { en: "Compared files", ko: "비교한 파일" },
  fileNoLongerPartComparison: {
    en: "This file is no longer part of the comparison.",
    ko: "이 파일은 더 이상 비교 대상에 포함되지 않습니다.",
  },
  changes: { en: "Changes", ko: "변경 사항" },
} satisfies Messages;
