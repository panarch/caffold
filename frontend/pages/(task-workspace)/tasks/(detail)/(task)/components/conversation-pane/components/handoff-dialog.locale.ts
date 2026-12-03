import type { Messages } from "#app/localization.js";

export const copy = {
  continueWithAnotherAgent: {
    en: "Continue with another agent",
    ko: "다른 에이전트로 계속",
  },
  agentHandoffSetup: { en: "Agent handoff setup", ko: "에이전트 인계 준비" },
  selectedModelReadsPreviousTaskSHistoryAndCurrent: {
    en: "The selected model reads the previous Task's history and current files, summarizes the situation, and waits for your next request. Only the selected model runs the preparation turn.",
    ko: "선택한 모델이 이전 작업의 기록과 현재 파일을 읽고 상황을 요약한 뒤 다음 요청을 기다립니다. 준비 턴은 선택한 모델만 실행합니다.",
  },
  workingDirectoryCwd: {
    en: "Working directory: {cwd}",
    ko: "작업 디렉터리: {cwd}",
  },
  worktreeMovesNewTaskPreviousTaskRemainsAvailableFor: {
    en: "This worktree moves to the new Task. The previous Task remains available for reading its history.",
    ko: "이 워크트리는 새 작업으로 이동합니다. 기존 작업은 대화 기록을 읽을 수 있도록 유지됩니다.",
  },
  newTaskUsesDirectoryPreviousTaskRemainsUsable: {
    en: "The new Task uses this directory. The previous Task remains usable.",
    ko: "새 작업은 이 디렉터리를 사용합니다. 기존 작업도 계속 사용할 수 있습니다.",
  },
  openCreatedTask: { en: "Open created Task", ko: "생성한 작업 열기" },
  cancel: { en: "Cancel", ko: "취소" },
  continueWithSelectedAgent: {
    en: "Continue with selected agent",
    ko: "선택한 에이전트로 계속",
  },
  preparing: { en: "Preparing...", ko: "준비 중…" },
  openContinuedTask: {
    en: "Open continued Task",
    ko: "이어서 진행할 작업 열기",
  },
  taskWasCreatedButCouldNotBeOpenedRetry: {
    en: "The Task was created but could not be opened. Retry to open the same Task.",
    ko: "작업을 만들었으나 열지 못했습니다. 다시 시도하면 같은 작업을 엽니다.",
  },
  creationResultUnknownCheckTaskListBeforeRetrying: {
    en: " The creation result is unknown. Check the Task list before retrying.",
    ko: " 생성 결과를 확인하지 못했습니다. 다시 시도하기 전에 작업 목록을 확인하세요.",
  },
} satisfies Messages;
