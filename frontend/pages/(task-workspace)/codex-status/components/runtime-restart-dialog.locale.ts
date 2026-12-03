import type { Messages } from "#app/localization.js";

export const copy = {
  restartCodexRuntime: {
    en: "Restart Codex runtime?",
    ko: "Codex 런타임을 재시작할까요?",
  },
  waitForRunningTasksAndTestsFinishRestartsShared: {
    en: "Wait for running Tasks and tests to finish. This restarts the shared Codex runtime Caffold is connected to and may interrupt active work here or in other connected Codex clients.",
    ko: "실행 중인 작업과 테스트가 끝날 때까지 기다리세요. Caffold에 연결된 공유 Codex 런타임을 재시작하면 이곳이나 다른 Codex 클라이언트의 작업이 중단될 수 있습니다.",
  },
  cancel: { en: "Cancel", ko: "취소" },
  restartCodex: { en: "Restart Codex", ko: "Codex 재시작" },
} satisfies Messages;
