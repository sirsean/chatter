import { useCallback, useLayoutEffect, useRef } from "react";

type Anchor = { row: HTMLElement; top: number };

export function useChatScroll() {
  const viewportRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // A null anchor follows the bottom, including while media is decoding.
  const anchor = useRef<Anchor | null>(null);

  const restorePosition = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const saved = anchor.current;
    if (!saved) {
      viewport.scrollTop = viewport.scrollHeight;
    } else {
      const top = saved.row.offsetTop;
      if (top !== saved.top) viewport.scrollTop += top - saved.top;
      saved.top = top;
    }
  }, []);

  function onScroll() {
    const viewport = viewportRef.current!;
    const rows = listRef.current!.children;
    if (!rows.length || viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 4) {
      anchor.current = null;
      return;
    }

    // Find the row crossing the top edge without scanning the entire history.
    let low = 0;
    let high = rows.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if ((rows[mid] as HTMLElement).offsetTop <= viewport.scrollTop) low = mid;
      else high = mid - 1;
    }
    const row = rows[low] as HTMLElement;
    anchor.current = { row, top: row.offsetTop };
  }

  useLayoutEffect(() => {
    const observer = new ResizeObserver(restorePosition);
    observer.observe(viewportRef.current!);
    observer.observe(listRef.current!);
    return () => observer.disconnect();
  }, [restorePosition]);

  function scrollToLatest() {
    anchor.current = null;
    restorePosition();
  }

  return { viewportRef, listRef, onScroll, scrollToLatest, restorePosition };
}
