import type { Messages } from "#app/localization.js";

export const copy = {
  caffoldServesNoHomeFolderSoItHasNowhere: {
    en: "Caffold serves no home folder, so it has nowhere to start the install.",
    ko: "이 Caffold 호스트에는 설치를 시작할 홈 폴더가 없습니다.",
    ja: "この Caffold ホストにはインストールに必要なホームフォルダーがありません。",
    es: "Este servidor de Caffold no tiene un directorio personal donde iniciar la instalación.",
    "zh-Hans": "此 Caffold 主机未提供用户主目录，无法开始安装。",
    "zh-Hant": "這部 Caffold 主機沒有提供使用者家目錄，因此無法開始安裝。",
  },
  languageServerInstall: {
    en: "Language server install",
    ko: "언어 서버 설치",
    ja: "言語サーバーのインストール",
    es: "Instalación del servidor de lenguaje",
    "zh-Hans": "语言服务器安装",
    "zh-Hant": "語言伺服器安裝",
  },
  cancel: {
    en: "Cancel",
    ko: "취소",
    ja: "キャンセル",
    es: "Cancelar",
    "zh-Hans": "取消",
    "zh-Hant": "取消",
  },
  startInstall: {
    en: "Start Install",
    ko: "설치 시작",
    ja: "インストールを開始する",
    es: "Iniciar la instalación",
    "zh-Hans": "开始安装",
    "zh-Hant": "開始安裝",
  },
  starting: {
    en: "Starting...",
    ko: "시작 중…",
    ja: "起動中…",
    es: "Iniciando…",
    "zh-Hans": "开始...",
    "zh-Hant": "開始...",
  },
  anotherTaskStillBeingCreated: {
    en: "Another Task is still being created.",
    ko: "다른 작업을 만드는 중입니다.",
    ja: "別のタスクはまだ作成中です。",
    es: "Otra tarea todavía se está creando.",
    "zh-Hans": "另一个任务仍在创建中。",
    "zh-Hant": "另一個任務仍在建立中。",
  },
  installServerName: {
    en: "Install {serverName}",
    ko: "{serverName} 설치",
    ja: "{serverName}をインストールする",
    es: "Instalar {serverName}",
    "zh-Hans": "安装{serverName}",
    "zh-Hant": "安裝{serverName}",
  },
  installLanguageServers: {
    en: "Install language servers",
    ko: "언어 서버 설치",
    ja: "言語サーバーをインストールする",
    es: "Instalar servidores de lenguaje",
    "zh-Hans": "安装语言服务器",
    "zh-Hant": "安裝語言伺服器",
  },
  agentInstallsServerNameInNewTaskInYourHome: {
    en: "An agent installs {serverName} in a new Task in your home folder, then checks that it runs.",
    ko: "에이전트가 홈 폴더의 새 작업에서 {serverName} 설치 후 실행 여부를 확인합니다.",
    ja: "ホームフォルダーで新規タスクを作成し、エージェントが {serverName} をインストールして動作を確認します。",
    es: "Un agente instala {serverName} en una nueva tarea en la carpeta de tu hogar, luego comprueba que se ejecute.",
    "zh-Hans":
      "智能体在您主文件夹中的一个新的任务中安装 {serverName}，然后检查它是否运行。",
    "zh-Hant":
      "代理程式將{serverName}安裝到您家庭資料夾中的新任務中，然後檢查它是否執行。",
  },
  agentInstallsTheseInNewTaskInYourHome: {
    en: "An agent installs these in a new Task in your home folder, then checks that each runs.",
    ko: "에이전트가 홈 폴더의 새 작업에서 각 서버를 설치하고 실행 여부를 확인합니다.",
    ja: "ホームフォルダーで新規タスクを作成し、エージェントがインストールしてそれぞれの動作を確認します。",
    es: "Un agente los instala en una nueva tarea en la carpeta de tu hogar, luego comprueba que cada una funcione.",
    "zh-Hans":
      "智能体将这些安装到您家庭文件夹中的新任务中，然后检查每个程序是否运行。",
    "zh-Hant":
      "代理程式將這些安裝到您家庭資料夾中的新任務中，然後檢查每個程式是否執行。",
  },
  serverNameForToolchainToolchain: {
    en: "{serverName} for the {toolchain} toolchain",
    ko: "{toolchain} 도구 체인의 {serverName}",
    ja: "{toolchain}ツールチェーン用の{serverName}",
    es: "{serverName} para la cadena de herramientas {toolchain}",
    "zh-Hans": "用于{toolchain}工具链的{serverName}",
    "zh-Hant": "適用於{toolchain}工具鏈的{serverName}",
  },
} satisfies Messages;
