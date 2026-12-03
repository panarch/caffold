import type { Messages } from "#app/localization.js";

export const copy = {
  tasks: {
    en: "Tasks",
    ko: "작업",
    ja: "タスク",
    es: "Tareas",
    "zh-Hans": "任务",
    "zh-Hant": "任務",
  },
  taskContent: {
    en: "Task content",
    ko: "작업 내용",
    ja: "タスク内容",
    es: "Contenido de la tarea",
    "zh-Hans": "任务内容",
    "zh-Hant": "任務內容",
  },
  createdTaskCouldNotTakeOwnershipPrompt: {
    en: "The created Task could not take ownership of its prompt.",
    ko: "생성된 작업에 프롬프트를 연결하지 못했습니다.",
    ja: "作成されたタスクは、そのプロンプトの所有権を取得することができませんでした。",
    es: "La tarea creada no pudo hacerse cargo de su solicitud.",
    "zh-Hans": "创建的任务无法拥有其提示。",
    "zh-Hant": "建立的任務無法對其提示進行所有權。",
  },
} satisfies Messages;
