import type { Messages } from "#app/localization.js";

export const copy = {
  workingDirectory: {
    en: "Working directory",
    ko: "작업 디렉터리",
    ja: "作業ディレクトリ",
    es: "Directorio de trabajo",
  },
  taskCreationFailed: {
    en: "Task creation failed",
    ko: "작업 생성 실패",
    ja: "タスクの作成に失敗しました。",
    es: "La creación de la tarea ha fallado",
  },
  askAgentWorkFromCurrentDirectory: {
    en: "Ask an agent to work from the current directory",
    ko: "에이전트에 현재 디렉터리에서 작업 요청",
    ja: "現在のディレクトリでの作業をエージェントに依頼",
    es: "Pide a un agente que trabaje desde el directorio actual",
  },
  newTaskPrompt: {
    en: "New task prompt",
    ko: "새 작업 프롬프트",
    ja: "新規タスクのプロンプト",
    es: "Mensaje para una tarea nueva",
  },
  startTask: {
    en: "Start task",
    ko: "작업 시작",
    ja: "タスクを開始する",
    es: "Iniciar tarea",
  },
  taskPromptCouldNotBePreparedForCreation: {
    en: "The Task prompt could not be prepared for creation.",
    ko: "생성할 작업의 프롬프트를 준비하지 못했습니다.",
    ja: "タスクのプロンプトを作成する準備ができませんでした。",
    es: "El mensaje de solicitud de tarea no pudo prepararse para su creación.",
  },
  anotherTaskAlreadyStarting: {
    en: "Another Task is already starting.",
    ko: "다른 작업을 시작하고 있습니다.",
    ja: "別のタスクがすでに開始されています。",
    es: "Otra tarea ya está comenzando.",
  },
} satisfies Messages;
