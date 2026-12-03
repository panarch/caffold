import type { Messages } from "#app/localization.js";

export const copy = {
  codexReturnedUnknownResetOutcome: {
    en: "Codex returned an unknown reset outcome.",
    ko: "Codex가 알 수 없는 초기화 결과를 반환했습니다.",
    ja: "Codexは不明なリセット結果を返しました。",
  },
  codexStatusUnavailable: {
    en: "Codex status is unavailable.",
    ko: "Codex 상태를 사용할 수 없습니다.",
    ja: "Codexのステータスは利用できません。",
  },
  rateLimitsResetWithOneCredit: {
    en: "Rate limits reset with one credit.",
    ko: "크레딧 1개로 사용량 한도를 초기화했습니다.",
    ja: "レート制限は1つのクレジットでリセットされます。",
  },
  resetRequestWasAlreadyCompleted: {
    en: "This reset request was already completed.",
    ko: "이 초기화 요청은 이미 완료되었습니다.",
    ja: "このリセットリクエストはすでに完了しています。",
  },
  codexReportsNoEligibleRateLimitWindowReset: {
    en: "Codex reports no eligible rate-limit window to reset.",
    ko: "Codex에서 초기화할 수 있는 사용량 한도 구간이 없습니다.",
    ja: "Codexは、リセットする対象となるレート制限ウィンドウがないと報告しています。",
  },
  codexReportsNoResetCreditAvailable: {
    en: "Codex reports no reset credit available.",
    ko: "Codex에서 사용할 수 있는 초기화 크레딧이 없습니다.",
    ja: "Codexでは、リセットクレジットが利用可能であると報告されていません。",
  },
  codexAcceptedResetButStatusCouldNotBeRefreshed: {
    en: "Codex accepted the reset, but status could not be refreshed: {detail}. Retry uses the same request.",
    ko: "Codex가 초기화를 수락했으나 상태를 새로 고치지 못했습니다. {detail}. 재시도 시 같은 요청을 사용합니다.",
    ja: "Codexはリセットを受け入れましたが、ステータスを更新できませんでした：{detail}。再試行には同じリクエストを使用します。",
  },
  couldNotConfirmWhetherCodexUsedResetDetailRetry: {
    en: "Could not confirm whether Codex used the reset: {detail}. Retry uses the same request.",
    ko: "Codex가 초기화 크레딧을 사용했는지 확인하지 못했습니다. {detail}. 재시도 시 같은 요청을 사용합니다.",
    ja: "Codexがリセットを使用したかどうかを確認できませんでした：{detail}。再試行では同じリクエストを使用します。",
  },
} satisfies Messages;
