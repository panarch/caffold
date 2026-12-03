import type { Messages } from "#app/localization.js";

export const copy = {
  conversation: { en: "Conversation", ko: "대화", ja: "会話" },
  newTask: { en: "New Task", ko: "새 작업", ja: "新規タスク" },
  branch: { en: "Branch", ko: "브랜치", ja: "ブランチ" },
  compareWithBase: {
    en: "Compare with {base}",
    ko: "{base}와 비교",
    ja: "{base}と比較する",
  },
  workingTree: { en: "Working Tree", ko: "작업 트리", ja: "作業ツリー" },
  review: { en: "Review", ko: "리뷰", ja: "見直し" },
  taskView: { en: "Task view", ko: "작업 보기", ja: "タスクビュー" },
  sectionView: { en: "Section view", ko: "섹션 보기", ja: "断面図" },
  open: { en: "Open", ko: "열기", ja: "開く" },
  theDefaultBranch: {
    en: "the default branch",
    ko: "기본 브랜치",
    ja: "既定のブランチ",
  },
} satisfies Messages;
