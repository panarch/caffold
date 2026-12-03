import type { Messages } from "#app/localization.js";

export const copy = {
  codexReturnedUnknownResetOutcome: {
    en: "Codex returned an unknown reset outcome.",
    ko: "Codex가 알 수 없는 초기화 결과를 반환했습니다.",
    ja: "Codexは不明なリセット結果を返しました。",
    es: "Codex devolvió un resultado de reinicio desconocido.",
  },
  codexStatusUnavailable: {
    en: "Codex status is unavailable.",
    ko: "Codex 상태를 사용할 수 없습니다.",
    ja: "Codexのステータスは利用できません。",
    es: "El estado de Codex no está disponible.",
  },
  rateLimitsResetWithOneCredit: {
    en: "Rate limits reset with one credit.",
    ko: "크레딧 1개로 사용량 한도를 초기화했습니다.",
    ja: "レート制限は1つのクレジットでリセットされます。",
    es: "Los límites de tasa se restablecen con un crédito.",
  },
  resetRequestWasAlreadyCompleted: {
    en: "This reset request was already completed.",
    ko: "이 초기화 요청은 이미 완료되었습니다.",
    ja: "このリセットリクエストはすでに完了しています。",
    es: "Esta solicitud de restablecimiento ya se ha completado.",
  },
  codexReportsNoEligibleRateLimitWindowReset: {
    en: "Codex reports no eligible rate-limit window to reset.",
    ko: "Codex에서 초기화할 수 있는 사용량 한도 구간이 없습니다.",
    ja: "Codexは、リセットする対象となるレート制限ウィンドウがないと報告しています。",
    es: "Codex no reporta ninguna ventana de límite de tasa elegible para restablecer.",
  },
  codexReportsNoResetCreditAvailable: {
    en: "Codex reports no reset credit available.",
    ko: "Codex에서 사용할 수 있는 초기화 크레딧이 없습니다.",
    ja: "Codexでは、リセットクレジットが利用可能であると報告されていません。",
    es: "Codex no reporta crédito de reinicio disponible.",
  },
  codexAcceptedResetButStatusCouldNotBeRefreshed: {
    en: "Codex accepted the reset, but status could not be refreshed: {detail}. Retry uses the same request.",
    ko: "Codex가 초기화를 수락했으나 상태를 새로 고치지 못했습니다. {detail}. 재시도 시 같은 요청을 사용합니다.",
    ja: "Codexはリセットを受け入れましたが、ステータスを更新できませんでした：{detail}。再試行には同じリクエストを使用します。",
    es: "Codex aceptó el restablecimiento, pero no se pudo actualizar el estado: {detail}. Intente de nuevo usando la misma solicitud.",
  },
  couldNotConfirmWhetherCodexUsedResetDetailRetry: {
    en: "Could not confirm whether Codex used the reset: {detail}. Retry uses the same request.",
    ko: "Codex가 초기화 크레딧을 사용했는지 확인하지 못했습니다. {detail}. 재시도 시 같은 요청을 사용합니다.",
    ja: "Codexがリセットを使用したかどうかを確認できませんでした：{detail}。再試行では同じリクエストを使用します。",
    es: "No se pudo confirmar si Codex utilizó el reinicio: {detail}. Intente de nuevo utilizando la misma solicitud.",
  },
} satisfies Messages;
