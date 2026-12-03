import type { Messages } from "#app/localization.js";

export const copy = {
  sectionRecovery: { en: "Section recovery", ko: "섹션 복구" },
  pinnedTasks: { en: "Pinned Tasks", ko: "고정된 작업" },
  pinned: { en: "Pinned", ko: "고정됨" },
  tasksAwaitingSectionRecovery: {
    en: "Tasks awaiting Section recovery",
    ko: "섹션 복구 대기 중인 작업",
  },
  recovery: { en: "Recovery", ko: "복구" },
  gitRepository: { en: "Git repository", ko: "Git 저장소" },
  directory: { en: "Directory", ko: "디렉터리" },
  folderNotFound: { en: "Folder not found", ko: "폴더를 찾을 수 없음" },
  expand: { en: "Expand", ko: "펼치기" },
  collapse: { en: "Collapse", ko: "접기" },
  newTaskInLabel: { en: "New Task in {label}", ko: "{label}에 새 작업" },
  reorderLabel: { en: "Reorder {label}", ko: "{label} 순서 변경" },
  reorderSection: { en: "Reorder Section", ko: "섹션 순서 변경" },
} satisfies Messages;
