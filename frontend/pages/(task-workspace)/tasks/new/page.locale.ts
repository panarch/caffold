import type { Messages } from "#app/localization.js";

export const copy = {
  startWithSetupOnlyRequestWhenYouWantTask: {
    en: "Start with a setup-only request when you want this task separated from your main checkout. By default, Caffold prepares a clean worktree and leaves staged, unstaged, and untracked changes in your current checkout. The same setup request also works in an existing task.",
    ko: "현재 체크아웃에서 작업을 분리하려면 먼저 작업 공간 준비를 요청하세요. 기본적으로 Caffold는 깨끗한 워크트리를 만들고 스테이징된 변경, 스테이징되지 않은 변경, 추적되지 않은 파일은 현재 체크아웃에 둡니다. 기존 작업에서도 같은 방식으로 요청할 수 있습니다.",
    ja: "メインのチェックアウトと分けて作業するには、まず作業場所の準備だけを依頼します。Caffold は通常、変更のないワークツリーを作り、ステージ済み・未ステージの変更と未追跡ファイルを現在のチェックアウトに残します。既存のタスクでも同じように依頼できます。",
    es: "Comience con una solicitud solo de configuración cuando desee que esta tarea esté separada de su compra principal. Por defecto, Caffold prepara un árbol de trabajo limpio y deja cambios en fase, fuera de fase y sin rastrear en su compra actual. La misma solicitud de configuración también funciona en una tarea existente.",
    "zh-Hans":
      "如果想在独立的工作树中处理任务，可以先只请求准备工作树。Caffold 默认会创建一个干净的工作树，当前检出目录中的暂存、未暂存和未跟踪的更改会保留在原处。现有任务也可以使用同样的请求。",
    "zh-Hant":
      "如果想在獨立的工作樹中處理任務，可以先只要求準備工作樹。Caffold 預設會建立乾淨的工作樹，並將目前目錄中已暫存、未暫存和未追蹤的變更留在原處。現有任務也可以使用相同的要求。",
  },
  moveTaskIntoOwnWorktree: {
    en: "Move this task into its own worktree.",
    ko: "이 작업을 별도 워크트리로 옮겨 줘.",
    ja: "このタスクを専用のワークツリーに移して。",
    es: "Mueve esta tarea a su propio árbol de trabajo.",
    "zh-Hans": "将此任务移到独立的工作树。",
    "zh-Hant": "將此任務移到獨立的工作樹。",
  },
  needCurrentChangesTooSayMoveTaskAndMy: {
    en: "Need the current changes too? Say “Move this task and my current changes into an isolated worktree.”",
    ko: "현재 변경 사항도 필요하다면 “이 작업과 현재 변경 사항을 격리된 워크트리로 옮겨 줘”라고 요청하세요.",
    ja: "現在の変更も持っていく場合は「このタスクと今の変更を別のワークツリーに移して。」と依頼してください。",
    es: '¿También necesitas los cambios actuales? Diga "Mueve esta tarea y mis cambios actuales a un árbol de trabajo aislado".',
    "zh-Hans":
      "也需要当前的更改吗？说“将这个任务和我的当前更改移到一个孤立的工作树中。”",
    "zh-Hant":
      "也需要當前的更改嗎？說「將此任務和我的當前更改移到一個孤立的工作樹中。」",
  },
  newTask: {
    en: "New Task",
    ko: "새 작업",
    ja: "新規タスク",
    es: "Nueva tarea",
    "zh-Hans": "新建任务",
    "zh-Hant": "新增任務",
  },
  workInIsolatedWorktree: {
    en: "Work in an isolated worktree",
    ko: "격리된 워크트리에서 작업",
    ja: "別のワークツリーで作業",
    es: "Trabajar en un árbol de trabajo aislado",
    "zh-Hans": "在孤立的工作树工作",
    "zh-Hant": "在一個孤立的工作樹工作",
  },
  prepareWorkspace: {
    en: "Prepare the workspace",
    ko: "작업 공간 준비",
    ja: "作業スペースを準備する",
    es: "Preparar el espacio de trabajo",
    "zh-Hans": "准备工作区",
    "zh-Hant": "準備工作區",
  },
  exampleReviewRequest: {
    en: "Now review PR #123.",
    ko: "이제 PR #123을 리뷰해 줘.",
    ja: "次に PR #123 をレビューして。",
    es: "Ahora revise la PR #123.",
    "zh-Hans": "现在回顾 PR #123。",
    "zh-Hant": "現在回顧PR #123。",
  },
  continueInWorktree: {
    en: "Continue in the worktree",
    ko: "워크트리에서 계속",
    ja: "ワークツリーで作業を続ける",
    es: "Continuar en el árbol de trabajo",
    "zh-Hans": "继续在工作树中",
    "zh-Hant": "繼續在工作樹中",
  },
} satisfies Messages;
