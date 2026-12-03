import type { Messages } from "#app/localization.js";

export const copy = {
  olderMessagesAreTemporarilyUnavailable: {
    en: "Older messages are temporarily unavailable.",
    ko: "일시적으로 이전 메시지를 불러올 수 없습니다.",
  },
  retryLoadingOlderMessages: {
    en: "Retry loading older messages",
    ko: "이전 메시지 다시 불러오기",
  },
  loadingOlderMessages: {
    en: "Loading older messages...",
    ko: "이전 메시지 불러오는 중…",
  },
  loadOlderMessages: { en: "Load older messages", ko: "이전 메시지 불러오기" },
} satisfies Messages;
