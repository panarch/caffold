import type { Messages } from "#app/localization.js";

export const copy = {
  noDiffForFile: {
    en: "No diff for this file.",
    ko: "이 파일에 표시할 Diff가 없습니다.",
  },
  gitDiff: { en: "Git diff", ko: "Git Diff" },
  fileDiff: { en: "File diff", ko: "파일 Diff" },
} satisfies Messages;
