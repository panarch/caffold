import type { Messages } from "#app/localization.js";

export const copy = {
  modelOptions: { en: "Model options", ko: "모델 옵션" },
  model: { en: "Model", ko: "모델" },
  reasoning: { en: "Reasoning", ko: "추론" },
  chooseChosen: { en: "Choose {chosen}", ko: "{chosen} 선택" },
  initialRestOptions: {
    en: "{initial}{rest} options",
    ko: "{initial}{rest} 옵션",
  },
  modelReasoningAndSpeedCanBeChangedAfterActive: {
    en: "Model, reasoning, and speed can be changed after the active turn finishes.",
    ko: "활성 턴이 끝나면 모델, 추론 수준, 속도를 바꿀 수 있습니다.",
  },
  loadingModels: { en: "Loading models", ko: "모델 불러오는 중" },
  modelsCouldNotBeLoadedUnavailableReason: {
    en: "Models could not be loaded. {unavailableReason}",
    ko: "모델을 불러오지 못했습니다. {unavailableReason}",
  },
  providers: { en: "Providers", ko: "제공자" },
  provider: { en: "Provider", ko: "제공자" },
  continueWithLabel: { en: "Continue with {label}", ko: "{label}로 계속" },
  startNewTaskInSameDirectoryLabelReadsConversation: {
    en: "Start a new Task in the same directory. {label} reads this conversation and the current files, then summarizes the situation.",
    ko: "같은 디렉터리에서 새 작업을 시작합니다. {label} 에이전트가 이 대화와 현재 파일을 읽고 상황을 요약합니다.",
  },
  models: { en: "Models", ko: "모델" },
  unavailable: { en: "Unavailable", ko: "사용 불가" },
  reasoningLevel: { en: "Reasoning level", ko: "추론 수준" },
  speed: { en: "Speed", ko: "속도" },
  normal: { en: "Normal", ko: "보통" },
  loadingModels2: { en: "Loading models...", ko: "모델 불러오는 중…" },
  modelsCouldNotBeLoadedReasonReloadPageTry: {
    en: "Models could not be loaded. {reason} Reload the page to try again.",
    ko: "모델을 불러오지 못했습니다. {reason} 다시 시도하려면 페이지를 새로고침하세요.",
  },
} satisfies Messages;
