import type { Messages } from "#app/localization.js";

export const copy = {
  updateCodex: {
    en: "Update Codex?",
    ko: "Codex를 업데이트할까요?",
    ja: "Codexを更新しますか？",
    es: "¿Actualizar Codex?",
  },
  waitForRunningTasksAndTestsFinishCaffoldRuns: {
    en: "Wait for running Tasks and tests to finish. Caffold runs the official Codex App-server updater. When the installed App-server version changes, Codex restarts the shared runtime Caffold is connected to, and work still running after its shutdown grace period (60 seconds by default) stops here and in other connected Codex clients.",
    ko: "실행 중인 작업과 테스트가 끝날 때까지 기다리세요. Caffold가 공식 Codex 앱 서버 업데이트 도구를 실행합니다. 설치된 앱 서버 버전이 바뀌면 Codex가 Caffold에 연결된 공유 런타임을 재시작합니다. 종료 유예 시간(기본 60초)이 지나면 이곳과 다른 Codex 클라이언트에서 진행 중이던 작업이 중지됩니다.",
    ja: "実行中のタスクとテストが終了するまで待ってください。Caffoldは、公式のCodexアプリサーバーアップデーターを実行します。インストールされたアプリサーバーバージョンが変更されると、Codexは共有ランタイムCaffoldに接続しているものを再起動し、シャットダウングリッズの間（既定では60秒）後も、他の接続されているCodexクライアントでも作業が停止します。",
    es: "Espere a que se finalicen las tareas y pruebas en ejecución. Caffold ejecuta el actualizador oficial del servidor de aplicaciones Codex. Cuando cambia la versión del servidor de aplicaciones instalado, Codex reinicia el entorno de ejecución compartido a el que está conectado Caffold, y el trabajo que aún está en ejecución después de que su período de gracia de apagado (60 segundos por defecto) finalice aquí y en otros clientes Codex conectados.",
  },
  cancel: { en: "Cancel", ko: "취소", ja: "キャンセル", es: "Cancelar" },
  updateCodex2: {
    en: "Update Codex",
    ko: "Codex 업데이트",
    ja: "Codex を更新",
    es: "Actualizar Codex",
  },
} satisfies Messages;
