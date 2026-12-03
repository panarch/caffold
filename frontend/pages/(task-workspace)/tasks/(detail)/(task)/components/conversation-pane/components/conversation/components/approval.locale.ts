import type { Messages } from "#app/localization.js";

export const copy = {
  approvalRequested: {
    en: "Approval requested",
    ko: "승인 요청됨",
    ja: "承認を要求します",
    es: "Se solicita aprobación",
  },
  approvalCommand: {
    en: "Approval command",
    ko: "승인 대상 명령",
    ja: "承認コマンド",
    es: "Comando de aprobación",
  },
  networkDestination: {
    en: "Network destination",
    ko: "네트워크 대상",
    ja: "ネットワークの目的地",
    es: "Destino de la red",
  },
  networkRequest: {
    en: "Network request",
    ko: "네트워크 요청",
    ja: "ネットワークリクエスト",
    es: "Solicitud de red",
  },
  server: { en: "Server", ko: "서버", ja: "サーバー", es: "Servidor" },
  app: { en: "App", ko: "앱", ja: "アプリ", es: "App" },
  toolContext: {
    en: "Tool context",
    ko: "도구 컨텍스트",
    ja: "ツールコンテキスト",
    es: "Contexto de la herramienta",
  },
  toolArguments: {
    en: "Tool arguments",
    ko: "도구 인수",
    ja: "ツール引数",
    es: "Argumentos de la herramienta",
  },
  requestedPermissions: {
    en: "Requested permissions",
    ko: "요청된 권한",
    ja: "要求された権限",
    es: "Permisos solicitados",
  },
  grantRoot: {
    en: "Grant root",
    ko: "루트 권한 부여",
    ja: "許可ルート",
    es: "Raíz de la concesión",
  },
  workingDirectory: {
    en: "Working directory",
    ko: "작업 디렉터리",
    ja: "作業ディレクトリ",
    es: "Directorio de trabajo",
  },
  environment: { en: "Environment", ko: "환경", ja: "環境", es: "Entorno" },
  requestContext: {
    en: "Request context",
    ko: "요청 컨텍스트",
    ja: "リクエストのコンテキスト",
    es: "Contexto de la solicitud",
  },
  percentSureNeedsYou: {
    en: "{percent}% sure this needs you",
    ko: "사용자 확인이 필요할 확률 {percent}%",
    ja: "{percent}% は、これがあなたを必要としていることを確信しています。",
    es: "{percent}% seguro que esto necesita de ti",
  },
  reviewerAnswer: {
    en: "Reviewer answer",
    ko: "리뷰어 응답",
    ja: "レビュアーの回答",
    es: "Respuesta del revisor",
  },
} satisfies Messages;
