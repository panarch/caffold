import type { Messages } from "#app/localization.js";

export const copy = {
  sendAnotherPromptTask: {
    en: "Send another prompt to this task",
    ko: "이 작업에 후속 프롬프트 보내기",
  },
  sendPrompt: { en: "Send prompt", ko: "프롬프트 보내기" },
  openCurrentWorkspaceOwner: {
    en: "Open the current workspace owner",
    ko: "현재 작업 공간의 소유 화면 열기",
  },
  openCurrentTask: { en: "Open the current Task", ko: "현재 작업 열기" },
  followUpPrompt: { en: "Follow-up prompt", ko: "후속 프롬프트" },
  readOnlyWorktree: {
    en: "This worktree belongs to another Task. You can read this conversation.",
    ko: "이 워크트리는 다른 작업에서 사용 중입니다. 이 대화는 읽을 수 있습니다.",
  },
} satisfies Messages;
