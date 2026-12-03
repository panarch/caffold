import type { Messages } from "#app/localization.js";

export const copy = {
  taskConversation: {
    en: "Task conversation",
    ko: "작업 대화",
    ja: "タスクの会話",
    es: "Conversación de la tarea",
    "zh-Hans": "任务对话",
    "zh-Hant": "任務對話",
  },
  promptBelongsTaskThatNoLongerSelected: {
    en: "This prompt belongs to a task that is no longer selected.",
    ko: "이 프롬프트는 현재 선택되지 않은 작업의 것입니다.",
    ja: "このプロンプトは、もう選択されていないタスクに属しています。",
    es: "Esta solicitud pertenece a una tarea que ya no está seleccionada.",
    "zh-Hans": "此提示属于一个不再选择的任务。",
    "zh-Hant": "此提示屬於一個不再被選擇的任務。",
  },
} satisfies Messages;
