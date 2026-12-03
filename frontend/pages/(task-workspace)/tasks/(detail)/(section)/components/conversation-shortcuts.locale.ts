import type { Messages } from "#app/localization.js";

export const copy = {
  existingConversations: {
    en: "Existing conversations",
    ko: "기존 대화",
    ja: "既存の会話",
    es: "Conversaciones existentes",
    "zh-Hans": "现有对话",
    "zh-Hant": "現有對話",
  },
  createTaskHereWithExistingConversationSHistory: {
    en: "Create a Task here with an existing conversation's history.",
    ko: "기존 대화 기록을 이어받는 새 작업을 이 섹션에 만듭니다.",
    ja: "既存の会話の履歴を使用して、ここにタスクを作成します。",
    es: "Crea una tarea aquí con el historial de una conversación existente.",
    "zh-Hans": "在此处创建一个带有现有对话历史记录的任务。",
    "zh-Hant": "在此處建立一個帶有現有對話歷史的任務。",
  },
  forkConversation: {
    en: "Fork conversation",
    ko: "대화 복제",
    ja: "会話を複製",
    es: "Duplicar conversación",
    "zh-Hans": "复制对话",
    "zh-Hant": "複製對話",
  },
  targetSectionUnavailable: {
    en: "The target Section is unavailable.",
    ko: "대상 섹션을 사용할 수 없습니다.",
    ja: "ターゲットセクションは使用できません。",
    es: "La sección de destino no está disponible.",
    "zh-Hans": "目标部分不可用。",
    "zh-Hant": "目標部分不可用。",
  },
  reconnectCaffoldForkConversation: {
    en: "Reconnect to Caffold to fork a conversation.",
    ko: "대화를 복제하려면 Caffold에 다시 연결하세요.",
    ja: "会話を複製するには Caffold に再接続してください。",
    es: "Vuelve a conectarte a Caffold para duplicar una conversación.",
    "zh-Hans": "重新连接到Caffold以分开对话。",
    "zh-Hant": "重新連線到Caffold以分開對話。",
  },
  tasksAreTemporarilyUnavailable: {
    en: "Tasks are temporarily unavailable.",
    ko: "일시적으로 작업을 사용할 수 없습니다.",
    ja: "タスクは一時的に利用できません。",
    es: "Las tareas no están disponibles temporalmente.",
    "zh-Hans": "任务暂时不可用。",
    "zh-Hant": "任務暫時不可用。",
  },
} satisfies Messages;
