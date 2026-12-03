import type { Messages } from "#app/localization.js";

export const copy = {
  promptAlreadyBeingSubmittedForTask: {
    en: "A prompt is already being submitted for this task.",
    ko: "이 작업에 이미 프롬프트를 제출하고 있습니다.",
    ja: "このタスクに対してすでにプロンプトが送信されています。",
    es: "Ya se está enviando una solicitud para esta tarea.",
  },
  agentAcceptedPromptForDifferentTask: {
    en: "The agent accepted the prompt for a different task.",
    ko: "에이전트가 다른 작업의 프롬프트를 수락했습니다.",
    ja: "エージェントは別のタスクのプロンプトを受け入れました。",
    es: "El agente aceptó la solicitud para una tarea diferente.",
  },
  agentAcceptedPromptWithoutIdentifyingUserMessage: {
    en: "The agent accepted the prompt without identifying its user message.",
    ko: "에이전트가 프롬프트를 수락했으나 사용자 메시지 ID를 반환하지 않았습니다.",
    ja: "エージェントは、ユーザーメッセージを特定せずに、プロンプトを受け入れました。",
    es: "El agente aceptó la solicitud sin identificar el mensaje del usuario.",
  },
} satisfies Messages;
