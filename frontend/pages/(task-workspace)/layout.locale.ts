import type { Messages } from "#app/localization.js";

export const copy = {
  backLog: { en: "Back to log", ko: "로그로 돌아가기" },
  backTasks: { en: "Back to tasks", ko: "작업으로 돌아가기" },
  toggleSidePane: { en: "Toggle side pane", ko: "사이드 패널 전환" },
  switchTask: { en: "Switch task", ko: "작업 전환" },
  taskWorkspace: { en: "Task workspace", ko: "작업 공간" },
  workspaceNavigation: { en: "Workspace navigation", ko: "작업 공간 탐색" },
  resizeNavigationPane: {
    en: "Resize navigation pane",
    ko: "탐색 창 크기 조절",
  },
  restartingClaudeRunner: {
    en: "Restarting the Claude runner…",
    ko: "Claude 실행기 재시작 중…",
  },
  claudeRunnerRestartedConversationsResumeAsTheirTasksAre: {
    en: "Claude runner restarted. Conversations resume as their Tasks are opened.",
    ko: "Claude 실행기를 재시작했습니다. 각 작업을 열면 대화를 재개합니다.",
  },
  restartFailed: { en: "The restart failed.", ko: "재시작하지 못했습니다." },
  navigationPane: { en: "navigation pane", ko: "탐색 창" },
  showPane: { en: "Show {pane}", ko: "{pane} 표시" },
  hidePane: { en: "Hide {pane}", ko: "{pane} 숨기기" },
} satisfies Messages;
