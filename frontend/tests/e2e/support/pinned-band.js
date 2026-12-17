// Where a pinned band sits against its popover's inner top, and whether the
// band, not what scrolls under it, is hit at the popover's top edge and at
// the band's bottom edge.
export function pinnedBand(band) {
  return band.evaluate((element) => {
    const popover = element.closest("[popover]");
    const inner = popover.getBoundingClientRect().top + popover.clientTop;
    const { left, top, bottom } = element.getBoundingClientRect();
    const root = popover.getRootNode();
    return {
      top: top - inner,
      bottom: bottom - inner,
      covers: [inner + 1, bottom - 1].every((y) =>
        element.contains(root.elementFromPoint(left + 2, y)),
      ),
    };
  });
}
