// A form dialog by its title, as `getByRole("dialog", options)` finds the
// native dialog: the host that holds its description, fields, and buttons,
// which their slots draw inside the dialog. It is visible while the dialog is
// open.
export function formDialog(page, options = {}) {
  return page
    .locator("caffold-form-dialog")
    .filter({ has: page.getByRole("heading", { level: 2, ...options }) });
}

// The native dialog a form dialog host draws, for what only the window has:
// its box, its `open` state, and its ARIA attributes.
export function formDialogWindow(host) {
  return host.locator('dialog[aria-labelledby="form-dialog-heading"]');
}
