import type { Messages } from "#app/localization.js";

export const copy = {
  outcomeReadinessCouldNotBeRefreshedDetail: {
    en: "{outcome} Readiness could not be refreshed: {detail}",
    ko: "{outcome} 준비 상태를 새로 고치지 못했습니다. {detail}",
    ja: "{outcome} 準備状態を更新できませんでした：{detail}",
    es: "La preparación de {outcome} no pudo actualizarse: {detail}",
    "zh-Hans": "{outcome} 准备状态无法刷新：{detail}",
    "zh-Hant": "{outcome} 準備狀態無法重新整理：{detail}",
  },
  appServerUpdated: {
    en: "App-server updated.",
    ko: "앱 서버를 업데이트했습니다.",
    ja: "app-server を更新しました。",
    es: "Se actualizó app-server.",
    "zh-Hans": "应用程序服务器已更新。",
    "zh-Hant": "應用程式伺服器已更新。",
  },
  updatedVersion: {
    en: "App-server updated to {version}.",
    ko: "앱 서버를 {version} 버전으로 업데이트했습니다.",
    ja: "app-server を {version} に更新しました。",
    es: "Se actualizó app-server a {version}.",
    "zh-Hans": "应用程序服务器已更新为{version}。",
    "zh-Hant": "應用程式伺服器已更新為{version}。",
  },
} satisfies Messages;
