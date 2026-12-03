import type { Messages } from "#app/localization.js";

export const copy = {
  pathCannotContain: {
    en: "A path cannot contain “..”.",
    ko: "경로에 “..”을 포함할 수 없습니다.",
    ja: "パスには「..」を含めることはできません。",
    es: 'Un camino no puede contener "..".',
    "zh-Hans": "路径不能包含“..”。",
    "zh-Hant": "路徑不能包含「..」。",
  },
  typePathInsideServerRootWithoutOrInFront: {
    en: "Type the path inside the server root, without / or ~ in front.",
    ko: "서버 루트 안의 경로를 입력하세요. 앞에 / 또는 ~를 붙이지 마세요.",
    ja: "サーバールート内のパスを入力してください。前に/または~は不要です。",
    es: "Escribe el camino dentro de la raíz del servidor, sin / o ~ delante.",
    "zh-Hans": "在服务器根目录内输入路径，前面不要有/或~。",
    "zh-Hant": "在伺服器根內輸入路徑，前面不要有/或~。",
  },
  serverHasNoHomeDirectoryStartPathWith: {
    en: "This server has no home directory. Start the path with /.",
    ko: "이 서버에는 홈 디렉터리가 없습니다. 경로를 /로 시작하세요.",
    ja: "このサーバーにはホームディレクトリがありません。パスを/.で開始します",
    es: "Este servidor no tiene directorio raíz. Comience el camino con /.",
    "zh-Hans": "此服务器没有主目录。以/.启动路径",
    "zh-Hant": "此伺服器沒有主目錄。以/.開啟路徑",
  },
  startPathWith: {
    en: "Start the path with /.",
    ko: "경로는 /로 시작해야 합니다.",
    ja: "/.でパスを開始します",
    es: "Comienza el camino con /.",
    "zh-Hans": "用/.启动路径",
    "zh-Hant": "使用/.開始路徑",
  },
  startPathWithOr: {
    en: "Start the path with / or ~.",
    ko: "경로는 / 또는 ~로 시작해야 합니다.",
    ja: "パスを開始するには、/または~を使用してください。",
    es: "Comience el camino con / o ~.",
    "zh-Hans": "使用/或~开始路径。",
    "zh-Hant": "使用/或~開始路徑。",
  },
} satisfies Messages;
