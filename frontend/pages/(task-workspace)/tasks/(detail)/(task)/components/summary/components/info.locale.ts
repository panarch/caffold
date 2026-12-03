import type { Messages } from "#app/localization.js";

export const copy = {
  taskID: { en: "Task ID", ko: "작업 ID", ja: "タスクID" },
  taskDetailsStatusLabel: {
    en: "Task details, {statusLabel}",
    ko: "작업 상세 정보, {statusLabel}",
    ja: "タスクの詳細、{statusLabel}",
  },
  taskDetails: { en: "Task details", ko: "작업 상세 정보", ja: "タスクの詳細" },
  hidePaths: { en: "Hide paths", ko: "경로 숨기기", ja: "パスを隠す" },
  showPaths: { en: "Show paths", ko: "경로 표시", ja: "パスを表示" },
  worktree: { en: "worktree", ko: "워크트리", ja: "ワークツリー" },
  claudeConfig: { en: "Claude config", ko: "Claude 설정", ja: "Claude構成" },
  claudeConfigDirectory: {
    en: "Claude config directory",
    ko: "Claude 설정 디렉터리",
    ja: "Claude 構成ディレクトリ",
  },
  path: { en: "Path", ko: "경로", ja: "パス" },
  repository: { en: "Repository", ko: "저장소", ja: "リポジトリ" },
  repositoryPath: {
    en: "repository path",
    ko: "저장소 경로",
    ja: "リポジトリのパス",
  },
  worktree2: { en: "Worktree", ko: "워크트리", ja: "ワークツリー" },
  worktreePath: {
    en: "worktree path",
    ko: "워크트리 경로",
    ja: "ワークツリーパス",
  },
  workingDirectory: {
    en: "Working directory",
    ko: "작업 디렉터리",
    ja: "作業ディレクトリ",
  },
  workingDirectoryPath: {
    en: "working directory path",
    ko: "작업 디렉터리 경로",
    ja: "作業ディレクトリのパス",
  },
  statusLabel: {
    en: "Status: {status}",
    ko: "상태: {status}",
    ja: "状態: {status}",
  },
  unavailable: { en: "unavailable", ko: "사용 불가", ja: "利用できません" },
} satisfies Messages;
