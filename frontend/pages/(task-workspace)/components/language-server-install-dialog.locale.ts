import type { Messages } from "#app/localization.js";

export const copy = {
  caffoldServesNoHomeFolderSoItHasNowhere: {
    en: "Caffold serves no home folder, so it has nowhere to start the install.",
    ko: "이 Caffold 호스트에는 설치를 시작할 홈 폴더가 없습니다.",
    ja: "この Caffold ホストにはインストールに必要なホームフォルダーがありません。",
    es: "Este servidor de Caffold no tiene un directorio personal donde iniciar la instalación.",
  },
  languageServerInstall: {
    en: "Language server install",
    ko: "언어 서버 설치",
    ja: "言語サーバーのインストール",
    es: "Instalación del servidor de lenguaje",
  },
  cancel: { en: "Cancel", ko: "취소", ja: "キャンセル", es: "Cancelar" },
  startInstall: {
    en: "Start Install",
    ko: "설치 시작",
    ja: "インストールを開始する",
    es: "Iniciar la instalación",
  },
  starting: {
    en: "Starting...",
    ko: "시작 중…",
    ja: "起動中…",
    es: "Iniciando…",
  },
  anotherTaskStillBeingCreated: {
    en: "Another Task is still being created.",
    ko: "다른 작업을 만드는 중입니다.",
    ja: "別のタスクはまだ作成中です。",
    es: "Otra tarea todavía se está creando.",
  },
  installServerName: {
    en: "Install {serverName}",
    ko: "{serverName} 설치",
    ja: "{serverName}をインストールする",
    es: "Instalar {serverName}",
  },
  installLanguageServers: {
    en: "Install language servers",
    ko: "언어 서버 설치",
    ja: "言語サーバーをインストールする",
    es: "Instalar servidores de lenguaje",
  },
  agentInstallsServerNameInNewTaskInYourHome: {
    en: "An agent installs {serverName} in a new Task in your home folder, then checks that it runs.",
    ko: "에이전트가 홈 폴더의 새 작업에서 {serverName} 설치 후 실행 여부를 확인합니다.",
    ja: "ホームフォルダーで新規タスクを作成し、エージェントが {serverName} をインストールして動作を確認します。",
    es: "Un agente instala {serverName} en una nueva tarea en la carpeta de tu hogar, luego comprueba que se ejecute.",
  },
  agentInstallsTheseInNewTaskInYourHome: {
    en: "An agent installs these in a new Task in your home folder, then checks that each runs.",
    ko: "에이전트가 홈 폴더의 새 작업에서 각 서버를 설치하고 실행 여부를 확인합니다.",
    ja: "ホームフォルダーで新規タスクを作成し、エージェントがインストールしてそれぞれの動作を確認します。",
    es: "Un agente los instala en una nueva tarea en la carpeta de tu hogar, luego comprueba que cada una funcione.",
  },
  serverNameForToolchainToolchain: {
    en: "{serverName} for the {toolchain} toolchain",
    ko: "{toolchain} 도구 체인의 {serverName}",
    ja: "{toolchain}ツールチェーン用の{serverName}",
    es: "{serverName} para la cadena de herramientas {toolchain}",
  },
} satisfies Messages;
