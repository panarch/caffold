import type { Messages } from "#app/localization.js";

export const copy = {
  remoteAccessStatusCouldNotBeLoaded: {
    en: "Remote access status could not be loaded.",
    ko: "원격 접속 상태를 불러오지 못했습니다.",
    ja: "リモートアクセスステータスを読み込めませんでした。",
  },
  tailscaleServeCouldNotBeUpdated: {
    en: "Tailscale Serve could not be updated.",
    ko: "Tailscale Serve를 변경하지 못했습니다.",
    ja: "Tailscale サーブを更新できませんでした。",
  },
  caffoldReturnedInvalidTailscaleStatus: {
    en: "Caffold returned an invalid Tailscale status.",
    ko: "Caffold가 잘못된 Tailscale 상태를 반환했습니다.",
    ja: "Caffoldは無効なTailscaleステータスを返しました。",
  },
  caffoldReturnedReadyStatusWithoutTailnetURL: {
    en: "Caffold returned a ready status without a Tailnet URL.",
    ko: "Caffold에서 준비 완료로 응답했으나 테일넷 URL이 없습니다.",
    ja: "Caffoldは、Tailnet URLなしで準備完了ステータスを返しました。",
  },
  tailscaleStatusUnavailable: {
    en: "Tailscale status is unavailable.",
    ko: "Tailscale 상태를 확인할 수 없습니다.",
    ja: "Tailscaleのステータスは利用できません。",
  },
  caffoldReturnedInvalidTailnetURL: {
    en: "Caffold returned an invalid Tailnet URL.",
    ko: "Caffold가 잘못된 테일넷 URL을 반환했습니다.",
    ja: "Caffoldは無効なTailnet URLを返しました。",
  },
} satisfies Messages;
