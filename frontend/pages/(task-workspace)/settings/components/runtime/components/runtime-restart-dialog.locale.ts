import type { Messages } from "#app/localization.js";

export const copy = {
  restartAgentNameRuntime: {
    en: "Restart {agentName} runtime?",
    ko: "{agentName} 런타임을 재시작할까요?",
    ja: "{agentName} のランタイムを再起動しますか？",
    es: "¿Reiniciar el entorno de ejecución de {agentName}?",
    "zh-Hans": "重启{agentName}运行时？",
    "zh-Hant": "重新啟動{agentName}執行時？",
  },
  stopsAgentNameRunnerAndEndsEveryRunningAgentName2Turn: {
    en: "This stops the {agentName} runner and ends every running {agentName2} turn. Conversations resume from their files as their Tasks are opened.",
    ko: "{agentName} 실행기와 진행 중인 모든 {agentName2} 턴이 중지됩니다. 각 작업을 열면 저장된 파일에서 대화를 재개합니다.",
    ja: "これにより、{agentName}ランナーが停止し、すべての実行中の{agentName2}ターンが終了します。タスクが開くと、会話はファイルから再開されます。",
    es: "Esto detiene el ejecutor de {agentName} y termina los turnos de {agentName2} en ejecución. Las conversaciones se reanudan desde sus archivos al abrir las tareas.",
    "zh-Hans":
      "这会停止{agentName}运行程序，并结束每个{agentName2}运行周期。当他们的任务打开时，对话会从他们的文件中恢复。",
    "zh-Hant":
      "這會停止{agentName}執行器並結束每個{agentName2}執行器的轉彎。當任務被開啟時，對話會從其檔案中恢復。",
  },
  cancel: {
    en: "Cancel",
    ko: "취소",
    ja: "キャンセル",
    es: "Cancelar",
    "zh-Hans": "取消",
    "zh-Hant": "取消",
  },
  restartAgentName: {
    en: "Restart {agentName}",
    ko: "{agentName} 재시작",
    ja: "{agentName}を再起動する",
    es: "Reiniciar {agentName}",
    "zh-Hans": "重启{agentName}",
    "zh-Hant": "重新啟動{agentName}",
  },
} satisfies Messages;
