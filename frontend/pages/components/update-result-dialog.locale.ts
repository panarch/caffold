import type { Messages } from "#app/localization.js";

export const copy = {
  oK: { en: "OK", ko: "확인" },
  seeSettingsAboutCaffoldForDetails: {
    en: "See Settings → About Caffold for details.",
    ko: "자세한 내용은 설정 → Caffold 정보에서 확인하세요.",
  },
  caffoldUpdateWasRolledBack: {
    en: "Caffold update was rolled back",
    ko: "Caffold 업데이트를 롤백했습니다",
  },
  reasonSoCaffoldFromWasRestoredDetails: {
    en: "{reason}, so Caffold {from} was restored. {details}",
    ko: "{reason}. Caffold {from} 버전으로 복구했습니다. {details}",
  },
  caffoldUpdateFailed: {
    en: "Caffold update failed",
    ko: "Caffold 업데이트 실패",
  },
} satisfies Messages;
