import type { Messages } from "#app/localization.js";

export const copy = {
  runAntigravityTasksWithInstalledAntigravityCLI: {
    en: "Run Antigravity Tasks with the installed Antigravity CLI.",
    ko: "설치된 Antigravity CLI로 Antigravity 작업을 실행합니다.",
    ja: "インストール済みの Antigravity CLI でタスクを実行します。",
  },
  serviceStatus: {
    en: "Service status",
    ko: "서비스 상태",
    ja: "サービスの状態",
  },
  usage: { en: "Usage", ko: "사용량", ja: "使用量" },
  version: { en: "Version", ko: "버전", ja: "バージョン" },
  installation: { en: "Installation", ko: "설치", ja: "インストール" },
  unavailable: { en: "Unavailable", ko: "사용 불가", ja: "利用できません" },
  ready: { en: "Ready", ko: "준비됨", ja: "準備完了" },
  updateRequired: {
    en: "Update required",
    ko: "업데이트 필요",
    ja: "更新が必要",
  },
  notInstalled: {
    en: "Not installed",
    ko: "설치되지 않음",
    ja: "未インストール",
  },
  path: { en: "Path", ko: "경로", ja: "パス" },
  installCli: {
    en: "Install Antigravity CLI {minimumVersion} or newer and make {command} available on PATH. Refresh after installation or update.",
    ko: "Antigravity CLI {minimumVersion} 이상을 설치하고 PATH에서 {command} 명령을 실행할 수 있게 하세요. 설치하거나 업데이트한 뒤 새로고침하세요.",
    ja: "Antigravity CLI {minimumVersion} 以降をインストールし、{command} に PATH を通してください。インストールまたは更新後に状態を更新してください。",
  },
  googleAccount: {
    en: "Google account",
    ko: "Google 계정",
    ja: "Googleアカウント",
  },
  authentication: { en: "Authentication", ko: "인증", ja: "認証" },
  signedIn: { en: "Signed in", ko: "로그인함", ja: "ログイン済み" },
  signInWithCLI: {
    en: "Sign in with CLI",
    ko: "CLI로 로그인",
    ja: "CLIでサインインする",
  },
  notChecked: {
    en: "Not checked",
    ko: "확인하지 않음",
    ja: "チェックされていません",
  },
  plan: { en: "Plan", ko: "플랜", ja: "プラン" },
  notReported: {
    en: "Not reported",
    ko: "보고되지 않음",
    ja: "報告されていない",
  },
  signInInstructions: {
    en: "Uses the CLI's saved authentication. Run {command} in a terminal on this server to sign in, then refresh.",
    ko: "CLI에 저장된 인증 정보를 사용합니다. 이 서버의 터미널에서 {command}를 실행해 로그인한 뒤 새로고침하세요.",
    ja: "CLI に保存された認証情報を使います。このサーバーのターミナルで {command} を実行してログインし、状態を更新してください。",
  },
  models: { en: "Models", ko: "모델", ja: "モデル" },
  catalog: { en: "Catalog", ko: "카탈로그", ja: "カタログ" },
  refreshing: { en: "Refreshing…", ko: "새로 고치는 중…", ja: "更新する…" },
  available: { en: "Available", ko: "사용 가능", ja: "利用可能な" },
  notYetLoaded: {
    en: "Not yet loaded",
    ko: "아직 불러오지 않음",
    ja: "まだロードされていません",
  },
  runtime: { en: "Runtime", ko: "런타임", ja: "ランタイム" },
  restartingStopsRunnerAndEveryAntigravitySessionItHolds: {
    en: "Restarting stops the runner and every Antigravity session it holds. Conversations resume from their files as their Tasks are opened.",
    ko: "재시작하면 실행기와 실행기가 보유한 모든 Antigravity 세션이 중지됩니다. 각 작업을 열면 저장된 파일에서 대화를 재개합니다.",
    ja: "再起動すると、ランナーとその Antigravity セッションがすべて停止します。タスクを開くと、保存したファイルから会話が再開します。",
  },
  antigravityRunnerRestarted: {
    en: "Antigravity runner restarted.",
    ko: "Antigravity 실행기를 재시작했습니다.",
    ja: "Antigravityランナーが再起動されました。",
  },
  antigravitySettings: {
    en: "Antigravity settings",
    ko: "Antigravity 설정",
    ja: "Antigravity設定",
  },
  count5Hours: { en: "5 hours", ko: "5시간", ja: "5時間" },
  weekly: { en: "Weekly", ko: "주간", ja: "週間" },
  percentUsed: {
    en: "{percent}% used",
    ko: "{percent}% 사용",
    ja: "{percent}% 使用済み",
  },
  percentResetsReset: {
    en: "{percent} · resets {reset}",
    ko: "{percent} · {reset} 초기화",
    ja: "{percent} · リセット {reset}",
  },
  serverDidNotConfirmActionRefreshStatusBeforeTrying: {
    en: "The server did not confirm this action. Refresh status before trying again.",
    ko: "서버가 이 동작을 확인하지 않았습니다. 다시 시도하기 전에 상태를 새로 고치세요.",
    ja: "サーバーが操作を確認できませんでした。状態を更新してから再試行してください。",
  },
} satisfies Messages;
