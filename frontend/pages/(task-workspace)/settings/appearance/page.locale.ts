import type { Messages } from "#app/localization.js";

export const copy = {
  makesControlsIconsSpacingAndInterfaceTextLargerOr: {
    en: "Makes controls, icons, spacing, and interface text larger or smaller.",
    ko: "컨트롤, 아이콘, 간격 및 인터페이스 글자의 크기를 조절합니다.",
    ja: "コントロール、アイコン、間隔、インターフェーステキストを大きくしたり小さくしたりします。",
  },
  changesSizeTaskConversationsAndLongFormReviews: {
    en: "Changes the size of task conversations and long-form reviews.",
    ko: "작업 대화와 긴 리뷰의 글자 크기를 조절합니다.",
    ja: "タスクの会話と長文レビューの文字サイズを変更します。",
  },
  changesSizeCodeDiffsAndCommandOutput: {
    en: "Changes the size of code, diffs, and command output.",
    ko: "코드, Diff, 명령 출력의 글자 크기를 조절합니다.",
    ja: "コード、Diff、コマンド出力の文字サイズを変更します。",
  },
  chooseCaffoldSThemeThenAdjustInterfaceAndText: {
    en: "Choose Caffold's theme, then adjust interface and text size.",
    ko: "Caffold 테마를 선택하고 인터페이스와 글자 크기를 조절하세요.",
    ja: "Caffoldのテーマを選択し、その後、インターフェースとテキストサイズを調整します。",
  },
  resetAll: { en: "Reset all", ko: "모두 초기화", ja: "すべてリセットする" },
  appearanceSettings: {
    en: "Appearance settings",
    ko: "모양 설정",
    ja: "外観設定",
  },
  useLabelTheme: {
    en: "Use {label} theme",
    ko: "{label} 테마 사용",
    ja: "{label}テーマを使用する",
  },
  theme: { en: "Theme", ko: "테마", ja: "テーマ" },
  useYourSystemSettingOrAlwaysUseLightOr: {
    en: "Use your system setting, or always use Light or Dark.",
    ko: "시스템 설정을 따르거나 라이트 또는 다크 테마를 선택할 수 있습니다.",
    ja: "システム設定を使用するか、常にライトまたはダークを使用してください。",
  },
  resetTheme: {
    en: "Reset theme",
    ko: "테마 초기화",
    ja: "テーマをリセットする",
  },
  conversationAndCodePreview: {
    en: "Conversation and code preview",
    ko: "대화 및 코드 미리보기",
    ja: "会話とコードプレビュー",
  },
  exampleReviewRequest: {
    en: "Keep the review focused.",
    ko: "핵심 변경 사항을 중심으로 리뷰해 줘.",
    ja: "レビューを集中させましょう。",
  },
  reviewComplete: {
    en: "Review complete",
    ko: "리뷰 완료",
    ja: "レビュー完了",
  },
  changedBehaviorCoveredByFocusedTest: {
    en: "The changed behavior is covered by a focused test.",
    ko: "변경된 동작을 전용 테스트에서 확인했습니다.",
    ja: "変更された動作は、集中的なテストの対象となります。",
  },
  adjustLabelValueText: {
    en: "Adjust {label} ({valueText})",
    ko: "{label} 조정({valueText})",
    ja: "{label}（{valueText}）を調整する",
  },
  resetSetting: {
    en: "Reset {setting}",
    ko: "{setting} 초기화",
    ja: "{setting}をリセットする",
  },
} satisfies Messages;
