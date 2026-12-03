import type { Messages } from "#app/localization.js";

export const copy = {
  retryResetRequest: {
    en: "Retry this reset request?",
    ko: "이 초기화 요청을 다시 시도할까요?",
    ja: "このリセットリクエストをもう一度実行しますか？",
  },
  useCodexResetCredit: {
    en: "Use a Codex reset credit?",
    ko: "Codex 초기화 크레딧을 사용할까요?",
    ja: "Codexのリセットクレジットを使用しますか？",
  },
  caffoldWillRetrySameRequestSoCodexWillNot: {
    en: "Caffold will retry the same request, so Codex will not spend another credit if it already completed.",
    ko: "같은 요청을 다시 보내므로 이미 완료된 경우 Codex 크레딧을 추가로 사용하지 않습니다.",
    ja: "Caffold は同じリクエストを再度試行するため、すでに完了している場合は Codex が別のクレジットを使用することはありません。",
  },
  codexWillUseOneResetCreditIfEligibleRate: {
    en: "Codex will use one reset credit if an eligible rate-limit window can be reset. A used credit cannot be restored.",
    ko: "초기화 가능한 구간이 있으면 Codex가 크레딧 한 개로 사용량 한도를 초기화합니다. 사용한 크레딧은 복구할 수 없습니다.",
    ja: "Codexは、対象となるレート制限ウィンドウをリセットできる場合、1つのリセットクレジットを使用します。使用済みのクレジットは復元できません。",
  },
  expiresExpiry: {
    en: "· expires {expiry}",
    ko: "· {expiry} 만료",
    ja: "· 有効期限 {expiry}",
  },
  expirationUnknown: {
    en: " · expiration unknown",
    ko: " · 만료일 미상",
    ja: " · 有効期限不明",
  },
  codexWillChooseAvailableCreditExpirationNotKnownIn: {
    en: "Codex will choose an available credit. Its expiration is not known in advance.",
    ko: "Codex가 사용 가능한 크레딧을 선택합니다. 어떤 크레딧이 언제 만료될지는 미리 알 수 없습니다.",
    ja: "Codexは利用可能なクレジットを選択します。その有効期限は事前にわかりません。",
  },
  retryRequest: {
    en: "Retry request",
    ko: "요청 다시 시도",
    ja: "リクエストを再試行",
  },
  useResetCredit: {
    en: "Use reset credit",
    ko: "초기화 크레딧 사용",
    ja: "リセットクレジットを使う",
  },
  cancel: { en: "Cancel", ko: "취소", ja: "キャンセル" },
  rateLimitReset: {
    en: "Rate-limit reset",
    ko: "사용량 한도 초기화",
    ja: "使用制限のリセット",
  },
} satisfies Messages;
