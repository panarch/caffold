import type { Messages } from "#app/localization.js";

export const copy = {
  oK: {
    en: "OK",
    ko: "확인",
    ja: "OKです",
    es: "Vale",
    "zh-Hans": "好的",
    "zh-Hant": "好",
  },
  seeSettingsAboutCaffoldForDetails: {
    en: "See Settings → About Caffold for details.",
    ko: "자세한 내용은 설정 → Caffold 정보에서 확인하세요.",
    ja: "詳細は設定→Caffoldについてを参照してください。",
    es: "Consulte Ajustes → Acerca de Caffold para obtener más detalles.",
    "zh-Hans": "有关详细信息，请参阅设置→关于Caffold。",
    "zh-Hant": "詳情請參閱「設定」→「關於Caffold」。",
  },
  caffoldUpdateWasRolledBack: {
    en: "Caffold update was rolled back",
    ko: "Caffold 업데이트를 롤백했습니다",
    ja: "Caffoldのアップデートがロールバックされました。",
    es: "La actualización de Caffold se ha desactivado.",
    "zh-Hans": "Caffold更新被撤销了",
    "zh-Hant": "Caffold更新已被復原",
  },
  reasonSoCaffoldFromWasRestoredDetails: {
    en: "{reason}, so Caffold {from} was restored. {details}",
    ko: "{reason}. Caffold {from} 버전으로 복구했습니다. {details}",
    ja: "{reason}、したがってCaffold {from}が復元されました。{details}",
    es: "{reason}, así que Caffold {from} se restauró. {details}",
    "zh-Hans": "{reason}，所以Caffold {from}被恢复了。{details}",
    "zh-Hant": "{reason}，所以Caffold {from}已經恢復了。{details}",
  },
  caffoldUpdateFailed: {
    en: "Caffold update failed",
    ko: "Caffold 업데이트 실패",
    ja: "Caffoldの更新に失敗しました",
    es: "Actualización de Caffold fallida",
    "zh-Hans": "Caffold更新失败",
    "zh-Hant": "Caffold更新失敗",
  },
} satisfies Messages;
