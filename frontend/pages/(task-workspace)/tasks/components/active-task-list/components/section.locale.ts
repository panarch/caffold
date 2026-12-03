import type { Messages } from "#app/localization.js";

export const copy = {
  sectionRecovery: {
    en: "Section recovery",
    ko: "섹션 복구",
    ja: "セクションの復元",
  },
  pinnedTasks: { en: "Pinned Tasks", ko: "고정된 작업", ja: "ピン留めタスク" },
  pinned: { en: "Pinned", ko: "고정됨", ja: "ピン留め" },
  tasksAwaitingSectionRecovery: {
    en: "Tasks awaiting Section recovery",
    ko: "섹션 복구 대기 중인 작업",
    ja: "セクション復旧を待っているタスク",
  },
  recovery: { en: "Recovery", ko: "복구", ja: "回復" },
  gitRepository: {
    en: "Git repository",
    ko: "Git 저장소",
    ja: "Git リポジトリ",
  },
  directory: { en: "Directory", ko: "디렉터리", ja: "ディレクトリ" },
  folderNotFound: {
    en: "Folder not found",
    ko: "폴더를 찾을 수 없음",
    ja: "フォルダが見つかりません",
  },
  expand: { en: "Expand", ko: "펼치기", ja: "展開" },
  collapse: { en: "Collapse", ko: "접기", ja: "折りたたむ" },
  newTaskInLabel: {
    en: "New Task in {label}",
    ko: "{label}에 새 작업",
    ja: "{label}で新規タスクを作成",
  },
  reorderLabel: {
    en: "Reorder {label}",
    ko: "{label} 순서 변경",
    ja: "{label}を並べ替え",
  },
  reorderSection: {
    en: "Reorder Section",
    ko: "섹션 순서 변경",
    ja: "セクションを並べ替え",
  },
} satisfies Messages;
