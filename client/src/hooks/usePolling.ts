import { useEffect, useRef } from "react";

/** Poll `fn` on an interval while the page is visible. */
export function usePolling(fn: () => void | Promise<void>, intervalMs: number, enabled = true) {
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    if (!enabled) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const tick = async () => {
      if (cancelled) return;
      if (document.visibilityState === "visible") {
        try {
          await fnRef.current();
        } catch {
          /* swallow poll errors */
        }
      }
      if (!cancelled) timer = setTimeout(tick, intervalMs);
    };

    tick();

    const onVis = () => {
      if (document.visibilityState === "visible") {
        void fnRef.current();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("online", onVis);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("online", onVis);
    };
  }, [intervalMs, enabled]);
}
