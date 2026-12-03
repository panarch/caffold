import type { Messages } from "#app/localization.js";

export const copy = {
  unstaged: { en: "Unstaged", ko: "스테이징되지 않음", ja: "未上演" },
  staged: { en: "Staged", ko: "스테이징됨", ja: "上演された" },
  loadingChanges: {
    en: "Loading changes...",
    ko: "변경 사항 불러오는 중…",
    ja: "変更を読み込んでいます…",
  },
  noChanges: {
    en: "No changes.",
    ko: "변경 사항이 없습니다.",
    ja: "変更はありません。",
  },
  oneChange: { en: "{count} change", ko: "변경 {count}개", ja: "{count}変更" },
  changeCount: {
    en: "{count} changes",
    ko: "변경 {count}개",
    ja: "{count}の変更",
  },
  changes: { en: "Changes", ko: "변경 사항", ja: "変更" },
  workingTreeChanges: {
    en: "Working tree changes",
    ko: "작업 트리 변경 사항",
    ja: "作業中のツリー変更",
  },
  showDiffForRepoRelativePath: {
    en: "Show diff for {repoRelativePath}",
    ko: "{repoRelativePath}의 Diff 보기",
    ja: "{repoRelativePath}のDiffを表示する",
  },
} satisfies Messages;
