import type { Messages } from "#app/localization.js";

export const copy = {
  makesControlsIconsSpacingAndInterfaceTextLargerOr: {
    en: "Makes controls, icons, spacing, and interface text larger or smaller.",
    ko: "컨트롤, 아이콘, 간격 및 인터페이스 글자의 크기를 조절합니다.",
  },
  changesSizeTaskConversationsAndLongFormReviews: {
    en: "Changes the size of task conversations and long-form reviews.",
    ko: "작업 대화와 긴 리뷰의 글자 크기를 조절합니다.",
  },
  changesSizeCodeDiffsAndCommandOutput: {
    en: "Changes the size of code, diffs, and command output.",
    ko: "코드, Diff, 명령 출력의 글자 크기를 조절합니다.",
  },
  chooseCaffoldSThemeThenAdjustInterfaceAndText: {
    en: "Choose Caffold's theme, then adjust interface and text size.",
    ko: "Caffold 테마를 선택하고 인터페이스와 글자 크기를 조절하세요.",
  },
  resetAll: { en: "Reset all", ko: "모두 초기화" },
  appearanceSettings: { en: "Appearance settings", ko: "모양 설정" },
  useLabelTheme: { en: "Use {label} theme", ko: "{label} 테마 사용" },
  theme: { en: "Theme", ko: "테마" },
  useYourSystemSettingOrAlwaysUseLightOr: {
    en: "Use your system setting, or always use Light or Dark.",
    ko: "시스템 설정을 따르거나 라이트 또는 다크 테마를 선택할 수 있습니다.",
  },
  resetTheme: { en: "Reset theme", ko: "테마 초기화" },
  conversationAndCodePreview: {
    en: "Conversation and code preview",
    ko: "대화 및 코드 미리보기",
  },
  exampleReviewRequest: {
    en: "Keep the review focused.",
    ko: "핵심 변경 사항을 중심으로 리뷰해 줘.",
  },
  reviewComplete: { en: "Review complete", ko: "리뷰 완료" },
  changedBehaviorCoveredByFocusedTest: {
    en: "The changed behavior is covered by a focused test.",
    ko: "변경된 동작을 전용 테스트에서 확인했습니다.",
  },
  adjustLabelValueText: {
    en: "Adjust {label} ({valueText})",
    ko: "{label} 조정({valueText})",
  },
  resetSetting: { en: "Reset {setting}", ko: "{setting} 초기화" },
} satisfies Messages;
