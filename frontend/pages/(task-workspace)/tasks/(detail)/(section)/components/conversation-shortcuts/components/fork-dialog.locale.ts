import type { Messages } from "#app/localization.js";

export const copy = {
  previewSourceThenCreateTaskWithConversationHistory: {
    en: "Preview the source, then create a Task with its conversation history.",
    ko: "원본 대화를 미리 보고 그 기록을 이어받는 새 작업을 만듭니다.",
  },
  noRecentConversationMessagesWereAvailable: {
    en: "No recent conversation messages were available.",
    ko: "최근 대화 메시지를 찾지 못했습니다.",
  },
  you: { en: "You", ko: "나" },
  agent: { en: "Agent", ko: "에이전트" },
  failed: { en: "Failed", ko: "실패" },
  threadID: { en: "Thread ID", ko: "스레드 ID" },
  sessionID: { en: "Session ID", ko: "세션 ID" },
  forking: { en: "Forking…", ko: "복제 중…" },
  openForkedTask: { en: "Open forked task", ko: "복제한 작업 열기" },
  forkTask: { en: "Fork task", ko: "새 작업 만들기" },
  unknown: { en: "Unknown", ko: "알 수 없음" },
  forkConversation: { en: "Fork a conversation", ko: "대화 복제" },
  forkPreview: { en: "Fork preview", ko: "복제할 대화 미리보기" },
  targetSection: { en: "Target Section", ko: "대상 섹션" },
  projectRoot: { en: "Project root", ko: "프로젝트 루트" },
  chooseSourceAgent: { en: "Choose source agent", ko: "원본 에이전트 선택" },
  focusIdLabel: { en: "Focus {idLabel}", ko: "{idLabel} 입력란으로 이동" },
  threadIDOrCodexThreads: {
    en: "Thread ID or codex://threads/…",
    ko: "스레드 ID 또는 codex://threads/…",
  },
  sessionUUID: { en: "Session UUID", ko: "세션 UUID" },
  loading: { en: "Loading…", ko: "불러오는 중…" },
  previewConversation: { en: "Preview conversation", ko: "대화 미리보기" },
  loadingConversation: {
    en: "Loading the conversation…",
    ko: "대화 불러오는 중…",
  },
  conversationPreview: { en: "Conversation preview", ko: "대화 미리보기" },
  provider: { en: "Provider", ko: "제공자" },
  name: { en: "Name", ko: "이름" },
  status: { en: "Status", ko: "상태" },
  lastActivity: { en: "Last activity", ko: "마지막 활동" },
  sourceProject: { en: "Source project", ko: "원본 프로젝트" },
  summary: { en: "Summary", ko: "요약" },
  recentHistory: { en: "Recent history", ko: "최근 기록" },
  conversation: { en: "Conversation", ko: "대화" },
  cancel: { en: "Cancel", ko: "취소" },
  enterProviderIdLabel: {
    en: "Enter a {provider} {idLabel}.",
    ko: "{provider} {idLabel}을 입력하세요.",
  },
  forkedTaskDidNotMatchRequestedConversationAndSection: {
    en: "The forked Task did not match the requested conversation and Section.",
    ko: "복제한 작업이 요청한 대화 또는 섹션과 일치하지 않습니다.",
  },
  forkedTaskWasCreatedButCouldNotBeOpened: {
    en: "The forked Task was created but could not be opened. Retry to open the same Task.",
    ko: "작업을 복제했지만 열지 못했습니다. 다시 시도하면 같은 작업이 열립니다.",
  },
  forkResultCouldNotBeConfirmedCheckTaskList: {
    en: "The fork result could not be confirmed. Check the Task list before trying again.",
    ko: "복제 결과를 확인하지 못했습니다. 다시 시도하기 전에 작업 목록을 확인하세요.",
  },
  agentReturnedInvalidConversationPreview: {
    en: "The agent returned an invalid conversation preview.",
    ko: "에이전트가 잘못된 대화 미리보기를 반환했습니다.",
  },
  idle: { en: "Idle", ko: "대기" },
  liveStatusUnavailable: {
    en: "Live status unavailable",
    ko: "실시간 상태를 확인할 수 없음",
  },
  waitingForApproval: { en: "Waiting for approval", ko: "승인 대기 중" },
  waitingForInput: { en: "Waiting for input", ko: "입력 대기 중" },
  active: { en: "Active", ko: "활성" },
  systemError: { en: "System error", ko: "시스템 오류" },
  forkingUnavailableWhileConversationActive: {
    en: "Forking is unavailable while the conversation is active.",
    ko: "진행 중인 대화는 복제할 수 없습니다.",
  },
  agentReportedSystemErrorForConversation: {
    en: "The agent reported a system error for this conversation.",
    ko: "에이전트가 이 대화에서 시스템 오류를 보고했습니다.",
  },
  agentReportedConversationStatusThatCaffoldCannotFork: {
    en: "The agent reported a conversation status that Caffold cannot fork.",
    ko: "에이전트가 보고한 대화 상태에서는 복제할 수 없습니다.",
  },
} satisfies Messages;
