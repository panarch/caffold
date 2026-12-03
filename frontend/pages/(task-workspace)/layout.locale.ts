import type { Messages } from "#app/localization.js";

export const copy = {
  backLog: {
    en: "Back to log",
    ko: "로그로 돌아가기",
    ja: "ログに戻る",
    es: "Volver al registro",
  },
  backTasks: {
    en: "Back to tasks",
    ko: "작업으로 돌아가기",
    ja: "タスク一覧に戻る",
    es: "Volver a las tareas",
  },
  toggleSidePane: {
    en: "Toggle side pane",
    ko: "사이드 패널 전환",
    ja: "サイドパネルを切り替え",
    es: "Mostrar u ocultar el panel lateral",
  },
  switchTask: {
    en: "Switch task",
    ko: "작업 전환",
    ja: "タスク切り替え",
    es: "Cambiar de tarea",
  },
  taskWorkspace: {
    en: "Task workspace",
    ko: "작업 공간",
    ja: "タスクのワークスペース",
    es: "Espacio de trabajo de la tarea",
  },
  workspaceNavigation: {
    en: "Workspace navigation",
    ko: "작업 공간 탐색",
    ja: "ワークスペースのナビゲーション",
    es: "Navegación del espacio de trabajo",
  },
  resizeNavigationPane: {
    en: "Resize navigation pane",
    ko: "탐색 창 크기 조절",
    ja: "ナビゲーションパネルのサイズを変更する",
    es: "Redimensionar el panel de navegación",
  },
  restartingClaudeRunner: {
    en: "Restarting the Claude runner…",
    ko: "Claude 실행기 재시작 중…",
    ja: "Claudeランナーを再起動中…",
    es: "Reiniciando el ejecutor Claude…",
  },
  claudeRunnerRestartedConversationsResumeAsTheirTasksAre: {
    en: "Claude runner restarted. Conversations resume as their Tasks are opened.",
    ko: "Claude 실행기를 재시작했습니다. 각 작업을 열면 대화를 재개합니다.",
    ja: "Claude ランナーを再起動しました。タスクを開くと会話が再開します。",
    es: "Se reinició el ejecutor de Claude. Las conversaciones se reanudan al abrir sus tareas.",
  },
  restartFailed: {
    en: "The restart failed.",
    ko: "재시작하지 못했습니다.",
    ja: "再起動に失敗しました。",
    es: "El reinicio falló.",
  },
  navigationPane: {
    en: "navigation pane",
    ko: "탐색 창",
    ja: "ナビゲーションパネル",
    es: "panel de navegación",
  },
  showPane: {
    en: "Show {pane}",
    ko: "{pane} 표시",
    ja: "{pane}を表示",
    es: "Mostrar {pane}",
  },
  hidePane: {
    en: "Hide {pane}",
    ko: "{pane} 숨기기",
    ja: "{pane}を隠す",
    es: "Ocultar {pane}",
  },
} satisfies Messages;
