import type { Messages } from "#app/localization.js";

export const copy = {
  codexReturnedUnknownResetOutcome: {
    en: "Codex returned an unknown reset outcome.",
    ko: "Codex가 알 수 없는 초기화 결과를 반환했습니다.",
    ja: "Codexは不明なリセット結果を返しました。",
    es: "Codex devolvió un resultado de reinicio desconocido.",
    "zh-Hans": "Codex返回了一个未知的重置结果。",
    "zh-Hant": "Codex返回了一個未知的重置結果。",
  },
  codexStatusUnavailable: {
    en: "Codex status is unavailable.",
    ko: "Codex 상태를 사용할 수 없습니다.",
    ja: "Codexのステータスは利用できません。",
    es: "El estado de Codex no está disponible.",
    "zh-Hans": "Codex状态不可用。",
    "zh-Hant": "Codex狀態不可用。",
  },
  rateLimitsResetWithOneCredit: {
    en: "Rate limits reset with one credit.",
    ko: "크레딧 1개로 사용량 한도를 초기화했습니다.",
    ja: "レート制限は1つのクレジットでリセットされます。",
    es: "Los límites de tasa se restablecen con un crédito.",
    "zh-Hans": "用一笔信用额度重置速率限制。",
    "zh-Hant": "用一筆信用額度重置速率限制。",
  },
  resetRequestWasAlreadyCompleted: {
    en: "This reset request was already completed.",
    ko: "이 초기화 요청은 이미 완료되었습니다.",
    ja: "このリセットリクエストはすでに完了しています。",
    es: "Esta solicitud de restablecimiento ya se ha completado.",
    "zh-Hans": "此重置请求已完成。",
    "zh-Hant": "此重置請求已完成。",
  },
  codexReportsNoEligibleRateLimitWindowReset: {
    en: "Codex reports no eligible rate-limit window to reset.",
    ko: "Codex에서 초기화할 수 있는 사용량 한도 구간이 없습니다.",
    ja: "Codexは、リセットする対象となるレート制限ウィンドウがないと報告しています。",
    es: "Codex no reporta ninguna ventana de límite de tasa elegible para restablecer.",
    "zh-Hans": "Codex报告没有符合条件的速率限制窗口可以重置。",
    "zh-Hant": "Codex報告沒有符合條件的速率限制視窗可以重置。",
  },
  codexReportsNoResetCreditAvailable: {
    en: "Codex reports no reset credit available.",
    ko: "Codex에서 사용할 수 있는 초기화 크레딧이 없습니다.",
    ja: "Codexでは、リセットクレジットが利用可能であると報告されていません。",
    es: "Codex no reporta crédito de reinicio disponible.",
    "zh-Hans": "Codex报告没有可用重置积分。",
    "zh-Hant": "Codex報告沒有可用重置信用額度。",
  },
  codexAcceptedResetButStatusCouldNotBeRefreshed: {
    en: "Codex accepted the reset, but status could not be refreshed: {detail}. Retry uses the same request.",
    ko: "Codex가 초기화를 수락했으나 상태를 새로 고치지 못했습니다. {detail}. 재시도 시 같은 요청을 사용합니다.",
    ja: "Codexはリセットを受け入れましたが、ステータスを更新できませんでした：{detail}。再試行には同じリクエストを使用します。",
    es: "Codex aceptó el restablecimiento, pero no se pudo actualizar el estado: {detail}. Intente de nuevo usando la misma solicitud.",
    "zh-Hans":
      "Codex接受了重置，但状态无法刷新：{detail}。重试使用相同的请求。",
    "zh-Hant":
      "Codex接受了重置，但無法重新整理狀態：{detail}。重試使用相同的請求。",
  },
  couldNotConfirmWhetherCodexUsedResetDetailRetry: {
    en: "Could not confirm whether Codex used the reset: {detail}. Retry uses the same request.",
    ko: "Codex가 초기화 크레딧을 사용했는지 확인하지 못했습니다. {detail}. 재시도 시 같은 요청을 사용합니다.",
    ja: "Codexがリセットを使用したかどうかを確認できませんでした：{detail}。再試行では同じリクエストを使用します。",
    es: "No se pudo confirmar si Codex utilizó el reinicio: {detail}. Intente de nuevo utilizando la misma solicitud.",
    "zh-Hans": "无法确认Codex是否使用了重置：{detail}。重试使用相同的请求。",
    "zh-Hant": "無法確認Codex是否使用了重置：{detail}。重試使用相同的請求。",
  },
} satisfies Messages;
