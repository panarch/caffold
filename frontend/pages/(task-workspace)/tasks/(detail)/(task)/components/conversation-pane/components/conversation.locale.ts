import type { Messages } from "#app/localization.js";

export const copy = {
  taskDetailsCouldNotBeRefreshed: {
    en: "Task details could not be refreshed.",
    ko: "작업 상세 정보를 새로 고치지 못했습니다.",
    ja: "タスクの詳細を更新できませんでした。",
    es: "No se pudo actualizar los detalles de la tarea.",
  },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行", es: "Reintentar" },
  taskConversation: {
    en: "Task conversation",
    ko: "작업 대화",
    ja: "タスクの会話",
    es: "Conversación de la tarea",
  },
  conversation: {
    en: "Conversation",
    ko: "대화",
    ja: "会話",
    es: "Conversación",
  },
  labelOutput: {
    en: "{label} output",
    ko: "{label} 출력",
    ja: "{label}出力",
    es: "Salida {label}",
  },
  toolOutput: {
    en: "Tool output",
    ko: "도구 출력",
    ja: "ツール出力",
    es: "Salida de la herramienta",
  },
  filesChanged: {
    en: "Files changed",
    ko: "변경된 파일",
    ja: "ファイルが変更されました",
    es: "Archivos cambiados",
  },
  pendingApprovals: {
    en: "Pending approvals",
    ko: "대기 중인 승인",
    ja: "承認待ち中",
    es: "Aprobaciones pendientes",
  },
} satisfies Messages;
