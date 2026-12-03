import type { Messages } from "#app/localization.js";

export const copy = {
  runningTasksKeepGoingWhileCaffoldRestartsClaudeSessions: {
    en: "Running Tasks keep going while Caffold restarts. Claude sessions stop if it takes more than 10 minutes. Open terminals close.",
    ko: "Caffold를 재시작해도 실행 중인 작업은 계속됩니다. 10분이 넘으면 Claude 세션은 중지되며 열려 있는 터미널은 닫힙니다.",
  },
  letAgentRecoverCaffoldEvenIfRestoreFailsChoose: {
    en: "To let the agent recover Caffold even if the restore fails, choose the mode that allows everything (Full access or Allow all). Other modes can stop at the update command, and no one can answer approvals while Caffold restarts, including Caffold decides.",
    ko: "복구가 실패해도 에이전트가 Caffold를 복구할 수 있도록 모든 작업을 허용하는 모드(전체 접근 또는 모두 허용)를 선택하세요. 다른 모드에서는 업데이트 명령에서 작업이 멈출 수 있습니다. Caffold를 재시작하는 동안에는 ‘Caffold가 결정’을 포함해 누구도 승인에 응답할 수 없습니다.",
  },
  agentRunsUpdateInNewTaskIfDoesNot: {
    en: "An agent runs the update in a new Task. If {to} does not start, the previous version is restored.",
    ko: "에이전트가 새 작업에서 업데이트합니다. {to} 버전이 시작되지 않으면 이전 버전으로 복구합니다.",
  },
  updateCaffold: {
    en: "Update Caffold to {to}",
    ko: "Caffold를 {to} 버전으로 업데이트",
  },
  caffoldUpdate: { en: "Caffold update", ko: "Caffold 업데이트" },
  cancel: { en: "Cancel", ko: "취소" },
  startUpdate: { en: "Start Update", ko: "업데이트 시작" },
  starting: { en: "Starting...", ko: "시작 중…" },
  anotherTaskStillBeingCreated: {
    en: "Another Task is still being created.",
    ko: "다른 작업을 만드는 중입니다.",
  },
} satisfies Messages;
