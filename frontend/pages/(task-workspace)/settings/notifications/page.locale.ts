import type { Messages } from "#app/localization.js";

export const copy = {
  unsupported: { en: "Unsupported", ko: "지원하지 않음", ja: "支えがない" },
  browserDoesNotProvideRequiredNotificationServiceWorkerAnd: {
    en: "This browser does not provide the required Notification, Service Worker, and Push APIs.",
    ko: "이 브라우저는 알림에 필요한 Notification, Service Worker, Push API를 지원하지 않습니다.",
    ja: "このブラウザでは、必要な通知、サービスワーカー、およびプッシュAPIが提供されていません。",
  },
  installCaffoldFirst: {
    en: "Install Caffold first",
    ko: "먼저 Caffold 설치",
    ja: "まずCaffoldをインストールしてください",
  },
  onDeviceWebPushAvailableOnlyAfterCaffoldAdded: {
    en: "On this device, Web Push is available only after Caffold is added to the Home Screen.",
    ko: "이 기기에서는 Caffold를 홈 화면에 추가해야 웹 푸시를 사용할 수 있습니다.",
    ja: "このデバイスでは、Web Push は、Caffold がホーム画面に追加された後のみ使用できます。",
  },
  blockedByBrowser: {
    en: "Blocked by browser",
    ko: "브라우저에서 차단됨",
    ja: "ブラウザによってブロックされました",
  },
  notificationPermissionDeniedReEnableItInBrowserOr: {
    en: "Notification permission is denied. Re-enable it in the browser or system settings.",
    ko: "알림 권한이 거부되었습니다. 브라우저 또는 시스템 설정에서 다시 허용하세요.",
    ja: "通知の許可が拒否されています。ブラウザまたはシステム設定で再度有効にしてください。",
  },
  permissionGrantedNotSubscribed: {
    en: "Permission granted, not subscribed",
    ko: "권한 허용됨 · 구독하지 않음",
    ja: "通知を許可済み · 登録なし",
  },
  browserHasPermissionButNoActiveCaffoldPushRegistration: {
    en: "This browser has permission but no active Caffold Push registration. Enable to create or repair one.",
    ko: "알림 권한이 있지만 활성 Caffold 푸시 등록이 없습니다. 알림을 켜면 등록을 만들거나 복구합니다.",
    ja: "このブラウザーには通知の権限がありますが、有効な Caffold プッシュ通知の登録がありません。有効化すると登録または修復できます。",
  },
  syncing: { en: "Syncing", ko: "동기화 중", ja: "同期" },
  reconcilingBrowserWithCaffoldSStoredSubscriptionState: {
    en: "Reconciling this browser with Caffold’s stored subscription state.",
    ko: "이 브라우저의 구독 정보를 Caffold에 저장된 상태와 맞추고 있습니다.",
    ja: "このブラウザーの登録状態を Caffold に保存された状態と同期しています。",
  },
  subscribed: { en: "Subscribed", ko: "구독 중", ja: "登録済み" },
  browserWillReceiveNotificationsForTerminalTaskTurns: {
    en: "This browser will receive notifications for terminal task turns.",
    ko: "작업의 턴이 종료되면 이 브라우저가 알림을 받습니다.",
    ja: "タスクのターンが終了すると、このブラウザーに通知が届きます。",
  },
  disabled: { en: "Disabled", ko: "꺼짐", ja: "無効" },
  notificationsAreOffForBrowserInstallation: {
    en: "Notifications are off for this browser installation.",
    ko: "이 브라우저 설치에서는 알림이 꺼져 있습니다.",
    ja: "このブラウザのインストールでは通知がオフになっています。",
  },
  staleServerRegistrationWasRemovedBecauseBrowserNoLonger: {
    en: "The stale server registration was removed because this browser no longer has its subscription.",
    ko: "이 브라우저의 구독이 사라져 오래된 서버 등록을 삭제했습니다.",
    ja: "このブラウザーの通知登録がなくなったため、古い登録をサーバーから削除しました。",
  },
  notificationStateCouldNotBeLoaded: {
    en: "Notification state could not be loaded.",
    ko: "알림 상태를 불러오지 못했습니다.",
    ja: "通知状態を読み込めませんでした。",
  },
  noBrowsersAreCurrentlySubscribed: {
    en: "No browsers are currently subscribed.",
    ko: "현재 알림을 구독 중인 브라우저가 없습니다.",
    ja: "通知を受け取るブラウザーは登録されていません。",
  },
  receiveSystemNotificationWhenManagedTaskTurnCompletesFails: {
    en: "Receive a system notification when a managed task turn completes, fails, or is interrupted, and when a task waits for you to answer an approval.",
    ko: "관리 중인 작업의 턴이 완료·실패·중단되거나 작업에서 승인을 기다리면 시스템 알림을 받습니다.",
    ja: "管理対象タスクのターンが完了、失敗、中断したときや、タスクが承認を待っているときにシステム通知を受け取れます。",
  },
  notificationsIncludeOnlyCurrentTaskNameWithTerminalStatus: {
    en: "Notifications include only the current task name with its terminal status or that an approval is required—never what was asked, prompts, generated content, repository paths, or working directories.",
    ko: "알림에는 현재 작업 이름과 종료 상태 또는 승인 필요 여부만 표시합니다. 질문, 프롬프트, 생성된 내용, 저장소 경로, 작업 디렉터리는 포함하지 않습니다.",
    ja: "通知には現在のタスク名と完了・失敗・中断の結果、または承認待ちの状態だけが表示されます。プロンプト、生成内容、リポジトリのパスや作業ディレクトリは含まれません。",
  },
  refresh: { en: "Refresh", ko: "새로고침", ja: "更新" },
  enable: { en: "Enable", ko: "켜기", ja: "有効化" },
  disable: { en: "Disable", ko: "끄기", ja: "無効化" },
  subscribedBrowsers: {
    en: "Subscribed browsers",
    ko: "구독 중인 브라우저",
    ja: "通知を受け取るブラウザー",
  },
  eachBrowserReceivesNotificationsIndependentlyShortIDsDistinguishSimilar: {
    en: "Each browser receives notifications independently. Short IDs distinguish similar devices.",
    ko: "브라우저마다 별도로 알림을 받습니다. 짧은 ID로 비슷한 기기를 구분할 수 있습니다.",
    ja: "各ブラウザは独立して通知を受け取ります。短いIDsは類似したデバイスを区別します。",
  },
  notificationSettings: {
    en: "Notification settings",
    ko: "알림 설정",
    ja: "通知設定",
  },
  browser: { en: "This browser", ko: "이 브라우저", ja: "このブラウザ" },
  oneBrowser: {
    en: "{count} browser",
    ko: "브라우저 {count}개",
    ja: "{count}ブラウザ",
  },
  browsers: {
    en: "{count} browsers",
    ko: "브라우저 {count}개",
    ja: "{count}ブラウザ",
  },
  recently: { en: "recently", ko: "최근", ja: "最近" },
  updatedUpdated: {
    en: "Updated {updated}",
    ko: "{updated} 업데이트",
    ja: "更新された{updated}",
  },
  removeInstallationLabel: {
    en: "Remove {installationLabel}",
    ko: "{installationLabel} 제거",
    ja: "{installationLabel}を削除する",
  },
  remove: { en: "Remove", ko: "제거", ja: "削除" },
  notificationsEnabledForBrowser: {
    en: "Notifications enabled for this browser.",
    ko: "이 브라우저의 알림을 켰습니다.",
    ja: "このブラウザでは通知が有効になっています。",
  },
  notificationsCouldNotBeEnabled: {
    en: "Notifications could not be enabled.",
    ko: "알림을 켜지 못했습니다.",
    ja: "通知を有効にすることはできません。",
  },
  notificationsAreDisabledOnServerBrowserWillRetryLocal: {
    en: "Notifications are disabled on the server. This browser will retry local cleanup when the setting is reopened.",
    ko: "서버에서 알림을 껐습니다. 설정을 다시 열면 이 브라우저에서 로컬 등록 정리를 다시 시도합니다.",
    ja: "サーバー側の通知は無効です。この設定を開き直すと、ブラウザーでの削除を再試行します。",
  },
  notificationsDisabledForBrowser: {
    en: "Notifications disabled for this browser.",
    ko: "이 브라우저의 알림을 껐습니다.",
    ja: "このブラウザでは通知がオフになっています。",
  },
  notificationsCouldNotBeDisabled: {
    en: "Notifications could not be disabled.",
    ko: "알림을 끄지 못했습니다.",
    ja: "通知を無効にすることができませんでした。",
  },
  browserInstallationRemoved: {
    en: "Browser installation removed.",
    ko: "브라우저 등록을 삭제했습니다.",
    ja: "ブラウザのインストールが削除されました。",
  },
  browserInstallationCouldNotBeRemoved: {
    en: "Browser installation could not be removed.",
    ko: "브라우저 등록을 삭제하지 못했습니다.",
    ja: "ブラウザのインストールを削除できませんでした。",
  },
} satisfies Messages;
