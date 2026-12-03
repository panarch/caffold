import type { Messages } from "#app/localization.js";

export const copy = {
  caffoldUpdateReady: {
    en: "Caffold update ready",
    ko: "Caffold 업데이트 준비됨",
    ja: "Caffoldアップデートが準備完了です",
    es: "Actualización de Caffold lista",
  },
  newBuildReady: {
    en: "The new build is ready.",
    ko: "새 빌드가 준비되었습니다.",
    ja: "新しいビルドは準備ができました。",
    es: "La nueva construcción está lista.",
  },
  reloadNowUseItOrKeepUsingCurrentBuild: {
    en: "Reload now to use it, or keep using the current build.",
    ko: "새 빌드를 사용하려면 새로고침하세요. 현재 빌드를 계속 사용할 수도 있습니다.",
    ja: "今すぐ再読み込みして使用するか、現在のビルドを使い続けるか。",
    es: "Recarga ahora para usarlo, o sigue usando la versión actual.",
  },
  later: { en: "Later", ko: "나중에", ja: "後で", es: "Más tarde" },
  reload: {
    en: "Reload",
    ko: "새로고침",
    ja: "再読み込みする",
    es: "Recargar",
  },
} satisfies Messages;
