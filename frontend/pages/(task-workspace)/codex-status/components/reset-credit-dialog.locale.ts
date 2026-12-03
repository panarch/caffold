import type { Messages } from "#app/localization.js";

export const copy = {
  retryResetRequest: {
    en: "Retry this reset request?",
    ko: "이 초기화 요청을 다시 시도할까요?",
    ja: "このリセットリクエストをもう一度実行しますか？",
    es: "¿Reintentar esta solicitud de restablecimiento?",
    "zh-Hans": "要重试此重置请求吗？",
    "zh-Hant": "要重試此重置請求嗎？",
  },
  useCodexResetCredit: {
    en: "Use a Codex reset credit?",
    ko: "Codex 초기화 크레딧을 사용할까요?",
    ja: "Codexのリセットクレジットを使用しますか？",
    es: "¿Usar un crédito de restablecimiento de Codex?",
    "zh-Hans": "使用Codex重置积分？",
    "zh-Hant": "使用Codex重置信用額度？",
  },
  caffoldWillRetrySameRequestSoCodexWillNot: {
    en: "Caffold will retry the same request, so Codex will not spend another credit if it already completed.",
    ko: "같은 요청을 다시 보내므로 이미 완료된 경우 Codex 크레딧을 추가로 사용하지 않습니다.",
    ja: "Caffold は同じリクエストを再度試行するため、すでに完了している場合は Codex が別のクレジットを使用することはありません。",
    es: "Caffold intentará nuevamente la misma solicitud, por lo que Codex no gastará otro crédito si ya se ha completado.",
    "zh-Hans":
      "Caffold将重试相同的请求，因此如果Codex已经完成，则不会再花费任何信用额度。",
    "zh-Hant":
      "Caffold將重試相同的請求，因此如果Codex已經完成，則不會再花費額外的信用額度。",
  },
  codexWillUseOneResetCreditIfEligibleRate: {
    en: "Codex will use one reset credit if an eligible rate-limit window can be reset. A used credit cannot be restored.",
    ko: "초기화 가능한 구간이 있으면 Codex가 크레딧 한 개로 사용량 한도를 초기화합니다. 사용한 크레딧은 복구할 수 없습니다.",
    ja: "Codexは、対象となるレート制限ウィンドウをリセットできる場合、1つのリセットクレジットを使用します。使用済みのクレジットは復元できません。",
    es: "Codex utilizará un crédito de restablecimiento si se puede restablecer una ventana de límite de tasa elegible. Un crédito utilizado no se puede restaurar.",
    "zh-Hans":
      "如果可以重置符合条件的速率限制窗口，Codex将使用一个重置积分。已使用的积分无法恢复。",
    "zh-Hant":
      "如果可以重置符合條件的速率限制視窗，Codex將使用一個重置積分。已使用的積分無法恢復。",
  },
  expiresExpiry: {
    en: "· expires {expiry}",
    ko: "· {expiry} 만료",
    ja: "· 有効期限 {expiry}",
    es: "· vence {expiry}",
    "zh-Hans": "·到期{expiry}",
    "zh-Hant": "·到期{expiry}",
  },
  expirationUnknown: {
    en: " · expiration unknown",
    ko: " · 만료일 미상",
    ja: " · 有効期限不明",
    es: " · vencimiento desconocido",
    "zh-Hans": " ·保质期未知",
    "zh-Hant": " ·保質期未知",
  },
  codexWillChooseAvailableCreditExpirationNotKnownIn: {
    en: "Codex will choose an available credit. Its expiration is not known in advance.",
    ko: "Codex가 사용 가능한 크레딧을 선택합니다. 어떤 크레딧이 언제 만료될지는 미리 알 수 없습니다.",
    ja: "Codexは利用可能なクレジットを選択します。その有効期限は事前にわかりません。",
    es: "Codex elegirá un crédito disponible. Su vencimiento no se conoce con antelación.",
    "zh-Hans": "Codex将选择可用的信用额度。其到期时间不提前知晓。",
    "zh-Hant": "Codex將選擇可用信用額度。其到期日期未提前知悉。",
  },
  retryRequest: {
    en: "Retry request",
    ko: "요청 다시 시도",
    ja: "リクエストを再試行",
    es: "Reintentar solicitud",
    "zh-Hans": "重试请求",
    "zh-Hant": "重試請求",
  },
  useResetCredit: {
    en: "Use reset credit",
    ko: "초기화 크레딧 사용",
    ja: "リセットクレジットを使う",
    es: "Usar crédito de restablecimiento",
    "zh-Hans": "使用重置信用额度",
    "zh-Hant": "使用重置信用額度",
  },
  cancel: {
    en: "Cancel",
    ko: "취소",
    ja: "キャンセル",
    es: "Cancelar",
    "zh-Hans": "取消",
    "zh-Hant": "取消",
  },
  rateLimitReset: {
    en: "Rate-limit reset",
    ko: "사용량 한도 초기화",
    ja: "使用制限のリセット",
    es: "Restablecimiento del límite de uso",
    "zh-Hans": "速率限制重置",
    "zh-Hant": "速度限制重置",
  },
} satisfies Messages;
