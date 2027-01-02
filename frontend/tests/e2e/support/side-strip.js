// The two screens where an iPhone Duo keeps a strip at the right for its clock
// and camera, and the home bar's room below.
export const SIDE_STRIP_WIDTH = 84;
export const SIDE_STRIP_SCREENS = {
  folded: { width: 466, height: 678 },
  opened: { width: 951, height: 669 },
};

export async function showSideStrip(page, screen) {
  await page.setViewportSize(SIDE_STRIP_SCREENS[screen]);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", {
    insets: { right: SIDE_STRIP_WIDTH, bottom: 34 },
  });
  return SIDE_STRIP_SCREENS[screen].width - SIDE_STRIP_WIDTH;
}
