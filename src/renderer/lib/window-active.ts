import { useEffect, useState } from "react";

/** Whether the app window is focused and visible (not in another app). */
export const windowActive = () =>
  document.visibilityState === "visible" && document.hasFocus();

/** Tracks windowActive() through focus, blur and visibility changes. */
export function useWindowActive() {
  const [active, setActive] = useState(windowActive);
  useEffect(() => {
    const update = () => setActive(windowActive());
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return active;
}
