import type { Messages } from "#app/localization.js";

export const copy = {
  fileWasDeletedInSelectedScopeViews: {
    en: "This file was deleted in the selected scope. {views}",
    ko: "선택한 범위에서 삭제된 파일입니다. {views}",
    ja: "このファイルは選択した範囲で削除されました。{views}",
  },
  sourceUnavailableForFile: {
    en: "Source is unavailable for this file.",
    ko: "이 파일의 원본을 볼 수 없습니다.",
    ja: "このファイルにはソースが利用できません。",
  },
  viewPreview: { en: "View preview", ko: "미리보기", ja: "プレビューを見る" },
  previewUnavailableForFile: {
    en: "Preview is unavailable for this file.",
    ko: "이 파일은 미리 볼 수 없습니다.",
    ja: "このファイルにはプレビューが使用できません。",
  },
  viewSource: { en: "View source", ko: "원본 보기", ja: "ソースを表示する" },
  noChangesInScope: {
    en: "No changes in this scope.",
    ko: "이 범위에는 변경 사항이 없습니다.",
    ja: "この範囲での変更はありません。",
  },
  diffAndVisualRemainAvailable: {
    en: "Diff and Visual remain available.",
    ko: "Diff 보기와 이미지 보기를 사용할 수 있습니다.",
    ja: "DiffとVisualは引き続き使用可能です。",
  },
  visualRemainsAvailable: {
    en: "Visual remains available.",
    ko: "이미지 보기를 사용할 수 있습니다.",
    ja: "視覚的な痕跡は依然として存在します。",
  },
  diffRemainsAvailable: {
    en: "Diff remains available.",
    ko: "Diff 보기를 사용할 수 있습니다.",
    ja: "Diffは引き続き利用可能です。",
  },
} satisfies Messages;
