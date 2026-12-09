// macOS Chromium can send a spurious leave far outside the viewport after
// every real mouse move on a display above the primary display.
export function trackHover() {
  let hovered = new Set<Element>();

  function update(next: Set<Element>) {
    for (const element of hovered) {
      if (!next.has(element)) element.removeAttribute("data-hover");
    }
    for (const element of next) {
      if (!hovered.has(element)) element.setAttribute("data-hover", "");
    }
    hovered = next;
  }

  const clear = () => update(new Set());
  const onMove = ({ clientX: x, clientY: y, pointerType }: PointerEvent) => {
    if (pointerType === "touch") return;
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight)
      return;

    // Like :hover, match the hit element and its ancestors, not their siblings
    // or other descendants. Marking ancestors also supports group-hover.
    const next = new Set<Element>();
    for (
      let element = document.elementFromPoint(x, y);
      element;
      element = element.parentElement
    )
      next.add(element);
    update(next);
  };
  const onLeave = ({ clientX: x, clientY: y }: MouseEvent) => {
    const { innerWidth: width, innerHeight: height } = window;
    // Trust a leave only at the viewport edge (within one CSS pixel).
    if (
      x >= -1 &&
      x <= width + 1 &&
      y >= -1 &&
      y <= height + 1 &&
      (x <= 1 || x >= width - 1 || y <= 1 || y >= height - 1)
    )
      clear();
  };

  document.addEventListener("pointermove", onMove, {
    capture: true,
    passive: true,
  });
  document.addEventListener("mouseleave", onLeave);
  window.addEventListener("blur", clear);

  return () => {
    document.removeEventListener("pointermove", onMove, true);
    document.removeEventListener("mouseleave", onLeave);
    window.removeEventListener("blur", clear);
    clear();
  };
}
