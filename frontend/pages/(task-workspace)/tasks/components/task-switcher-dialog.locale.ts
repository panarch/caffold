import type { Messages } from "#app/localization.js";

export const copy = {
  closeTaskSwitcher: {
    en: "Close task switcher",
    ko: "작업 전환기 닫기",
    ja: "タスクスワイチャーを閉じる",
    es: "Cerrar el cambiador de tareas",
  },
  switchTask: {
    en: "Switch task",
    ko: "작업 전환",
    ja: "タスク切り替え",
    es: "Cambiar de tarea",
  },
  recentTasks: {
    en: "Recent tasks",
    ko: "최근 작업",
    ja: "最近のタスク",
    es: "Tareas recientes",
  },
  noActiveTasks: {
    en: "No active tasks.",
    ko: "활성 작업이 없습니다.",
    ja: "アクティブなタスクはありません。",
    es: "Sin tareas activas.",
  },
  activeTasksHaveNotLoaded: {
    en: "Active tasks have not loaded.",
    ko: "활성 작업을 불러오지 못했습니다.",
    ja: "アクティブなタスクが読み込まれていません。",
    es: "Las tareas activas no se han cargado.",
  },
  openTaskTitleInSectionName: {
    en: "Open task: {title} in {sectionName}",
    ko: "{sectionName}의 작업 열기: {title}",
    ja: "未完了タスク：{sectionName}内の{title}",
    es: "Tarea abierta: {title} en {sectionName}",
  },
  openTaskTitle: {
    en: "Open task: {title}",
    ko: "작업 열기: {title}",
    ja: "タスク「{title}」を開く",
    es: "Abrir tarea: {title}",
  },
  completedNotViewed: {
    en: "Completed - not viewed",
    ko: "완료 · 읽지 않음",
    ja: "完了 - 未視聴",
    es: "Completado - no visto",
  },
} satisfies Messages;
