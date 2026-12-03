import type { Messages } from "#app/localization.js";

export const copy = {
  createsTaskAndPreparesCleanWorktreeWorkStopsWhen: {
    en: "Creates a Task and prepares a clean worktree. Work stops when ready.",
    ko: "새 작업을 만들고 깨끗한 워크트리를 준비한 뒤 멈춥니다.",
  },
  gitHubTaskSetup: { en: "GitHub Task setup", ko: "GitHub 작업 준비" },
  cancel: { en: "Cancel", ko: "취소" },
  starting: { en: "Starting...", ko: "시작 중…" },
  startTask: { en: "Start Task", ko: "작업 시작" },
  createdTaskCouldNotTakeOwnershipPrompt: {
    en: "The created Task could not take ownership of its prompt.",
    ko: "생성된 작업에 프롬프트를 연결하지 못했습니다.",
  },
  startTaskForPRNumber: {
    en: "Start Task for PR #{number}",
    ko: "PR #{number} 작업 시작",
  },
  startTaskForNumber: {
    en: "Start Task for #{number}",
    ko: "#{number} 작업 시작",
  },
} satisfies Messages;
