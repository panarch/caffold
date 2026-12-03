import type { Messages } from "#app/localization.js";

export const copy = {
  backLog: { en: "Back to log", ko: "로그로 돌아가기", ja: "ログに戻る" },
  backTasks: {
    en: "Back to tasks",
    ko: "작업으로 돌아가기",
    ja: "タスク一覧に戻る",
  },
  toggleSidePane: {
    en: "Toggle side pane",
    ko: "사이드 패널 전환",
    ja: "サイドパネルを切り替え",
  },
  switchTask: { en: "Switch task", ko: "작업 전환", ja: "タスク切り替え" },
  taskWorkspace: {
    en: "Task workspace",
    ko: "작업 공간",
    ja: "タスクのワークスペース",
  },
  workspaceNavigation: {
    en: "Workspace navigation",
    ko: "작업 공간 탐색",
    ja: "ワークスペースのナビゲーション",
  },
  resizeNavigationPane: {
    en: "Resize navigation pane",
    ko: "탐색 창 크기 조절",
    ja: "ナビゲーションパネルのサイズを変更する",
  },
  restartingClaudeRunner: {
    en: "Restarting the Claude runner…",
    ko: "Claude 실행기 재시작 중…",
    ja: "Claudeランナーを再起動中…",
  },
  claudeRunnerRestartedConversationsResumeAsTheirTasksAre: {
    en: "Claude runner restarted. Conversations resume as their Tasks are opened.",
    ko: "Claude 실행기를 재시작했습니다. 각 작업을 열면 대화를 재개합니다.",
    ja: "Claude ランナーを再起動しました。タスクを開くと会話が再開します。",
  },
  restartFailed: {
    en: "The restart failed.",
    ko: "재시작하지 못했습니다.",
    ja: "再起動に失敗しました。",
  },
  navigationPane: {
    en: "navigation pane",
    ko: "탐색 창",
    ja: "ナビゲーションパネル",
  },
  showPane: { en: "Show {pane}", ko: "{pane} 표시", ja: "{pane}を表示" },
  hidePane: { en: "Hide {pane}", ko: "{pane} 숨기기", ja: "{pane}を隠す" },
} satisfies Messages;
