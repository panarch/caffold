import type { Messages } from "#app/localization.js";

export const copy = {
  taskDetailLiveUpdatesRequireThreadID: {
    en: "Task Detail live updates require a thread ID.",
    ko: "작업 상세 정보 실시간 업데이트에는 스레드 ID가 필요합니다.",
  },
  liveUpdatesAreUnavailable: {
    en: "Live updates are unavailable.",
    ko: "실시간 업데이트를 사용할 수 없습니다.",
  },
  liveGatewayDidNotIdentifyItsConnection: {
    en: "Live gateway did not identify its connection.",
    ko: "실시간 게이트웨이에서 연결 ID를 받지 못했습니다.",
  },
  channelUnavailable: {
    en: "{channel} live updates are unavailable.",
    ko: "{channel} 실시간 업데이트를 사용할 수 없습니다.",
  },
} satisfies Messages;
