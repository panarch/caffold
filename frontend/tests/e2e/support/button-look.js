// What a button draws: its edge, corners, fill, text size, and height floor.
export function buttonLook(button) {
  return button.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      border: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
      radius: style.borderTopLeftRadius,
      background: style.backgroundColor,
      size: style.fontSize,
      height: style.minHeight,
    };
  });
}

// The same values for the shared bordered button in component-styles/secondary-button.css.
export function secondaryButtonLook(page) {
  return page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.cssText = [
      "border-top: 1px solid var(--border)",
      "border-radius: 5px",
      "background-color: var(--surface)",
      "font-size: var(--interface-meta-font-size)",
      "min-height: var(--interface-control-visual-size)",
    ].join(";");
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const look = {
      border: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
      radius: style.borderTopLeftRadius,
      background: style.backgroundColor,
      size: style.fontSize,
      height: style.minHeight,
    };
    probe.remove();
    return look;
  });
}
