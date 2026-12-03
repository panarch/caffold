import type { Messages } from "#app/localization.js";

export const copy = {
  forkTask: { en: "Fork task", ko: "작업 복제" },
  forking: { en: "Forking…", ko: "복제 중…" },
  openForkedTask: { en: "Open forked task", ko: "복제한 작업 열기" },
  copiesTaskSConversationIntoNewTaskInFolder: {
    en: "Copies this Task's conversation into a new Task in the folder you choose.",
    ko: "선택한 폴더에 이 작업의 대화 기록을 이어받는 새 작업을 만듭니다.",
  },
  newTaskWonTHaveChangesInTaskS: {
    en: "The new Task won't have the changes in this Task's worktree.",
    ko: "새 작업에는 이 작업의 워크트리 변경 사항이 포함되지 않습니다.",
  },
  filesAreNotCopied: {
    en: "Files are not copied.",
    ko: "파일은 복사되지 않습니다.",
  },
  folder: { en: "Folder", ko: "폴더" },
  cancel: { en: "Cancel", ko: "취소" },
  agentDidNotReturnDistinctForkedTask: {
    en: "The agent did not return a distinct forked Task.",
    ko: "에이전트가 원본과 다른 새 작업을 반환하지 않았습니다.",
  },
  forkedTaskWasCreatedButCouldNotBeOpened: {
    en: "The forked Task was created but could not be opened. Retry to open the same Task.",
    ko: "작업을 복제했지만 열지 못했습니다. 다시 시도하면 같은 작업이 열립니다.",
  },
  forkResultUnknownCheckTaskListBeforeRetrying: {
    en: " The fork result is unknown. Check the Task list before retrying.",
    ko: " 복제 결과를 확인할 수 없습니다. 다시 시도하기 전에 작업 목록을 확인하세요.",
  },
} satisfies Messages;
