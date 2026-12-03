import type { Messages } from "#app/localization.js";

export const copy = {
  navigatorPane: { en: "review navigator", ko: "리뷰 탐색기" },
  resizePane: { en: "Resize review navigator", ko: "리뷰 탐색기 크기 조절" },
  taskReview: { en: "Task review", ko: "작업 리뷰" },
  reviewNavigator: { en: "Review navigator", ko: "리뷰 탐색기" },
  reviewFile: { en: "Review file", ko: "파일 리뷰" },
  files: { en: "Files", ko: "파일" },
  branchChanges: { en: "Branch changes", ko: "브랜치 변경 사항" },
  workingTreeChanges: { en: "Working tree changes", ko: "작업 트리 변경 사항" },
  changes: { en: "Changes", ko: "변경 사항" },
  show: { en: "Show", ko: "표시" },
  diff: { en: "Diff", ko: "Diff" },
  visual: { en: "Visual", ko: "이미지 보기" },
  source: { en: "Source", ko: "원본" },
  preview: { en: "Preview", ko: "미리보기" },
  reviewViewer: { en: "Review viewer", ko: "리뷰 뷰어" },
  branchComparison: { en: "Branch comparison", ko: "브랜치 비교" },
  workingTree: { en: "Working tree", ko: "작업 트리" },
  failedUpdateFailedMessage: {
    en: "{failed} update failed: {message}",
    ko: "{failed} 업데이트 실패: {message}",
  },
  noDefinitionFound: {
    en: "No definition found.",
    ko: "정의를 찾지 못했습니다.",
  },
  noReferencesFound: {
    en: "No references found.",
    ko: "참조를 찾지 못했습니다.",
  },
  definedInFileNameLineLineOutsideFolderCaffoldServes: {
    en: "Defined in {fileName}, line {line}, outside the folder Caffold serves.",
    ko: "Caffold가 제공하는 폴더 밖의 {fileName} 파일 {line}행에 정의되어 있습니다.",
  },
} satisfies Messages;
