export const OPEN_SETTINGS_EVENT = "caffold:open-settings";

// A request to open Settings at one of its pages.
export interface OpenSettingsDetail {
  section: string;
}

declare global {
  interface HTMLElementEventMap {
    [OPEN_SETTINGS_EVENT]: CustomEvent<OpenSettingsDetail>;
  }
}
