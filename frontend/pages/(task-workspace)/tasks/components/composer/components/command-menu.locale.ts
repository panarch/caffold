import type { Messages } from "#app/localization.js";

export const copy = {
  agentCommands: {
    en: "Agent commands",
    ko: "에이전트 명령",
    ja: "エージェントのコマンド",
    es: "Comandos del agente",
    "zh-Hans": "智能体命令",
    "zh-Hant": "代理程式命令",
    pt: "Comandos do agente",
    fr: "Commandes de l’agent",
    de: "Befehle des Agenten",
    it: "Comandi dell’agente",
    ru: "Команды агента",
    ar: "أوامر الوكيل",
  },
  highlightedCommand: {
    en: "{command}, {position} of {count}: {description}",
    ko: "{command}, {count}개 중 {position}번째: {description}",
    ja: "{command}、{count} 件中 {position} 件目: {description}",
    es: "{command}, {position} de {count}: {description}",
    "zh-Hans": "{command}，第 {position} 个，共 {count} 个：{description}",
    "zh-Hant": "{command}，第 {position} 個，共 {count} 個：{description}",
    pt: "{command}, {position} de {count}: {description}",
    fr: "{command}, {position} sur {count} : {description}",
    de: "{command}, {position} von {count}: {description}",
    it: "{command}, {position} di {count}: {description}",
    ru: "{command}, {position} из {count}: {description}",
    ar: "{command}، {position} من {count}: {description}",
  },
} satisfies Messages;
