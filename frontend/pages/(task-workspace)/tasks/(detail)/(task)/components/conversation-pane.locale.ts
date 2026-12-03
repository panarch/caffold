import type { Messages } from "#app/localization.js";

export const copy = {
  taskConversation: {
    en: "Task conversation",
    ko: "작업 대화",
    ja: "タスクの会話",
    es: "Conversación de la tarea",
  },
  promptBelongsTaskThatNoLongerSelected: {
    en: "This prompt belongs to a task that is no longer selected.",
    ko: "이 프롬프트는 현재 선택되지 않은 작업의 것입니다.",
    ja: "このプロンプトは、もう選択されていないタスクに属しています。",
    es: "Esta solicitud pertenece a una tarea que ya no está seleccionada.",
  },
} satisfies Messages;
