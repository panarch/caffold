import type { Messages } from "#app/localization.js";

export const copy = {
  copyingMessage: {
    en: "Copying message",
    ko: "메시지 복사 중",
    ja: "メッセージをコピーする",
  },
  copied: { en: "Copied", ko: "복사됨", ja: "コピーしました" },
  copyFailedRetryCopyMessage: {
    en: "Copy failed. Retry copy message",
    ko: "복사하지 못했습니다. 메시지 복사 다시 시도",
    ja: "コピーに失敗しました。コピーメッセージを再試行してください。",
  },
  copyFailedRetry: {
    en: "Copy failed — retry",
    ko: "복사 실패 · 다시 시도",
    ja: "コピーに失敗しました。再試行してください",
  },
  copyMessage: {
    en: "Copy message",
    ko: "메시지 복사",
    ja: "メッセージをコピーする",
  },
  check: { en: "Check", ko: "확인", ja: "確認" },
  copy: { en: "Copy", ko: "복사", ja: "コピー" },
} satisfies Messages;
