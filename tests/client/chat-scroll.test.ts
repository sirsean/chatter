/** @vitest-environment happy-dom */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useChatScroll } from "../../client/src/hooks/useChatScroll";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("follows late media at the bottom and preserves the visible row when reading history", () => {
  let resize!: () => void;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });

  function Chat() {
    const { viewportRef, listRef, onScroll } = useChatScroll();
    return createElement("div", { ref: viewportRef, onScroll },
      createElement("div", { ref: listRef }, createElement("div"), createElement("div")),
    );
  }

  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(createElement(Chat)));
  const viewport = container.firstElementChild as HTMLElement;
  const row = viewport.firstElementChild!.lastElementChild!;
  // Model browser scroll clamping and row layout, which happy-dom doesn't compute.
  let height = 1200;
  let top = 0;
  let rowTop = 200;
  Object.defineProperties(viewport, {
    clientHeight: { value: 400 },
    scrollHeight: { get: () => height },
    scrollTop: { get: () => top, set: (y: number) => { top = Math.min(y, height - 400); } },
  });
  Object.defineProperty(row, "offsetTop", { get: () => rowTop });

  resize();
  expect(top).toBe(800);
  height += 300;
  resize();
  expect(top).toBe(1100);

  viewport.scrollTop = 250;
  viewport.dispatchEvent(new Event("scroll"));
  // A page and then a late image grow above the visible row.
  for (const delta of [1800, 350]) {
    height += delta;
    rowTop += delta;
    resize();
    expect(top - rowTop).toBe(50);
  }
  height += 100;
  resize();
  expect(top - rowTop).toBe(50);

  viewport.scrollTop = height;
  viewport.dispatchEvent(new Event("scroll"));
  height += 200;
  resize();
  expect(top).toBe(height - 400);
  act(() => root.unmount());
});
