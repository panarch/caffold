import type { Messages } from "#app/localization.js";

export const copy = {
  languageServersAnswerGoDefinitionAndFindReferencesIn: {
    en: "Language servers answer Go to definition and Find references in the code viewers. Turn a language on here, then turn language servers on for a repository in Task details, which also offers to install a missing server.",
    ko: "코드 뷰어의 정의로 이동과 참조 찾기에 언어 서버를 사용합니다. 여기서 언어를 켠 뒤 작업 상세 정보에서 저장소의 언어 서버를 켜세요. 필요한 서버가 없으면 그곳에서 설치할 수 있습니다.",
  },
  languageServersSettings: {
    en: "Language Servers settings",
    ko: "언어 서버 설정",
  },
  languages: { en: "Languages", ko: "언어" },
  readingLanguages: { en: "Reading languages…", ko: "언어 목록 읽는 중…" },
  retryReadingLanguages: {
    en: "Retry reading languages",
    ko: "언어 목록 다시 읽기",
  },
  retry: { en: "Retry", ko: "다시 시도" },
  turnNameOff: { en: "Turn {name} off", ko: "{name} 끄기" },
  turnNameOn: { en: "Turn {name} on", ko: "{name} 켜기" },
  runningTotalInTotal: {
    en: "Running · {total} in total",
    ko: "실행 중 · 총 {total}개",
  },
  running: { en: "Running", ko: "실행 중" },
  none: { en: "None.", ko: "없음" },
  focusPathTitle: {
    en: "Focus the path of {title}",
    ko: "{title} 경로로 포커스 이동",
  },
  pathTitle: { en: "Path of {title}", ko: "{title} 경로" },
  turnOffLanguageServersInTitle: {
    en: "Turn off language servers in {title}",
    ko: "{title}의 언어 서버 끄기",
  },
  turningOff: { en: "Turning off...", ko: "끄는 중…" },
  turnOff: { en: "Turn off", ko: "끄기" },
  gettingReadyProgress: {
    en: "Getting ready · {progress}",
    ko: "준비 중 · {progress}",
  },
  gettingReady: { en: "Getting ready", ko: "준비 중" },
  ready: { en: "Ready", ko: "준비됨" },
  sleeping: { en: "Sleeping", ko: "휴면" },
  off: { en: "Off", ko: "꺼짐" },
  notInstalledForToolchainToolchain: {
    en: "Not installed for the {toolchain} toolchain",
    ko: "{toolchain} 도구 체인에 설치되지 않음",
  },
  notInstalled: { en: "Not installed", ko: "설치되지 않음" },
  couldNotStart: { en: "Could not start", ko: "시작하지 못했습니다" },
  stopped: { en: "Stopped", ko: "중지됨" },
  failed: { en: "Failed", ko: "실패" },
} satisfies Messages;
