import type { Messages } from "#app/localization.js";

export const copy = {
  promptAlreadyBeingSubmittedForTask: {
    en: "A prompt is already being submitted for this task.",
    ko: "이 작업에 이미 프롬프트를 제출하고 있습니다.",
    ja: "このタスクに対してすでにプロンプトが送信されています。",
    es: "Ya se está enviando una solicitud para esta tarea.",
    "zh-Hans": "此任务已经提交了提示。",
    "zh-Hant": "此任務已經提交了提示。",
  },
  agentAcceptedPromptForDifferentTask: {
    en: "The agent accepted the prompt for a different task.",
    ko: "에이전트가 다른 작업의 프롬프트를 수락했습니다.",
    ja: "エージェントは別のタスクのプロンプトを受け入れました。",
    es: "El agente aceptó la solicitud para una tarea diferente.",
    "zh-Hans": "智能体接受了另一个任务的提示。",
    "zh-Hant": "代理程式接受了不同任務的提示。",
  },
  agentAcceptedPromptWithoutIdentifyingUserMessage: {
    en: "The agent accepted the prompt without identifying its user message.",
    ko: "에이전트가 프롬프트를 수락했으나 사용자 메시지 ID를 반환하지 않았습니다.",
    ja: "エージェントは、ユーザーメッセージを特定せずに、プロンプトを受け入れました。",
    es: "El agente aceptó la solicitud sin identificar el mensaje del usuario.",
    "zh-Hans": "智能体接受了提示，但没有识别出其用户信息。",
    "zh-Hant": "代理程式接受了提示，但沒有識別其使用者訊息。",
  },
} satisfies Messages;
