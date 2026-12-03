import type { Messages } from "#app/localization.js";

export const copy = {
  archiveTask: {
    en: "Archive task",
    ko: "작업 보관",
    ja: "タスクをアーカイブ",
  },
  reconnectSectionFolder: {
    en: "Reconnect Section folder",
    ko: "섹션 폴더 다시 연결",
    ja: "再接続セクションフォルダ",
  },
  deleteTask: { en: "Delete task", ko: "작업 삭제", ja: "タスクを削除" },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行" },
  selectTask: {
    en: "Select a task.",
    ko: "작업을 선택하세요.",
    ja: "タスクを選択します。",
  },
  taskDetailsAreTemporarilyUnavailable: {
    en: "Task details are temporarily unavailable.",
    ko: "일시적으로 작업 상세 정보를 사용할 수 없습니다.",
    ja: "タスクの詳細情報は一時的に利用できません。",
  },
  loadingTaskContext: {
    en: "Loading Task context...",
    ko: "작업 컨텍스트 불러오는 중…",
    ja: "タスクコンテキストを読み込んでいます…",
  },
  taskArchiveIncomplete: {
    en: "Task archive is incomplete.",
    ko: "작업 보관이 완료되지 않았습니다.",
    ja: "タスクのアーカイブが完了していません。",
  },
  taskWorktreeUnavailable: {
    en: "The task worktree is unavailable.",
    ko: "작업 워크트리를 사용할 수 없습니다.",
    ja: "タスクワークツリーが使用できません。",
  },
  archiving: { en: "Archiving...", ko: "보관 중…", ja: "アーカイブ中…" },
} satisfies Messages;
