import type { Messages } from "#app/localization.js";

export const copy = {
  copyingLabel: {
    en: "Copying {label}",
    ko: "{label} 복사 중",
    ja: "{label}をコピー中…",
  },
  copied: { en: "Copied", ko: "복사됨", ja: "コピーしました" },
  copyFailedRetryCopyLabel: {
    en: "Copy failed. Retry copy {label}",
    ko: "복사하지 못했습니다. {label} 복사 다시 시도",
    ja: "コピーに失敗しました。{label}のコピーを再試行",
  },
  copyFailed: {
    en: "Copy failed",
    ko: "복사 실패",
    ja: "コピーに失敗しました",
  },
  copyLabel: { en: "Copy {label}", ko: "{label} 복사", ja: "{label}をコピー" },
  check: { en: "Check", ko: "확인", ja: "確認" },
  copy: { en: "Copy", ko: "복사", ja: "コピー" },
} satisfies Messages;
