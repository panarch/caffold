import type { Messages } from "#app/localization.js";

export const copy = {
  copyingLabel: { en: "Copying {label}", ko: "{label} 복사 중" },
  copied: { en: "Copied", ko: "복사됨" },
  copyFailedRetryCopyLabel: {
    en: "Copy failed. Retry copy {label}",
    ko: "복사하지 못했습니다. {label} 복사 다시 시도",
  },
  copyFailed: { en: "Copy failed", ko: "복사 실패" },
  copyLabel: { en: "Copy {label}", ko: "{label} 복사" },
  check: { en: "Check", ko: "확인" },
  copy: { en: "Copy", ko: "복사" },
} satisfies Messages;
