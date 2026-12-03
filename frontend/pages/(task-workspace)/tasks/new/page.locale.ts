import type { Messages } from "#app/localization.js";

export const copy = {
  startWithSetupOnlyRequestWhenYouWantTask: {
    en: "Start with a setup-only request when you want this task separated from your main checkout. By default, Caffold prepares a clean worktree and leaves staged, unstaged, and untracked changes in your current checkout. The same setup request also works in an existing task.",
    ko: "현재 체크아웃에서 작업을 분리하려면 먼저 작업 공간 준비를 요청하세요. 기본적으로 Caffold는 깨끗한 워크트리를 만들고 스테이징된 변경, 스테이징되지 않은 변경, 추적되지 않은 파일은 현재 체크아웃에 둡니다. 기존 작업에서도 같은 방식으로 요청할 수 있습니다.",
  },
  moveTaskIntoOwnWorktree: {
    en: "Move this task into its own worktree.",
    ko: "이 작업을 별도 워크트리로 옮겨 줘.",
  },
  needCurrentChangesTooSayMoveTaskAndMy: {
    en: "Need the current changes too? Say “Move this task and my current changes into an isolated worktree.”",
    ko: "현재 변경 사항도 필요하다면 “이 작업과 현재 변경 사항을 격리된 워크트리로 옮겨 줘”라고 요청하세요.",
  },
  newTask: { en: "New Task", ko: "새 작업" },
  workInIsolatedWorktree: {
    en: "Work in an isolated worktree",
    ko: "격리된 워크트리에서 작업",
  },
  prepareWorkspace: { en: "Prepare the workspace", ko: "작업 공간 준비" },
  exampleReviewRequest: {
    en: "Now review PR #123.",
    ko: "이제 PR #123을 리뷰해 줘.",
  },
  continueInWorktree: {
    en: "Continue in the worktree",
    ko: "워크트리에서 계속",
  },
} satisfies Messages;
