import type { Messages } from "#app/localization.js";

export const copy = {
  navigatorPane: {
    en: "review navigator",
    ko: "리뷰 탐색기",
    ja: "レビューナビゲーター",
  },
  resizePane: {
    en: "Resize review navigator",
    ko: "리뷰 탐색기 크기 조절",
    ja: "レビューナビゲーターの幅を変更",
  },
  taskReview: { en: "Task review", ko: "작업 리뷰", ja: "タスクのレビュー" },
  reviewNavigator: {
    en: "Review navigator",
    ko: "리뷰 탐색기",
    ja: "レビューナビゲーター",
  },
  reviewFile: { en: "Review file", ko: "파일 리뷰", ja: "レビューファイル" },
  files: { en: "Files", ko: "파일", ja: "ファイル" },
  branchChanges: {
    en: "Branch changes",
    ko: "브랜치 변경 사항",
    ja: "支店の変更",
  },
  workingTreeChanges: {
    en: "Working tree changes",
    ko: "작업 트리 변경 사항",
    ja: "作業中のツリー変更",
  },
  changes: { en: "Changes", ko: "변경 사항", ja: "変更" },
  show: { en: "Show", ko: "표시", ja: "表示" },
  diff: { en: "Diff", ko: "Diff", ja: "Diff" },
  visual: { en: "Visual", ko: "이미지 보기", ja: "ビジュアル" },
  source: { en: "Source", ko: "원본", ja: "ソース" },
  preview: { en: "Preview", ko: "미리보기", ja: "プレビュー" },
  reviewViewer: {
    en: "Review viewer",
    ko: "리뷰 뷰어",
    ja: "レビュービューア",
  },
  branchComparison: {
    en: "Branch comparison",
    ko: "브랜치 비교",
    ja: "支店の比較",
  },
  workingTree: { en: "Working tree", ko: "작업 트리", ja: "作業中のツリー" },
  failedUpdateFailedMessage: {
    en: "{failed} update failed: {message}",
    ko: "{failed} 업데이트 실패: {message}",
    ja: "{failed}の更新に失敗しました：{message}",
  },
  noDefinitionFound: {
    en: "No definition found.",
    ko: "정의를 찾지 못했습니다.",
    ja: "定義が見つかりません。",
  },
  noReferencesFound: {
    en: "No references found.",
    ko: "참조를 찾지 못했습니다.",
    ja: "参照が見つかりません。",
  },
  definedInFileNameLineLineOutsideFolderCaffoldServes: {
    en: "Defined in {fileName}, line {line}, outside the folder Caffold serves.",
    ko: "Caffold가 제공하는 폴더 밖의 {fileName} 파일 {line}행에 정의되어 있습니다.",
    ja: "{fileName}、ライン{line}、およびフォルダCaffoldの外側に定義されています。",
  },
} satisfies Messages;
