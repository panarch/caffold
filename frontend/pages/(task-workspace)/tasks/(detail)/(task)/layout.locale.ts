import type { Messages } from "#app/localization.js";

export const copy = {
  unavailableWhileTaskArchiving: {
    en: "Unavailable while the Task is archiving.",
    ko: "작업을 보관하는 동안에는 사용할 수 없습니다.",
    ja: "タスクがアーカイブされている間は使用できません。",
  },
  workspaceLiveUpdatesAreUnavailable: {
    en: "Workspace live updates are unavailable.",
    ko: "작업 공간의 실시간 업데이트를 사용할 수 없습니다.",
    ja: "ワークスペースのライブアップデートは利用できません。",
  },
  taskDetailsCouldNotFinishLoading: {
    en: "Task details could not finish loading.",
    ko: "작업 상세 정보를 끝까지 불러오지 못했습니다.",
    ja: "タスクの詳細の読み込みが完了できませんでした。",
  },
  taskDetailRecoveryFailed: {
    en: "Task detail recovery failed.",
    ko: "작업 상세 정보를 복구하지 못했습니다.",
    ja: "タスクの詳細復元に失敗しました。",
  },
  couldNotIdentifyTaskPrompt: {
    en: "Could not identify this task prompt.",
    ko: "이 작업의 프롬프트를 확인하지 못했습니다.",
    ja: "このタスクのプロンプトを特定できませんでした。",
  },
  promptBelongsTaskThatNoLongerSelected: {
    en: "This prompt belongs to a task that is no longer selected.",
    ko: "이 프롬프트는 현재 선택되지 않은 작업의 것입니다.",
    ja: "このプロンプトは、もう選択されていないタスクに属しています。",
  },
  caffoldServerUnavailableWaitForTaskReconnect: {
    en: "Caffold server is unavailable. Wait for the task to reconnect.",
    ko: "Caffold 서버에 연결할 수 없습니다. 작업이 다시 연결될 때까지 기다리세요.",
    ja: "Caffoldサーバーが利用できません。タスクを再接続するまでお待ちください。",
  },
  serverReturnedNoResultForStopRequest: {
    en: "The server returned no result for the Stop request.",
    ko: "서버가 중지 요청의 결과를 반환하지 않았습니다.",
    ja: "サーバーは停止リクエストに対して結果を返さなかった。",
  },
  taskCouldNotBeStopped: {
    en: "The Task could not be stopped.",
    ko: "작업을 중지하지 못했습니다.",
    ja: "タスクを停止することはできませんでした。",
  },
  taskCouldNotBeArchived: {
    en: "The Task could not be archived.",
    ko: "작업을 보관하지 못했습니다.",
    ja: "タスクをアーカイブすることができませんでした。",
  },
  loadingConversation: {
    en: "Loading conversation…",
    ko: "대화 불러오는 중…",
    ja: "会話の読み込み中…",
  },
} satisfies Messages;
