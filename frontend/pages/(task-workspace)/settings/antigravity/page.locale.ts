import type { Messages } from "#app/localization.js";

export const copy = {
  runAntigravityTasksWithInstalledAntigravityCLI: {
    en: "Run Antigravity Tasks with the installed Antigravity CLI.",
    ko: "설치된 Antigravity CLI로 Antigravity 작업을 실행합니다.",
  },
  serviceStatus: { en: "Service status", ko: "서비스 상태" },
  usage: { en: "Usage", ko: "사용량" },
  version: { en: "Version", ko: "버전" },
  installation: { en: "Installation", ko: "설치" },
  unavailable: { en: "Unavailable", ko: "사용 불가" },
  ready: { en: "Ready", ko: "준비됨" },
  updateRequired: { en: "Update required", ko: "업데이트 필요" },
  notInstalled: { en: "Not installed", ko: "설치되지 않음" },
  path: { en: "Path", ko: "경로" },
  installAntigravityCLIMinimumVersionOrNewerAndMake: {
    en: "Install Antigravity CLI {minimumVersion} or newer and make",
    ko: "Antigravity CLI {minimumVersion} 이상을 설치하고",
  },
  availableOnPATHRefreshAfterInstallationOrUpdate: {
    en: "available on PATH. Refresh after installation or update.",
    ko: "PATH에서 사용할 수 있습니다. 설치하거나 업데이트한 뒤 새로 고치세요.",
  },
  googleAccount: { en: "Google account", ko: "Google 계정" },
  authentication: { en: "Authentication", ko: "인증" },
  signedIn: { en: "Signed in", ko: "로그인함" },
  signInWithCLI: { en: "Sign in with CLI", ko: "CLI로 로그인" },
  notChecked: { en: "Not checked", ko: "확인하지 않음" },
  plan: { en: "Plan", ko: "플랜" },
  notReported: { en: "Not reported", ko: "보고되지 않음" },
  usesCLISSavedAuthenticationRun: {
    en: "Uses the CLI's saved authentication. Run",
    ko: "CLI에 저장된 인증 정보를 사용합니다.",
  },
  inTerminalOnServerSignInThenRefresh: {
    en: "in a terminal on this server to sign in, then refresh.",
    ko: "명령을 이 서버의 터미널에서 실행해 로그인한 뒤 새로 고치세요.",
  },
  models: { en: "Models", ko: "모델" },
  catalog: { en: "Catalog", ko: "카탈로그" },
  refreshing: { en: "Refreshing…", ko: "새로 고치는 중…" },
  available: { en: "Available", ko: "사용 가능" },
  notYetLoaded: { en: "Not yet loaded", ko: "아직 불러오지 않음" },
  runtime: { en: "Runtime", ko: "런타임" },
  restartingStopsRunnerAndEveryAntigravitySessionItHolds: {
    en: "Restarting stops the runner and every Antigravity session it holds. Conversations resume from their files as their Tasks are opened.",
    ko: "재시작하면 실행기와 실행기가 보유한 모든 Antigravity 세션이 중지됩니다. 각 작업을 열면 저장된 파일에서 대화를 재개합니다.",
  },
  antigravityRunnerRestarted: {
    en: "Antigravity runner restarted.",
    ko: "Antigravity 실행기를 재시작했습니다.",
  },
  antigravitySettings: { en: "Antigravity settings", ko: "Antigravity 설정" },
  count5Hours: { en: "5 hours", ko: "5시간" },
  weekly: { en: "Weekly", ko: "주간" },
  percentUsed: { en: "{percent}% used", ko: "{percent}% 사용" },
  percentResetsReset: {
    en: "{percent} · resets {reset}",
    ko: "{percent} · {reset} 초기화",
  },
  serverDidNotConfirmActionRefreshStatusBeforeTrying: {
    en: "The server did not confirm this action. Refresh status before trying again.",
    ko: "서버가 이 동작을 확인하지 않았습니다. 다시 시도하기 전에 상태를 새로 고치세요.",
  },
} satisfies Messages;
