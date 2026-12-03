import type { Messages } from "#app/localization.js";

export const copy = {
  selectIssueInspectIt: {
    en: "Select an issue to inspect it.",
    ko: "살펴볼 이슈를 선택하세요.",
    ja: "確認する Issue を選択してください。",
    es: "Selecciona un issue para revisarlo.",
  },
  issueNumber: {
    en: "Issue #{number}",
    ko: "이슈 #{number}",
    ja: "問題番号#{number}",
    es: "Problema #{number}",
  },
  loadingIssueNumber: {
    en: "Loading issue #{number}...",
    ko: "이슈 #{number} 불러오는 중…",
    ja: "読み込み問題#{number}…",
    es: "Problema de carga #{number}…",
  },
  startTaskForIssueNumber: {
    en: "Start Task for issue #{number}",
    ko: "이슈 #{number} 작업 시작",
    ja: "Issue #{number} のタスクを開始",
    es: "Iniciar tarea para el issue n.º {number}",
  },
  startTask: {
    en: "Start Task",
    ko: "작업 시작",
    ja: "タスクを開始",
    es: "Iniciar tarea",
  },
  openIssueNumberOnGitHubInNewTab: {
    en: "Open issue #{number} on GitHub in a new tab",
    ko: "새 탭에서 GitHub 이슈 #{number} 열기",
    ja: "GitHub の Issue #{number} を新しいタブで開く",
    es: "Abrir el issue n.º {number} de GitHub en una pestaña nueva",
  },
  oneComment: {
    en: "{count} comment",
    ko: "댓글 {count}개",
    ja: "コメント {count} 件",
    es: "{count} comentario",
  },
  commentCount: {
    en: "{count} comments",
    ko: "댓글 {count}개",
    ja: "コメント {count} 件",
    es: "{count} comentarios",
  },
  noDescription: {
    en: "No description.",
    ko: "설명이 없습니다.",
    ja: "説明なし。",
    es: "Sin descripción.",
  },
  issueDescription: {
    en: "Issue description",
    ko: "이슈 설명",
    ja: "問題説明",
    es: "Descripción del problema",
  },
} satisfies Messages;
