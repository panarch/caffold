import type { Messages } from "#app/localization.js";

export const copy = {
  version: { en: "Version", ko: "버전" },
  path: { en: "Path", ko: "경로" },
  account: { en: "Account", ko: "계정" },
  leader: { en: "Leader", ko: "리더" },
  leaderBuild: { en: "Leader build", ko: "리더 빌드" },
  socket: { en: "Socket", ko: "소켓" },
  grokCLIInstallationServerDrives: {
    en: "The Grok CLI installation this server drives.",
    ko: "이 서버가 사용하는 Grok CLI 설치 정보입니다.",
  },
  serviceStatus: { en: "Service status", ko: "서비스 상태" },
  usage: { en: "Usage", ko: "사용량" },
  agent: { en: "Agent", ko: "에이전트" },
  connection: { en: "Connection", ko: "연결" },
  grokSettings: { en: "Grok settings", ko: "Grok 설정" },
  unknown: { en: "Unknown", ko: "알 수 없음" },
  notDetected: { en: "Not detected", ko: "감지되지 않음" },
  signedOut: { en: "Signed out", ko: "로그아웃됨" },
  cachedSignInPresentVerifiedOnceCaffoldConnected: {
    en: "Cached sign-in present — verified once Caffold is connected",
    ko: "저장된 로그인 정보가 있습니다. Caffold에 연결하면 확인합니다.",
  },
  signedOutNoCachedSignIn: {
    en: "Signed out — no cached sign-in",
    ko: "로그아웃됨 · 저장된 로그인 없음",
  },
  reportedOnceCaffoldConnected: {
    en: "Reported once Caffold is connected",
    ko: "Caffold에 연결하면 보고됩니다",
  },
  runningPidPid: { en: "Running · pid {pid}", ko: "실행 중 · PID {pid}" },
  running: { en: "Running", ko: "실행 중" },
  notRunningSocketFileRemainsAndReplacedOnNext: {
    en: "Not running — a socket file remains and is replaced on the next connection",
    ko: "실행 중이 아님 · 남은 소켓 파일은 다음 연결 때 교체됩니다",
  },
  notRunningStartsWithFirstGrokTask: {
    en: "Not running — starts with the first Grok Task",
    ko: "실행 중이 아님 · 첫 Grok 작업에서 시작",
  },
  status: { en: "Status", ko: "상태" },
  serverDidNotAnswer: {
    en: "The server did not answer.",
    ko: "서버가 응답하지 않았습니다.",
  },
  prepaid: { en: "Prepaid", ko: "선불" },
  noneReported: { en: "None reported", ko: "보고된 항목 없음" },
  signedIn: { en: "Signed in", ko: "로그인함" },
  versionDiffersFromInstalledInstalled: {
    en: "{version} — differs from the installed {installed}",
    ko: "{version} — 설치된 {installed} 버전과 다름",
  },
  connectedAgentAgentVersion: {
    en: "Connected · agent {agentVersion}",
    ko: "연결됨 · 에이전트 {agentVersion}",
  },
  connected: { en: "Connected", ko: "연결됨" },
  connecting: { en: "Connecting…", ko: "연결 중…" },
  reconnecting: { en: "Reconnecting…", ko: "다시 연결하는 중…" },
  shuttingDown: { en: "Shutting down", ko: "종료 중" },
  notConnected: { en: "Not connected", ko: "연결되지 않음" },
  notConnectedConnectsWithFirstGrokTask: {
    en: "Not connected — connects with the first Grok Task",
    ko: "연결되지 않음 · 첫 Grok 작업에서 연결",
  },
  unavailableProblem: {
    en: "Unavailable — {problem}",
    ko: "사용 불가 · {problem}",
  },
  signInMethods: { en: "Sign-in methods", ko: "로그인 방법" },
  loginMethod: { en: "Sign-in", ko: "로그인" },
  onDemand: { en: "On-demand", ko: "요청 시" },
} satisfies Messages;
