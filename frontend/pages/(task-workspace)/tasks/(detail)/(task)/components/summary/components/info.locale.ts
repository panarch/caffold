import type { Messages } from "#app/localization.js";

export const copy = {
  taskID: { en: "Task ID", ko: "작업 ID", ja: "タスクID", es: "Tarea ID" },
  taskDetailsStatusLabel: {
    en: "Task details, {statusLabel}",
    ko: "작업 상세 정보, {statusLabel}",
    ja: "タスクの詳細、{statusLabel}",
    es: "Detalles de la tarea, {statusLabel}",
  },
  taskDetails: {
    en: "Task details",
    ko: "작업 상세 정보",
    ja: "タスクの詳細",
    es: "Detalles de la tarea",
  },
  hidePaths: {
    en: "Hide paths",
    ko: "경로 숨기기",
    ja: "パスを隠す",
    es: "Ocultar rutas",
  },
  showPaths: {
    en: "Show paths",
    ko: "경로 표시",
    ja: "パスを表示",
    es: "Mostrar rutas",
  },
  worktree: {
    en: "worktree",
    ko: "워크트리",
    ja: "ワークツリー",
    es: "Árbol de trabajo",
  },
  claudeConfig: {
    en: "Claude config",
    ko: "Claude 설정",
    ja: "Claude構成",
    es: "Configuración de Claude",
  },
  claudeConfigDirectory: {
    en: "Claude config directory",
    ko: "Claude 설정 디렉터리",
    ja: "Claude 構成ディレクトリ",
    es: "Directorio de configuración de Claude",
  },
  path: { en: "Path", ko: "경로", ja: "パス", es: "Ruta" },
  repository: {
    en: "Repository",
    ko: "저장소",
    ja: "リポジトリ",
    es: "Repositorio",
  },
  repositoryPath: {
    en: "repository path",
    ko: "저장소 경로",
    ja: "リポジトリのパス",
    es: "ruta del repositorio",
  },
  worktree2: {
    en: "Worktree",
    ko: "워크트리",
    ja: "ワークツリー",
    es: "Árbol de trabajo",
  },
  worktreePath: {
    en: "worktree path",
    ko: "워크트리 경로",
    ja: "ワークツリーパス",
    es: "Ruta del árbol de trabajo",
  },
  workingDirectory: {
    en: "Working directory",
    ko: "작업 디렉터리",
    ja: "作業ディレクトリ",
    es: "Directorio de trabajo",
  },
  workingDirectoryPath: {
    en: "working directory path",
    ko: "작업 디렉터리 경로",
    ja: "作業ディレクトリのパス",
    es: "Ruta del directorio de trabajo",
  },
  statusLabel: {
    en: "Status: {status}",
    ko: "상태: {status}",
    ja: "状態: {status}",
    es: "Estado: {status}",
  },
  unavailable: {
    en: "unavailable",
    ko: "사용 불가",
    ja: "利用できません",
    es: "no disponible",
  },
} satisfies Messages;
