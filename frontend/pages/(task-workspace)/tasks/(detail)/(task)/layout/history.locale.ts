import type { Messages } from "#app/localization.js";

export const copy = {
  someEarlierMessagesCouldNotBeConnectedReopenTask: {
    en: "Some earlier messages could not be connected. Reopen the Task to refresh its history.",
    ko: "일부 이전 메시지를 연결하지 못했습니다. 작업을 다시 열어 기록을 새로 고치세요.",
    ja: "以前のメッセージが接続できませんでした。タスクを再度開いて履歴を更新してください。",
    es: "Algunas mensajes anteriores no pudieron conectarse. Reinicie la tarea para actualizar su historial.",
  },
  historyDidNotProvideValidContinuationRetryLoadEarlier: {
    en: "History did not provide a valid continuation. Retry to load earlier messages.",
    ko: "이전 메시지로 이어지는 기록을 확인할 수 없습니다. 다시 시도하세요.",
    ja: "履歴には有効な継続がありません。以前のメッセージを読み込むことをもう一度お試しください。",
    es: "La historia no proporcionó una continuación válida. Intente nuevamente para cargar los mensajes anteriores.",
  },
  historyMadeNoProgressRetryLoadEarlierMessages: {
    en: "History made no progress. Retry to load earlier messages.",
    ko: "기록을 불러와도 이전 메시지가 추가되지 않았습니다. 다시 시도하세요.",
    ja: "履歴は進展しませんでした。以前のメッセージを読み込むことをもう一度お試しください。",
    es: "La historia no ha avanzado. Intente volver a cargar los mensajes anteriores.",
  },
} satisfies Messages;
