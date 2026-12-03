import type { Messages } from "#app/localization.js";

export const copy = {
  unstaged: { en: "Unstaged", ko: "스테이징되지 않음" },
  staged: { en: "Staged", ko: "스테이징됨" },
  loadingChanges: { en: "Loading changes...", ko: "변경 사항 불러오는 중…" },
  noChanges: { en: "No changes.", ko: "변경 사항이 없습니다." },
  oneChange: { en: "{count} change", ko: "변경 {count}개" },
  changeCount: { en: "{count} changes", ko: "변경 {count}개" },
  changes: { en: "Changes", ko: "변경 사항" },
  workingTreeChanges: { en: "Working tree changes", ko: "작업 트리 변경 사항" },
  showDiffForRepoRelativePath: {
    en: "Show diff for {repoRelativePath}",
    ko: "{repoRelativePath}의 Diff 보기",
  },
} satisfies Messages;
