import type { Messages } from "#app/localization.js";

export const copy = {
  unsupported: { en: "Unsupported", ko: "지원하지 않음" },
  browserDoesNotProvideRequiredNotificationServiceWorkerAnd: {
    en: "This browser does not provide the required Notification, Service Worker, and Push APIs.",
    ko: "이 브라우저는 알림에 필요한 Notification, Service Worker, Push API를 지원하지 않습니다.",
  },
  installCaffoldFirst: { en: "Install Caffold first", ko: "먼저 Caffold 설치" },
  onDeviceWebPushAvailableOnlyAfterCaffoldAdded: {
    en: "On this device, Web Push is available only after Caffold is added to the Home Screen.",
    ko: "이 기기에서는 Caffold를 홈 화면에 추가해야 웹 푸시를 사용할 수 있습니다.",
  },
  blockedByBrowser: { en: "Blocked by browser", ko: "브라우저에서 차단됨" },
  notificationPermissionDeniedReEnableItInBrowserOr: {
    en: "Notification permission is denied. Re-enable it in the browser or system settings.",
    ko: "알림 권한이 거부되었습니다. 브라우저 또는 시스템 설정에서 다시 허용하세요.",
  },
  permissionGrantedNotSubscribed: {
    en: "Permission granted, not subscribed",
    ko: "권한 허용됨 · 구독하지 않음",
  },
  browserHasPermissionButNoActiveCaffoldPushRegistration: {
    en: "This browser has permission but no active Caffold Push registration. Enable to create or repair one.",
    ko: "알림 권한이 있지만 활성 Caffold 푸시 등록이 없습니다. 알림을 켜면 등록을 만들거나 복구합니다.",
  },
  syncing: { en: "Syncing", ko: "동기화 중" },
  reconcilingBrowserWithCaffoldSStoredSubscriptionState: {
    en: "Reconciling this browser with Caffold’s stored subscription state.",
    ko: "이 브라우저의 구독 정보를 Caffold에 저장된 상태와 맞추고 있습니다.",
  },
  subscribed: { en: "Subscribed", ko: "구독 중" },
  browserWillReceiveNotificationsForTerminalTaskTurns: {
    en: "This browser will receive notifications for terminal task turns.",
    ko: "작업의 턴이 종료되면 이 브라우저가 알림을 받습니다.",
  },
  disabled: { en: "Disabled", ko: "꺼짐" },
  notificationsAreOffForBrowserInstallation: {
    en: "Notifications are off for this browser installation.",
    ko: "이 브라우저 설치에서는 알림이 꺼져 있습니다.",
  },
  staleServerRegistrationWasRemovedBecauseBrowserNoLonger: {
    en: "The stale server registration was removed because this browser no longer has its subscription.",
    ko: "이 브라우저의 구독이 사라져 오래된 서버 등록을 삭제했습니다.",
  },
  notificationStateCouldNotBeLoaded: {
    en: "Notification state could not be loaded.",
    ko: "알림 상태를 불러오지 못했습니다.",
  },
  noBrowsersAreCurrentlySubscribed: {
    en: "No browsers are currently subscribed.",
    ko: "현재 알림을 구독 중인 브라우저가 없습니다.",
  },
  receiveSystemNotificationWhenManagedTaskTurnCompletesFails: {
    en: "Receive a system notification when a managed task turn completes, fails, or is interrupted, and when a task waits for you to answer an approval.",
    ko: "관리 중인 작업의 턴이 완료·실패·중단되거나 작업에서 승인을 기다리면 시스템 알림을 받습니다.",
  },
  notificationsIncludeOnlyCurrentTaskNameWithTerminalStatus: {
    en: "Notifications include only the current task name with its terminal status or that an approval is required—never what was asked, prompts, generated content, repository paths, or working directories.",
    ko: "알림에는 현재 작업 이름과 종료 상태 또는 승인 필요 여부만 표시합니다. 질문, 프롬프트, 생성된 내용, 저장소 경로, 작업 디렉터리는 포함하지 않습니다.",
  },
  refresh: { en: "Refresh", ko: "새로고침" },
  enable: { en: "Enable", ko: "켜기" },
  disable: { en: "Disable", ko: "끄기" },
  subscribedBrowsers: { en: "Subscribed browsers", ko: "구독 중인 브라우저" },
  eachBrowserReceivesNotificationsIndependentlyShortIDsDistinguishSimilar: {
    en: "Each browser receives notifications independently. Short IDs distinguish similar devices.",
    ko: "브라우저마다 별도로 알림을 받습니다. 짧은 ID로 비슷한 기기를 구분할 수 있습니다.",
  },
  notificationSettings: { en: "Notification settings", ko: "알림 설정" },
  browser: { en: "This browser", ko: "이 브라우저" },
  oneBrowser: { en: "{count} browser", ko: "브라우저 {count}개" },
  browsers: { en: "{count} browsers", ko: "브라우저 {count}개" },
  recently: { en: "recently", ko: "최근" },
  updatedUpdated: { en: "Updated {updated}", ko: "{updated} 업데이트" },
  removeInstallationLabel: {
    en: "Remove {installationLabel}",
    ko: "{installationLabel} 제거",
  },
  remove: { en: "Remove", ko: "제거" },
  notificationsEnabledForBrowser: {
    en: "Notifications enabled for this browser.",
    ko: "이 브라우저의 알림을 켰습니다.",
  },
  notificationsCouldNotBeEnabled: {
    en: "Notifications could not be enabled.",
    ko: "알림을 켜지 못했습니다.",
  },
  notificationsAreDisabledOnServerBrowserWillRetryLocal: {
    en: "Notifications are disabled on the server. This browser will retry local cleanup when the setting is reopened.",
    ko: "서버에서 알림을 껐습니다. 설정을 다시 열면 이 브라우저에서 로컬 등록 정리를 다시 시도합니다.",
  },
  notificationsDisabledForBrowser: {
    en: "Notifications disabled for this browser.",
    ko: "이 브라우저의 알림을 껐습니다.",
  },
  notificationsCouldNotBeDisabled: {
    en: "Notifications could not be disabled.",
    ko: "알림을 끄지 못했습니다.",
  },
  browserInstallationRemoved: {
    en: "Browser installation removed.",
    ko: "브라우저 등록을 삭제했습니다.",
  },
  browserInstallationCouldNotBeRemoved: {
    en: "Browser installation could not be removed.",
    ko: "브라우저 등록을 삭제하지 못했습니다.",
  },
} satisfies Messages;
