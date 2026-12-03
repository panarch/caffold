import type { Messages } from "#app/localization.js";

export const copy = {
  restartAgentNameRuntime: {
    en: "Restart {agentName} runtime?",
    ko: "{agentName} 런타임을 재시작할까요?",
  },
  stopsAgentNameRunnerAndEndsEveryRunningAgentName2Turn: {
    en: "This stops the {agentName} runner and ends every running {agentName2} turn. Conversations resume from their files as their Tasks are opened.",
    ko: "{agentName} 실행기와 진행 중인 모든 {agentName2} 턴이 중지됩니다. 각 작업을 열면 저장된 파일에서 대화를 재개합니다.",
  },
  cancel: { en: "Cancel", ko: "취소" },
  restartAgentName: { en: "Restart {agentName}", ko: "{agentName} 재시작" },
} satisfies Messages;
