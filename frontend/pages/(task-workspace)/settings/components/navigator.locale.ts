import type { Messages } from "#app/localization.js";

export const copy = {
  interface: {
    en: "Interface",
    ko: "인터페이스",
    ja: "インターフェース",
    es: "Interfaz",
  },
  code: { en: "Code", ko: "코드", ja: "コード", es: "Código" },
  server: { en: "Server", ko: "서버", ja: "サーバー", es: "Servidor" },
  agents: { en: "Agents", ko: "에이전트", ja: "エージェント", es: "Agentes" },
  settings: { en: "Settings", ko: "설정", ja: "設定", es: "Configuración" },
  sections: {
    en: "Settings sections",
    ko: "설정 항목",
    ja: "設定セクション",
    es: "Secciones de configuración",
  },
} satisfies Messages;
