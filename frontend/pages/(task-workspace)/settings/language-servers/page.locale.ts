import type { Messages } from "#app/localization.js";

export const copy = {
  languageServersAnswerGoDefinitionAndFindReferencesIn: {
    en: "Language servers answer Go to definition and Find references in the code viewers. Turn a language on here, then turn language servers on for a repository in Task details, which also offers to install a missing server.",
    ko: "코드 뷰어의 정의로 이동과 참조 찾기에 언어 서버를 사용합니다. 여기서 언어를 켠 뒤 작업 상세 정보에서 저장소의 언어 서버를 켜세요. 필요한 서버가 없으면 그곳에서 설치할 수 있습니다.",
    ja: "言語サーバーを使うと、コードビューアーで定義へ移動したり参照を検索したりできます。ここで言語を有効にした後、タスクの詳細でリポジトリの言語サーバーを有効にしてください。必要なサーバーがなければ、そこからインストールできます。",
  },
  languageServersSettings: {
    en: "Language Servers settings",
    ko: "언어 서버 설정",
    ja: "言語サーバーの設定",
  },
  languages: { en: "Languages", ko: "언어", ja: "言語" },
  readingLanguages: {
    en: "Reading languages…",
    ko: "언어 목록 읽는 중…",
    ja: "言語を読む…",
  },
  retryReadingLanguages: {
    en: "Retry reading languages",
    ko: "언어 목록 다시 읽기",
    ja: "言語の読み込みをもう一度試してください",
  },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行" },
  turnNameOff: {
    en: "Turn {name} off",
    ko: "{name} 끄기",
    ja: "{name}をオフにする",
  },
  turnNameOn: {
    en: "Turn {name} on",
    ko: "{name} 켜기",
    ja: "{name}をオンにする",
  },
  runningTotalInTotal: {
    en: "Running · {total} in total",
    ko: "실행 중 · 총 {total}개",
    ja: "合計で実行中 · {total}",
  },
  running: { en: "Running", ko: "실행 중", ja: "実行中" },
  none: { en: "None.", ko: "없음", ja: "なし。" },
  focusPathTitle: {
    en: "Focus the path of {title}",
    ko: "{title} 경로로 포커스 이동",
    ja: "{title}のパスをフォーカスする",
  },
  pathTitle: { en: "Path of {title}", ko: "{title} 경로", ja: "{title}のパス" },
  turnOffLanguageServersInTitle: {
    en: "Turn off language servers in {title}",
    ko: "{title}의 언어 서버 끄기",
    ja: "{title}で言語サーバーをオフにする",
  },
  turningOff: { en: "Turning off...", ko: "끄는 중…", ja: "無効化中…" },
  turnOff: { en: "Turn off", ko: "끄기", ja: "スイッチを切って" },
  gettingReadyProgress: {
    en: "Getting ready · {progress}",
    ko: "준비 중 · {progress}",
    ja: "準備中 · {progress}",
  },
  gettingReady: { en: "Getting ready", ko: "준비 중", ja: "準備中" },
  ready: { en: "Ready", ko: "준비됨", ja: "準備完了" },
  sleeping: { en: "Sleeping", ko: "휴면", ja: "眠っている" },
  off: { en: "Off", ko: "꺼짐", ja: "オフ" },
  notInstalledForToolchainToolchain: {
    en: "Not installed for the {toolchain} toolchain",
    ko: "{toolchain} 도구 체인에 설치되지 않음",
    ja: "{toolchain}ツールチェーン用にインストールされていません",
  },
  notInstalled: {
    en: "Not installed",
    ko: "설치되지 않음",
    ja: "未インストール",
  },
  couldNotStart: {
    en: "Could not start",
    ko: "시작하지 못했습니다",
    ja: "開始できませんでした",
  },
  stopped: { en: "Stopped", ko: "중지됨", ja: "止まった" },
  failed: { en: "Failed", ko: "실패", ja: "失敗" },
} satisfies Messages;
