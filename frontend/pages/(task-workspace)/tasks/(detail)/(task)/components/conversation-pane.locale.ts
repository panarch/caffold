import type { Messages } from "#app/localization.js";

export const copy = {
  taskConversation: {
    en: "Task conversation",
    ko: "작업 대화",
    ja: "タスクの会話",
    es: "Conversación de la tarea",
    "zh-Hans": "任务对话",
    "zh-Hant": "任務對話",
    pt: "Conversa de tarefas",
    fr: "Conversation des tâches",
    de: "Aufgabengespräch",
    it: "Conversazione del compito",
    ru: "Обсуждение задач",
    ar: "محادثة مهمة",
  },
  promptBelongsTaskThatNoLongerSelected: {
    en: "This prompt belongs to a task that is no longer selected.",
    ko: "이 프롬프트는 현재 선택되지 않은 작업의 것입니다.",
    ja: "このプロンプトは、もう選択されていないタスクに属しています。",
    es: "Esta solicitud pertenece a una tarea que ya no está seleccionada.",
    "zh-Hans": "此提示属于一个不再选择的任务。",
    "zh-Hant": "此提示屬於一個不再被選擇的任務。",
    pt: "Este prompt pertence a uma tarefa que não está mais selecionada.",
    fr: "Cette invitation appartient à une tâche qui n'est plus sélectionnée.",
    de: "Dieser Prompt gehört zu einer Aufgabe, die nicht mehr ausgewählt ist.",
    it: "Questo prompt appartiene a un'attività che non è più selezionata.",
    ru: "Эта подсказка относится к задаче, которая больше не выбирается.",
    ar: "ينتمي هذا الطلب إلى مهمة لم تعد مختارة.",
  },
} satisfies Messages;
