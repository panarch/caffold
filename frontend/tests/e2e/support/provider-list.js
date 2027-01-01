// One provider's row on a Settings page that lists them.
export function providerRow(settingsPage, provider) {
  return settingsPage.locator(
    `caffold-settings-provider-list .row[data-provider="${provider}"]`,
  );
}

export function providerStatus(settingsPage, provider) {
  return providerRow(settingsPage, provider).locator(".status");
}
