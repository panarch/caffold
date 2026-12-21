import { message } from "#app/localization.js";
import { copy } from "./pwa-update-feedback.locale.js";
import type { PwaUpdateProgress } from "./pwa-update-lifecycle.js";

/** The prepared build's action and progress in the dialog and About. */
export function pwaUpdateFeedback(progress: PwaUpdateProgress) {
  switch (progress) {
    case "applying":
      return {
        label: message(copy.applying),
        icon: "RefreshCw",
        status: message(copy.applying),
        notice: message(copy.applyingNotice),
        busy: true,
      };
    case "delayed":
      return {
        label: message(copy.retry),
        icon: "RefreshCw",
        status: message(copy.delayed),
        notice: message(copy.delayedNotice),
        busy: false,
      };
    default:
      return {
        label: message(copy.reloadUpdate),
        icon: "CircleArrowUp",
        status: null,
        notice: null,
        busy: false,
      };
  }
}
