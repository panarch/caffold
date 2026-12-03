import type { Messages } from "#app/localization.js";

export const copy = {
  sectionRecovery: {
    en: "Section recovery",
    ko: "섹션 복구",
    ja: "セクションの復元",
    es: "Recuperación de sección",
  },
  pinnedTasks: {
    en: "Pinned Tasks",
    ko: "고정된 작업",
    ja: "ピン留めタスク",
    es: "Tareas fijadas",
  },
  pinned: { en: "Pinned", ko: "고정됨", ja: "ピン留め", es: "Fijadas" },
  tasksAwaitingSectionRecovery: {
    en: "Tasks awaiting Section recovery",
    ko: "섹션 복구 대기 중인 작업",
    ja: "セクション復旧を待っているタスク",
    es: "Tareas pendientes de recuperación de la sección",
  },
  recovery: { en: "Recovery", ko: "복구", ja: "回復", es: "Recuperación" },
  gitRepository: {
    en: "Git repository",
    ko: "Git 저장소",
    ja: "Git リポジトリ",
    es: "Repositorio Git",
  },
  directory: {
    en: "Directory",
    ko: "디렉터리",
    ja: "ディレクトリ",
    es: "Directorio",
  },
  folderNotFound: {
    en: "Folder not found",
    ko: "폴더를 찾을 수 없음",
    ja: "フォルダが見つかりません",
    es: "Carpeta no encontrada",
  },
  expand: { en: "Expand", ko: "펼치기", ja: "展開", es: "Expandir" },
  collapse: { en: "Collapse", ko: "접기", ja: "折りたたむ", es: "Contraer" },
  newTaskInLabel: {
    en: "New Task in {label}",
    ko: "{label}에 새 작업",
    ja: "{label}で新規タスクを作成",
    es: "Nueva tarea en {label}",
  },
  reorderLabel: {
    en: "Reorder {label}",
    ko: "{label} 순서 변경",
    ja: "{label}を並べ替え",
    es: "Reordenar {label}",
  },
  reorderSection: {
    en: "Reorder Section",
    ko: "섹션 순서 변경",
    ja: "セクションを並べ替え",
    es: "Reordenar sección",
  },
} satisfies Messages;
