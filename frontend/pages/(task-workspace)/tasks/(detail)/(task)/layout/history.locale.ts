import type { Messages } from "#app/localization.js";

export const copy = {
  someEarlierMessagesCouldNotBeConnectedReopenTask: {
    en: "Some earlier messages could not be connected. Reopen the Task to refresh its history.",
    ko: "일부 이전 메시지를 연결하지 못했습니다. 작업을 다시 열어 기록을 새로 고치세요.",
  },
  historyDidNotProvideValidContinuationRetryLoadEarlier: {
    en: "History did not provide a valid continuation. Retry to load earlier messages.",
    ko: "이전 메시지로 이어지는 기록을 확인할 수 없습니다. 다시 시도하세요.",
  },
  historyMadeNoProgressRetryLoadEarlierMessages: {
    en: "History made no progress. Retry to load earlier messages.",
    ko: "기록을 불러와도 이전 메시지가 추가되지 않았습니다. 다시 시도하세요.",
  },
} satisfies Messages;
