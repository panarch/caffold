import type { Messages } from "#app/localization.js";

export const copy = {
  outcomeReadinessCouldNotBeRefreshedDetail: {
    en: "{outcome} Readiness could not be refreshed: {detail}",
    ko: "{outcome} 준비 상태를 새로 고치지 못했습니다. {detail}",
  },
  appServerUpdated: {
    en: "App-server updated.",
    ko: "앱 서버를 업데이트했습니다.",
  },
  updatedVersion: {
    en: "App-server updated to {version}.",
    ko: "앱 서버를 {version} 버전으로 업데이트했습니다.",
  },
} satisfies Messages;
