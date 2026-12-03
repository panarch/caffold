import type { Messages } from "#app/localization.js";

export const copy = {
  fileWasDeletedInSelectedScopeViews: {
    en: "This file was deleted in the selected scope. {views}",
    ko: "선택한 범위에서 삭제된 파일입니다. {views}",
  },
  sourceUnavailableForFile: {
    en: "Source is unavailable for this file.",
    ko: "이 파일의 원본을 볼 수 없습니다.",
  },
  viewPreview: { en: "View preview", ko: "미리보기" },
  previewUnavailableForFile: {
    en: "Preview is unavailable for this file.",
    ko: "이 파일은 미리 볼 수 없습니다.",
  },
  viewSource: { en: "View source", ko: "원본 보기" },
  noChangesInScope: {
    en: "No changes in this scope.",
    ko: "이 범위에는 변경 사항이 없습니다.",
  },
  diffAndVisualRemainAvailable: {
    en: "Diff and Visual remain available.",
    ko: "Diff 보기와 이미지 보기를 사용할 수 있습니다.",
  },
  visualRemainsAvailable: {
    en: "Visual remains available.",
    ko: "이미지 보기를 사용할 수 있습니다.",
  },
  diffRemainsAvailable: {
    en: "Diff remains available.",
    ko: "Diff 보기를 사용할 수 있습니다.",
  },
} satisfies Messages;
