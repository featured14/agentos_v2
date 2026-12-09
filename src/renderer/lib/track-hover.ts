// macOS Chromium can send a spurious leave far outside the viewport after
// every real mouse move on a display above the primary display.
export function trackHover() {
  let hovered = new Set<Element>();
  let position: { x: number; y: number } | undefined;
  let frame: number | undefined;

  function update(next: Set<Element>) {
    for (const element of hovered) {
      if (!next.has(element)) element.removeAttribute("data-hover");
    }
    for (const element of next) {
      if (!hovered.has(element)) element.setAttribute("data-hover", "");
    }
    hovered = next;
  }

  const clear = () => {
    position = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    update(new Set());
  };
  const refresh = () => {
    if (!position) return;
    const { x, y } = position;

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
  const onMove = ({ clientX: x, clientY: y, pointerType }: PointerEvent) => {
    if (pointerType === "touch") return;
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight)
      return;
    position = { x, y };
    refresh();
  };
  // Content can move under a stationary pointer. Batch those hit tests per frame.
  const scheduleRefresh = () => {
    if (!position || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      refresh();
    });
  };
  const observer = new MutationObserver((records) => {
    // Ignore our own attribute writes so refreshing doesn't reschedule itself.
    if (records.some((record) => record.attributeName !== "data-hover"))
      scheduleRefresh();
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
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
  window.addEventListener("scroll", scheduleRefresh, {
    capture: true,
    passive: true,
  });
  window.addEventListener("wheel", scheduleRefresh, {
    capture: true,
    passive: true,
  });
  // Layout also moves when a CSS transition or animation finishes (e.g. the
  // sidebar width change on Cmd+B), which fires no mutation or scroll.
  document.addEventListener("transitionend", scheduleRefresh, true);
  document.addEventListener("animationend", scheduleRefresh, true);
  window.addEventListener("blur", clear);

  return () => {
    document.removeEventListener("pointermove", onMove, true);
    document.removeEventListener("mouseleave", onLeave);
    window.removeEventListener("scroll", scheduleRefresh, true);
    window.removeEventListener("wheel", scheduleRefresh, true);
    document.removeEventListener("transitionend", scheduleRefresh, true);
    document.removeEventListener("animationend", scheduleRefresh, true);
    window.removeEventListener("blur", clear);
    observer.disconnect();
    clear();
  };
}
