// Whether a one-line name is cut, and whether its first letter is still drawn
// inside its box. WebKit reports no width for a letter it cut.
export function clippedName(name) {
  return name.evaluate((element) => {
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    const letter = range.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return {
      cut: element.scrollWidth > element.clientWidth,
      startsInView: letter.width > 0 && letter.left >= box.left - 0.5 && letter.right <= box.right + 0.5,
    };
  });
}
