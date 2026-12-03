import type { Messages } from "#app/localization.js";

export const copy = {
  couldNotReadCopilotStatus: {
    en: "Could not read Copilot status.",
    ko: "Copilot 상태를 읽지 못했습니다.",
  },
  copilotRunnerRestarted: {
    en: "Copilot runner restarted.",
    ko: "Copilot 실행기를 재시작했습니다.",
  },
  couldNotRestartCopilotRuntime: {
    en: "Could not restart the Copilot runtime.",
    ko: "Copilot 런타임을 재시작하지 못했습니다.",
  },
  couldNotReadCopilotRunner: {
    en: "Could not read the Copilot runner.",
    ko: "Copilot 실행기를 읽지 못했습니다.",
  },
  notInstalled: { en: "Not installed", ko: "설치되지 않음" },
  unavailable: { en: "Unavailable", ko: "사용 불가" },
  signedIn: { en: "Signed in", ko: "로그인함" },
  signedOut: { en: "Signed out", ko: "로그아웃됨" },
  loading: { en: "Loading…", ko: "불러오는 중…" },
  gitHubAccount: { en: "GitHub account", ko: "GitHub 계정" },
  plan: { en: "Plan", ko: "플랜" },
  cLIVersion: { en: "CLI version", ko: "CLI 버전" },
  cLIPath: { en: "CLI path", ko: "CLI 경로" },
  sDKProtocol: { en: "SDK protocol", ko: "SDK 프로토콜" },
  noUsageReported: {
    en: "No usage reported.",
    ko: "보고된 사용량이 없습니다.",
  },
  usesGitHubAccountSignedInCopilotCLIOnServer: {
    en: "Uses the GitHub account signed in to Copilot CLI on this server.",
    ko: "이 서버의 Copilot CLI에 로그인한 GitHub 계정을 사용합니다.",
  },
  serviceStatus: { en: "Service status", ko: "서비스 상태" },
  usage: { en: "Usage", ko: "사용량" },
  agent: { en: "Agent", ko: "에이전트" },
  runtime: { en: "Runtime", ko: "런타임" },
  modelsLength: { en: "Models ({length})", ko: "모델({length}개)" },
  models: { en: "Models", ko: "모델" },
  noModelsAvailable: {
    en: "No models available.",
    ko: "사용 가능한 모델이 없습니다.",
  },
  gitHubCopilotSettings: {
    en: "GitHub Copilot settings",
    ko: "GitHub Copilot 설정",
  },
  restartDescription: {
    en: "Restarting stops the Copilot runner and its Task processes. Tasks reopen their saved conversations with the installed CLI.",
    ko: "재시작하면 Copilot 실행기와 작업 프로세스가 종료됩니다. 작업을 열면 설치된 CLI로 저장된 대화를 이어갑니다.",
  },
} satisfies Messages;
