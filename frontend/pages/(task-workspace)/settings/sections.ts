import { message } from "#app/localization.js";
import { copy } from "./sections.locale.js";

export function settingsSectionTitle(section: string) {
  return message(
    Object.hasOwn(copy, section)
      ? copy[section as keyof typeof copy]
      : copy.settings,
  );
}
