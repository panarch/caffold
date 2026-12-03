import type { Messages } from "#app/localization.js";

export const copy = {
  sidePanel: { en: "review side panel", ko: "리뷰 사이드 패널" },
  resizePane: {
    en: "Resize review side panel",
    ko: "리뷰 사이드 패널 크기 조절",
  },
  backPRFiles: { en: "Back to PR files", ko: "PR 파일로 돌아가기" },
  diffUnavailable: {
    en: "Diff unavailable.",
    ko: "Diff를 표시할 수 없습니다.",
  },
  pullRequestFiles: { en: "Pull request files", ko: "풀 리퀘스트 파일" },
  changes: { en: "Changes", ko: "변경 사항" },
} satisfies Messages;
