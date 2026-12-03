import type { Messages } from "#app/localization.js";

export const copy = {
  taskID: { en: "Task ID", ko: "작업 ID" },
  taskDetailsStatusLabel: {
    en: "Task details, {statusLabel}",
    ko: "작업 상세 정보, {statusLabel}",
  },
  taskDetails: { en: "Task details", ko: "작업 상세 정보" },
  hidePaths: { en: "Hide paths", ko: "경로 숨기기" },
  showPaths: { en: "Show paths", ko: "경로 표시" },
  worktree: { en: "worktree", ko: "워크트리" },
  claudeConfig: { en: "Claude config", ko: "Claude 설정" },
  claudeConfigDirectory: {
    en: "Claude config directory",
    ko: "Claude 설정 디렉터리",
  },
  path: { en: "Path", ko: "경로" },
  repository: { en: "Repository", ko: "저장소" },
  repositoryPath: { en: "repository path", ko: "저장소 경로" },
  worktree2: { en: "Worktree", ko: "워크트리" },
  worktreePath: { en: "worktree path", ko: "워크트리 경로" },
  workingDirectory: { en: "Working directory", ko: "작업 디렉터리" },
  workingDirectoryPath: {
    en: "working directory path",
    ko: "작업 디렉터리 경로",
  },
  statusLabel: { en: "Status: {status}", ko: "상태: {status}" },
  unavailable: { en: "unavailable", ko: "사용 불가" },
} satisfies Messages;
