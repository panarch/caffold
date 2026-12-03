import type { Messages } from "#app/localization.js";

export const copy = {
  version: { en: "Version", ko: "버전" },
  path: { en: "Path", ko: "경로" },
  account: { en: "Account", ko: "계정" },
  plan: { en: "Plan", ko: "플랜" },
  claudeCodeInstallationServerDrives: {
    en: "The Claude Code installation this server drives.",
    ko: "이 서버가 사용하는 Claude Code 설치 정보입니다.",
  },
  serviceStatus: { en: "Service status", ko: "서비스 상태" },
  usage: { en: "Usage", ko: "사용량" },
  configDirectory: { en: "Config directory", ko: "설정 디렉터리" },
  folderClaudeCodeKeepsSignInSettingsAndConversations: {
    en: "The folder Claude Code keeps its sign-in, settings, and conversations in (",
    ko: "Claude Code에서 로그인 정보, 설정 및 대화를 보관하는 폴더(",
  },
  leaveItEmptyForDefaultNewTasksUseFolder: {
    en: "). Leave it empty for the default. New Tasks use the folder set when they are created; existing Tasks keep theirs.",
    ko: "). 비워 두면 기본값을 사용합니다. 새 작업은 만들 때 지정한 폴더를 사용하고 기존 작업은 원래 폴더를 유지합니다.",
  },
  focusConfigDirectory: {
    en: "Focus Config directory",
    ko: "설정 디렉터리 입력란으로 이동",
  },
  defaultDefaultConfigDir: {
    en: "Default · {defaultConfigDir}",
    ko: "기본값 · {defaultConfigDir}",
  },
  default: { en: "Default", ko: "기본값" },
  saveConfigDirectory: {
    en: "Save the config directory",
    ko: "설정 디렉터리 저장",
  },
  save: { en: "Save", ko: "저장" },
  useDefaultConfigDirectory: {
    en: "Use the default config directory",
    ko: "기본 설정 디렉터리 사용",
  },
  useDefault: { en: "Use default", ko: "기본값 사용" },
  retryLoadingConfigDirectory: {
    en: "Retry loading the config directory",
    ko: "설정 디렉터리 다시 불러오기",
  },
  retry: { en: "Retry", ko: "다시 시도" },
  agent: { en: "Agent", ko: "에이전트" },
  runtime: { en: "Runtime", ko: "런타임" },
  restartingStopsRunnerAndEveryClaudeSessionItHolds: {
    en: "Restarting stops the runner and every Claude session it holds. Conversations resume from their files as their Tasks are opened.",
    ko: "재시작하면 실행기와 실행기가 보유한 모든 Claude 세션이 중지됩니다. 각 작업을 열면 저장된 파일에서 대화를 재개합니다.",
  },
  claudeSettings: { en: "Claude settings", ko: "Claude 설정" },
  status: { en: "Status", ko: "상태" },
  noneReported: { en: "None reported", ko: "보고된 항목 없음" },
  runner: { en: "Runner", ko: "실행기" },
  notRunning: { en: "Not running", ko: "실행 중이 아님" },
  runningPidPid: { en: "Running · pid {pid}", ko: "실행 중 · PID {pid}" },
  running: { en: "Running", ko: "실행 중" },
  sessions: { en: "Sessions", ko: "세션" },
  runnerBuild: { en: "Runner build", ko: "실행기 빌드" },
  idleTimeout: { en: "Idle timeout", ko: "유휴 제한 시간" },
  serverDidNotAnswer: {
    en: "The server did not answer.",
    ko: "서버가 응답하지 않았습니다.",
  },
  unknown: { en: "Unknown", ko: "알 수 없음" },
  notDetected: { en: "Not detected", ko: "감지되지 않음" },
  none: { en: "None", ko: "없음" },
  signedOut: { en: "Signed out", ko: "로그아웃됨" },
  signedIn: { en: "Signed in", ko: "로그인함" },
  unavailableProblem: {
    en: "Unavailable — {problem}",
    ko: "사용 불가 · {problem}",
  },
  usageWindows: { en: "Windows", ko: "사용량 집계 기간" },
} satisfies Messages;
