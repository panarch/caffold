import type { Messages } from "#app/localization.js";

export const copy = {
  restartCodexRuntime: {
    en: "Restart Codex runtime?",
    ko: "Codex 런타임을 재시작할까요?",
    ja: "Codex のランタイムを再起動しますか？",
    es: "¿Reiniciar el entorno de ejecución de Codex?",
    "zh-Hans": "重启Codex运行时？",
    "zh-Hant": "重新啟動Codex執行時？",
  },
  waitForRunningTasksAndTestsFinishRestartsShared: {
    en: "Wait for running Tasks and tests to finish. This restarts the shared Codex runtime Caffold is connected to and may interrupt active work here or in other connected Codex clients.",
    ko: "실행 중인 작업과 테스트가 끝날 때까지 기다리세요. Caffold에 연결된 공유 Codex 런타임을 재시작하면 이곳이나 다른 Codex 클라이언트의 작업이 중단될 수 있습니다.",
    ja: "実行中のタスクとテストが終了するまで待ちます。これにより、共有されているCodexランタイムCaffoldが再起動され、ここに接続されているアクティブな作業または他の接続されているCodexクライアントで中断される可能性があります。",
    es: "Espere a que se finalicen las tareas y pruebas en ejecución. Esto reinicia el entorno de ejecución compartido Codex a lo que está conectado Caffold y puede interrumpir el trabajo activo aquí o en otros clientes Codex conectados.",
    "zh-Hans":
      "等待运行任务和测试完成。这会重启连接的共享Codex运行时Caffold，并可能会中断此处或其他连接的Codex客户端的活跃工作。",
    "zh-Hant":
      "等待執行任務和測試完成。這會重新啟動連線到的共享Codex執行時Caffold，並可能中斷此處或其他連線的Codex客戶端的活動工作。",
  },
  cancel: {
    en: "Cancel",
    ko: "취소",
    ja: "キャンセル",
    es: "Cancelar",
    "zh-Hans": "取消",
    "zh-Hant": "取消",
  },
  restartCodex: {
    en: "Restart Codex",
    ko: "Codex 재시작",
    ja: "Codexを再起動する",
    es: "Reiniciar Codex",
    "zh-Hans": "重启Codex",
    "zh-Hant": "重新啟動Codex",
  },
} satisfies Messages;
