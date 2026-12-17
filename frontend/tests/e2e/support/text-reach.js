// Where a control shows its text and icons, how far its box reaches past them
// on the left and right, and the `--interface-space-3` reach a text control in
// the conversation keeps on both sides.
export function textReach(control) {
  return control.evaluate((element) => {
    const contents = document.createRange();
    contents.selectNodeContents(element);
    const shown = [...contents.getClientRects()].filter(
      (rect) => rect.width > 1 && rect.height > 1,
    );
    const shownLeft = Math.min(...shown.map((rect) => rect.left));
    const shownRight = Math.max(...shown.map((rect) => rect.right));
    const box = element.getBoundingClientRect();

    const probe = document.createElement("div");
    probe.style.width = "var(--interface-space-3)";
    document.body.append(probe);
    const reach = probe.getBoundingClientRect().width;
    probe.remove();

    return {
      shownLeft,
      shownRight,
      left: shownLeft - box.left,
      right: box.right - shownRight,
      reach,
    };
  });
}
