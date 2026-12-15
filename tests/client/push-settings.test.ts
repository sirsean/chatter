/** @vitest-environment happy-dom */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { PushSettings } from "../../client/src/components/PushSettings";
import { api } from "../../client/src/api";
import { getPushStatus } from "../../client/src/push";

vi.mock("../../client/src/push", () => ({ getPushStatus: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("protects the current registration and confirms removal of the other one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("confirm", confirm);
  const remove = vi.spyOn(api, "removePushSubscription").mockResolvedValue({ ok: true });
  const app = { id: "app", current: true, created_at: "2026-12-01T10:05:00Z" };
  const browser = { id: "browser", current: false, created_at: "2026-12-01T10:00:00Z" };
  vi.mocked(getPushStatus)
    .mockResolvedValueOnce({ status: "on", subscriptions: [browser, app] })
    .mockResolvedValueOnce({ status: "on", subscriptions: [app] });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(createElement(PushSettings)));
  expect(container.querySelector("summary")?.textContent).toContain("2 registrations");
  expect(container.querySelectorAll("button")).toHaveLength(1);
  const button = container.querySelector("button")!;
  await act(async () => button.click());
  expect(remove).not.toHaveBeenCalled();
  await act(async () => button.click());
  expect(remove).toHaveBeenCalledExactlyOnceWith("browser");
  expect(container.querySelector("summary")?.textContent).toContain("Here only");
  expect(container.querySelector("button")).toBeNull();
  act(() => root.unmount());
});
