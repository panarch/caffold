import type { Messages } from "#app/localization.js";

export const copy = {
  continueWithAnotherAgent: {
    en: "Continue with another agent",
    ko: "다른 에이전트로 계속",
    ja: "別のエージェントに続行します",
    es: "Continuar con otro agente",
  },
  agentHandoffSetup: {
    en: "Agent handoff setup",
    ko: "에이전트 인계 준비",
    ja: "エージェントのハンドオフ設定",
    es: "Configuración de transferencia de agentes",
  },
  selectedModelReadsPreviousTaskSHistoryAndCurrent: {
    en: "The selected model reads the previous Task's history and current files, summarizes the situation, and waits for your next request. Only the selected model runs the preparation turn.",
    ko: "선택한 모델이 이전 작업의 기록과 현재 파일을 읽고 상황을 요약한 뒤 다음 요청을 기다립니다. 준비 턴은 선택한 모델만 실행합니다.",
    ja: "選択されたモデルは、前のタスクの履歴と現在のファイルを読み込み、状況を要約し、次のリクエストを待つ。選択されたモデルだけが準備ターンを実行します。",
    es: "El modelo seleccionado lee el historial y los archivos actuales de la tarea anterior, resume la situación y espera tu próxima solicitud. Solo ese modelo ejecuta el turno de preparación.",
  },
  workingDirectoryCwd: {
    en: "Working directory: {cwd}",
    ko: "작업 디렉터리: {cwd}",
    ja: "作業ディレクトリ：{cwd}",
    es: "Directorio de trabajo: {cwd}",
  },
  worktreeMovesNewTaskPreviousTaskRemainsAvailableFor: {
    en: "This worktree moves to the new Task. The previous Task remains available for reading its history.",
    ko: "이 워크트리는 새 작업으로 이동합니다. 기존 작업은 대화 기록을 읽을 수 있도록 유지됩니다.",
    ja: "このワークツリーは新しいタスクに移ります。前のタスクの履歴は引き続き閲覧できます。",
    es: "Esta carpeta de trabajo se mueve a la nueva tarea. La tarea anterior sigue disponible para leer su historial.",
  },
  newTaskUsesDirectoryPreviousTaskRemainsUsable: {
    en: "The new Task uses this directory. The previous Task remains usable.",
    ko: "새 작업은 이 디렉터리를 사용합니다. 기존 작업도 계속 사용할 수 있습니다.",
    ja: "新しいタスクはこのディレクトリを使用します。前のタスクは引き続き使用できます。",
    es: "La nueva tarea utiliza este directorio. La tarea anterior sigue siendo utilizable.",
  },
  openCreatedTask: {
    en: "Open created Task",
    ko: "생성한 작업 열기",
    ja: "作成されたタスクを開く",
    es: "Abrir la tarea creada",
  },
  cancel: { en: "Cancel", ko: "취소", ja: "キャンセル", es: "Cancelar" },
  continueWithSelectedAgent: {
    en: "Continue with selected agent",
    ko: "선택한 에이전트로 계속",
    ja: "選択したエージェントで継続する",
    es: "Continuar con el agente seleccionado",
  },
  preparing: {
    en: "Preparing...",
    ko: "준비 중…",
    ja: "準備中…",
    es: "Preparándose…",
  },
  openContinuedTask: {
    en: "Open continued Task",
    ko: "이어서 진행할 작업 열기",
    ja: "継続中のタスクを開く",
    es: "Abrir tarea continua",
  },
  taskWasCreatedButCouldNotBeOpenedRetry: {
    en: "The Task was created but could not be opened. Retry to open the same Task.",
    ko: "작업을 만들었으나 열지 못했습니다. 다시 시도하면 같은 작업을 엽니다.",
    ja: "タスクは作成されましたが、開くことができませんでした。同じタスクを開くためにもう一度お試しください。",
    es: "La tarea se creó pero no se pudo abrir. Intente nuevamente para abrir la misma tarea.",
  },
  creationResultUnknownCheckTaskListBeforeRetrying: {
    en: " The creation result is unknown. Check the Task list before retrying.",
    ko: " 생성 결과를 확인하지 못했습니다. 다시 시도하기 전에 작업 목록을 확인하세요.",
    ja: " 作成結果は不明です。再試行する前にタスク一覧を確認してください。",
    es: " Se desconoce el resultado de la creación. Revisa la lista de tareas antes de reintentar.",
  },
} satisfies Messages;
