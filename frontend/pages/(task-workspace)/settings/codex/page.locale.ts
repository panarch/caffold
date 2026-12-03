import type { Messages } from "#app/localization.js";

export const copy = {
  checking: { en: "Checking", ko: "확인 중" },
  connected: { en: "Connected", ko: "연결됨" },
  unavailable: { en: "Unavailable", ko: "사용 불가" },
  on: { en: "On", ko: "켜짐" },
  off: { en: "Off", ko: "꺼짐" },
  anotherVersion: { en: "another version", ko: "다른 버전" },
  caffoldEnablesExplicitRuntimeRestartOnlyWhenBackendReports: {
    en: "Caffold enables an explicit runtime restart only when the backend reports a supported restart target.",
    ko: "백엔드에서 지원되는 대상을 확인한 경우에만 런타임을 재시작할 수 있습니다.",
  },
  restarting: { en: "Restarting", ko: "재시작 중" },
  restartRuntime: { en: "Restart runtime", ko: "런타임 재시작" },
  connectionAccountPlanAndLocalAppServerUsage: {
    en: "Connection, account, plan, and local app-server usage.",
    ko: "연결, 계정, 플랜 및 로컬 앱 서버 사용량입니다.",
  },
  serviceStatus: { en: "Service status", ko: "서비스 상태" },
  usage: { en: "Usage", ko: "사용량" },
  agent: { en: "Agent", ko: "에이전트" },
  runtime: { en: "Runtime", ko: "런타임" },
  cLIAndDiagnostics: { en: "CLI and diagnostics", ko: "CLI 및 진단" },
  cLIConnectsAndManagesAppServerVersionCanDiffer: {
    en: "The CLI connects to and manages the App-server. Its version can differ from the App-server version.",
    ko: "CLI는 앱 서버에 연결해 관리합니다. CLI 버전과 앱 서버 버전은 다를 수 있습니다.",
  },
  diagnostic: { en: "Diagnostic", ko: "진단" },
  reasonCode: { en: "Reason code", ko: "사유 코드" },
  detail: { en: "Detail", ko: "상세 정보" },
  codexSettings: { en: "Codex settings", ko: "Codex 설정" },
  copied: { en: "Copied", ko: "복사됨" },
  copyFailed: { en: "Copy failed", ko: "복사 실패" },
  copyCommand: { en: "Copy command", ko: "명령 복사" },
  requiredOfficialInstallOrUpdateCommand: {
    en: "Required official install or update command",
    ko: "필수 공식 설치 또는 업데이트 명령",
  },
  officialCodexCLIGuide: {
    en: "Official Codex CLI guide",
    ko: "공식 Codex CLI 가이드",
  },
  couldNotRefreshResetCreditsTryRefresh: {
    en: "Could not refresh reset credits. Try Refresh.",
    ko: "초기화 크레딧을 새로 고치지 못했습니다. 새로고침을 눌러 주세요.",
  },
  codexDidNotReportResetCreditAvailability: {
    en: "Codex did not report reset credit availability.",
    ko: "Codex가 초기화 크레딧 사용 가능 여부를 보고하지 않았습니다.",
  },
  noResetCreditsAvailable: {
    en: "No reset credits available.",
    ko: "사용 가능한 초기화 크레딧이 없습니다.",
  },
  resetCredits: { en: "Reset credits", ko: "초기화 크레딧" },
  letCodexChooseReset: {
    en: "Let Codex choose a reset",
    ko: "Codex가 초기화 대상 선택",
  },
  retryPreviousResetRequest: {
    en: "Retry previous reset request",
    ko: "이전 초기화 요청 다시 시도",
  },
  notProvidedByCodex: {
    en: "not provided by Codex",
    ko: "Codex에서 제공하지 않음",
  },
  expiresExpiry: { en: "Expires {expiry}", ko: "{expiry} 만료" },
  useReset: { en: "Use this reset", ko: "이 초기화 사용" },
  updating: { en: "Updating", ko: "업데이트 중" },
  updateCodex: { en: "Update Codex", ko: "Codex 업데이트" },
  checking2: { en: "Checking…", ko: "확인 중…" },
  unknown: { en: "Unknown", ko: "알 수 없음" },
  updates: { en: "Updates", ko: "업데이트" },
  latestVersion: { en: "Latest version", ko: "최신 버전" },
  automaticUpdates: { en: "Automatic updates", ko: "자동 업데이트" },
  caffoldCouldNotCheckForCodexUpdateUpdatesProblem: {
    en: "Caffold could not check for a Codex update. {updatesProblem}",
    ko: "Codex 업데이트를 확인하지 못했습니다. {updatesProblem}",
  },
  checkingForUpdates: { en: "Checking for updates…", ko: "업데이트 확인 중…" },
  caffoldCouldNotCheckForCodexUpdateReason: {
    en: "Caffold could not check for a Codex update. {reason}",
    ko: "Codex 업데이트를 확인하지 못했습니다. {reason}",
  },
  caffoldCouldNotCheckForCodexUpdate: {
    en: "Caffold could not check for a Codex update.",
    ko: "Codex 업데이트를 확인하지 못했습니다.",
  },
  readiness: { en: "Readiness", ko: "준비 상태" },
  connection: { en: "Connection", ko: "연결" },
  account: { en: "Account", ko: "계정" },
  plan: { en: "Plan", ko: "플랜" },
  minimumAppServerVersion: {
    en: "Minimum App-server version",
    ko: "최소 앱 서버 버전",
  },
  installedAppServerVersion: {
    en: "Installed App-server version",
    ko: "설치된 앱 서버 버전",
  },
  cLIVersion: { en: "CLI version", ko: "CLI 버전" },
  notDetected: { en: "Not detected", ko: "감지되지 않음" },
  cLIPath: { en: "CLI path", ko: "CLI 경로" },
  minimumCLIVersion: { en: "Minimum CLI version", ko: "최소 CLI 버전" },
  percentUsed: { en: "{percent} used", ko: "{percent} 사용" },
  usedResetsReset: {
    en: "{used} · resets {reset}",
    ko: "{used} · {reset} 초기화",
  },
  detectedCLILacksAppServerDaemonCommandsCaffoldUses: {
    en: "The detected CLI lacks the app-server daemon commands Caffold uses to manage Task connections. Install or update the official standalone CLI with the required command below.",
    ko: "이 CLI에는 Caffold가 작업 연결을 관리하는 앱 서버 데몬 명령이 없습니다. 아래 필수 명령으로 공식 독립 실행형 CLI를 설치하거나 업데이트하세요.",
  },
  codexTasksRequireOfficialStandaloneCLIBecauseItIncludes: {
    en: "Codex Tasks require the official standalone CLI because it includes the app-server daemon commands used for managed connections. Install it below, then run codex and sign in.",
    ko: "Codex 작업에는 관리 연결용 앱 서버 데몬 명령이 포함된 공식 독립 실행형 CLI가 필요합니다. 아래 명령으로 설치한 다음 codex를 실행하고 로그인하세요.",
  },
  installationDoesNotProvideSupportedAppServerDaemonInstall: {
    en: "This installation does not provide a supported app-server daemon. Install the official standalone CLI with the required command below.",
    ko: "이 설치본에는 지원되는 앱 서버 데몬이 없습니다. 아래 필수 명령으로 공식 독립 실행형 CLI를 설치하세요.",
  },
  updateOfficialStandaloneCLIWithRequiredCommandBelowCaffold: {
    en: "Update the official standalone CLI with the required command below. Caffold rejects older versions before starting the app-server daemon.",
    ko: "아래의 필수 명령으로 공식 독립 실행형 CLI를 업데이트하세요. Caffold는 최소 버전 미만이면 앱 서버 데몬을 시작하지 않습니다.",
  },
  runCodexInTerminalAndCompleteSignInThen: {
    en: "Run codex in a terminal and complete sign-in, then refresh this page.",
    ko: "터미널에서 codex를 실행해 로그인한 뒤 이 페이지를 새로 고치세요.",
  },
  confirmSharedRuntimeRestartBelowUseInstalledCodexVersion: {
    en: "Confirm a shared runtime restart below to use the installed Codex version.",
    ko: "설치된 Codex 버전을 사용하려면 아래에서 공유 런타임 재시작을 확인하세요.",
  },
  installedVersionPassedMinimumCheckButRequiredAppServer: {
    en: "The installed version passed the minimum check, but the required app-server protocol did not initialize.",
    ko: "설치된 버전은 최소 요구 사항을 충족하지만 필수 앱 서버 프로토콜을 초기화하지 못했습니다.",
  },
  retryReadinessCheckDiagnosticBelowCanHelpIdentifyUnclassified: {
    en: "Retry the readiness check. The diagnostic below can help identify an unclassified runtime failure.",
    ko: "준비 상태를 다시 확인하세요. 아래 진단 정보에서 런타임 오류의 원인을 확인할 수 있습니다.",
  },
  refreshCanonicalCodexReadinessDiagnosis: {
    en: "Refresh the canonical Codex readiness diagnosis.",
    ko: "Codex 준비 상태 진단을 새로 고칩니다.",
  },
  unlistedCredit: {
    en: "{count} credit cannot be selected individually from Codex's details.",
    ko: "Codex 상세 정보에서 크레딧 {count}개를 개별 선택할 수 없습니다.",
  },
  unlistedCredits: {
    en: "{count} credits cannot be selected individually from Codex's details.",
    ko: "Codex 상세 정보에서 크레딧 {count}개를 개별 선택할 수 없습니다.",
  },
  theSharedCodexRuntimeIsReadyYouCan: {
    en: "The shared Codex runtime is ready.\nYou can restart it manually after confirmation.",
    ko: "공유 Codex 런타임이 준비되었습니다.\n확인 후 직접 재시작할 수 있습니다.",
  },
  rateLimitReset: { en: "Rate-limit reset", ko: "사용량 한도 초기화" },
  appServerIsUpToDate: {
    en: "App-server is up to date.",
    ko: "앱 서버가 최신 버전입니다.",
  },
  appServerVersion: { en: "App-server version", ko: "앱 서버 버전" },
  appServerPath: { en: "App-server path", ko: "앱 서버 경로" },
  targetVersion: { en: "target", ko: "대상 버전" },
  runningOlderVersion: {
    en: "App-server {installed} is installed while runtime {running} is still running.",
    ko: "설치된 앱 서버는 {installed}이며 현재 실행 중인 런타임은 {running}입니다.",
  },
  installedWhileRunning: {
    en: "App-server {installedVersion} is installed while the runtime is on {runningVersion}.",
    ko: "설치된 앱 서버는 {installedVersion} 버전이고 실행 중인 런타임은 {runningVersion} 버전입니다.",
  },
  availableWhileRunning: {
    en: "App-server {latestVersion} is available. The runtime is on {runningVersion}.",
    ko: "앱 서버 {latestVersion} 버전을 사용할 수 있습니다. 실행 중인 런타임은 {runningVersion} 버전입니다.",
  },
  availableWhileInstalled: {
    en: "App-server {latestVersion} is available. App-server {installedVersion} is installed.",
    ko: "앱 서버 {latestVersion} 버전을 사용할 수 있습니다. 설치된 버전은 {installedVersion}입니다.",
  },
} satisfies Messages;
