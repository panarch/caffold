import type { Messages } from "#app/localization.js";

export const copy = {
  runningTasksKeepGoingWhileCaffoldRestartsClaudeSessions: {
    en: "Running Tasks keep going while Caffold restarts. Claude sessions stop if it takes more than 10 minutes. Open terminals close.",
    ko: "Caffold를 재시작해도 실행 중인 작업은 계속됩니다. 10분이 넘으면 Claude 세션은 중지되며 열려 있는 터미널은 닫힙니다.",
    ja: "Caffoldが再起動する間、実行中のタスクは継続されます。10分以上かかると、Claudeセッションは停止します。ターミナルを開くと、ターミナルは閉じられます。",
    es: "Las tareas en ejecución continúan mientras Caffold se reinicia. Las sesiones de Claude se detienen si tardan más de 10 minutos. Los terminales abiertos se cierran.",
  },
  letAgentRecoverCaffoldEvenIfRestoreFailsChoose: {
    en: "To let the agent recover Caffold even if the restore fails, choose the mode that allows everything (Full access or Allow all). Other modes can stop at the update command, and no one can answer approvals while Caffold restarts, including Caffold decides.",
    ko: "복구가 실패해도 에이전트가 Caffold를 복구할 수 있도록 모든 작업을 허용하는 모드(전체 접근 또는 모두 허용)를 선택하세요. 다른 모드에서는 업데이트 명령에서 작업이 멈출 수 있습니다. Caffold를 재시작하는 동안에는 ‘Caffold가 결정’을 포함해 누구도 승인에 응답할 수 없습니다.",
    ja: "復元に失敗してもエージェントが Caffold を復旧できるように、「フルアクセス」または「すべて許可」を選んでください。他のモードでは、更新コマンドが承認待ちで止まることがあります。Caffold の再起動中は「Caffold が判断」も含め、承認には応答できません。",
    es: "Elige «Acceso completo» o «Permitir todo» para que el agente pueda recuperar Caffold si falla la restauración. Los demás modos pueden detenerse en el comando de actualización y, mientras Caffold se reinicia, las solicitudes de aprobación quedan sin respuesta incluso con «Caffold decide».",
  },
  agentRunsUpdateInNewTaskIfDoesNot: {
    en: "An agent runs the update in a new Task. If {to} does not start, the previous version is restored.",
    ko: "에이전트가 새 작업에서 업데이트합니다. {to} 버전이 시작되지 않으면 이전 버전으로 복구합니다.",
    ja: "新規タスクでエージェントが更新を実行します。{to} が起動しない場合は、以前のバージョンに戻ります。",
    es: "Un agente ejecuta la actualización en una nueva tarea. Si {to} no se inicia, se restaura la versión anterior.",
  },
  updateCaffold: {
    en: "Update Caffold to {to}",
    ko: "Caffold를 {to} 버전으로 업데이트",
    ja: "Caffoldを{to}に更新する",
    es: "Actualizar Caffold a {to}",
  },
  caffoldUpdate: {
    en: "Caffold update",
    ko: "Caffold 업데이트",
    ja: "Caffoldアップデート",
    es: "Actualización de Caffold",
  },
  cancel: { en: "Cancel", ko: "취소", ja: "キャンセル", es: "Cancelar" },
  startUpdate: {
    en: "Start Update",
    ko: "업데이트 시작",
    ja: "更新を開始する",
    es: "Iniciar actualización",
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
} satisfies Messages;
