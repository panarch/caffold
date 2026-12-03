import type { Messages } from "#app/localization.js";

export const copy = {
  oK: { en: "OK", ko: "확인", ja: "OKです", es: "Vale" },
  seeSettingsAboutCaffoldForDetails: {
    en: "See Settings → About Caffold for details.",
    ko: "자세한 내용은 설정 → Caffold 정보에서 확인하세요.",
    ja: "詳細は設定→Caffoldについてを参照してください。",
    es: "Consulte Configuración → Acerca de Caffold para obtener más detalles.",
  },
  caffoldUpdateWasRolledBack: {
    en: "Caffold update was rolled back",
    ko: "Caffold 업데이트를 롤백했습니다",
    ja: "Caffoldのアップデートがロールバックされました。",
    es: "La actualización de Caffold se ha desactivado.",
  },
  reasonSoCaffoldFromWasRestoredDetails: {
    en: "{reason}, so Caffold {from} was restored. {details}",
    ko: "{reason}. Caffold {from} 버전으로 복구했습니다. {details}",
    ja: "{reason}、したがってCaffold {from}が復元されました。{details}",
    es: "{reason}, así que Caffold {from} se restauró. {details}",
  },
  caffoldUpdateFailed: {
    en: "Caffold update failed",
    ko: "Caffold 업데이트 실패",
    ja: "Caffoldの更新に失敗しました",
    es: "Actualización de Caffold fallida",
  },
} satisfies Messages;
