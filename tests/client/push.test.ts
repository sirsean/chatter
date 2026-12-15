/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../client/src/api", async () => {
  const actual = await vi.importActual<typeof import("../../client/src/api")>("../../client/src/api");
  return {
    ...actual,
    api: {
      ...actual.api,
      vapidKey: vi.fn(),
      pushSubscribe: vi.fn(),
      pushSubscriptions: vi.fn(),
    },
  };
});

import { api } from "../../client/src/api";
import { enablePush, getPushStatus, registerServiceWorker } from "../../client/src/push";

function mockPushEnv(opts: {
  notification?: boolean;
  pushManager?: boolean;
  serviceWorker?: boolean;
  permission?: NotificationPermission;
  registration?: ServiceWorkerRegistration | null;
}) {
  const {
    notification = true,
    pushManager = true,
    serviceWorker = true,
    permission = "default",
    registration = null,
  } = opts;

  if (notification) {
    Object.defineProperty(window, "Notification", {
      configurable: true,
      writable: true,
      value: {
        permission,
        requestPermission: vi.fn(async () => permission),
      },
    });
  } else {
    // @ts-expect-error intentional delete for unsupported test
    delete window.Notification;
  }

  if (pushManager) {
    Object.defineProperty(window, "PushManager", {
      configurable: true,
      writable: true,
      value: function PushManager() {},
    });
  } else {
    // @ts-expect-error intentional delete
    delete window.PushManager;
  }

  if (serviceWorker) {
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      writable: true,
      value: {
        register: vi.fn(async () => registration),
        getRegistration: vi.fn(async () => registration),
      },
    });
  } else {
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      writable: true,
      value: undefined,
    });
  }
}

describe("getPushStatus", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns unsupported when APIs are missing", async () => {
    mockPushEnv({ notification: false });
    expect(await getPushStatus()).toEqual({ status: "unsupported" });
  });

  it("returns denied when permission is denied", async () => {
    mockPushEnv({ permission: "denied" });
    expect(await getPushStatus()).toEqual({ status: "denied" });
  });

  it("returns off when there is no subscription", async () => {
    mockPushEnv({
      permission: "granted",
      registration: {
        pushManager: {
          getSubscription: vi.fn(async () => null),
        },
      } as unknown as ServiceWorkerRegistration,
    });
    expect(await getPushStatus()).toEqual({ status: "off" });
  });

  it("checks the account and never silently re-enables a removed browser", async () => {
    mockPushEnv({
      permission: "granted",
      registration: {
        pushManager: {
          getSubscription: vi.fn(async () => ({ endpoint: "https://example" })),
        },
      } as unknown as ServiceWorkerRegistration,
    });
    const other = { id: "app", current: false, created_at: "2026-12-01T10:00:00Z" };
    const here = { ...other, id: "browser", current: true };
    vi.mocked(api.pushSubscriptions).mockResolvedValueOnce({ subscriptions: [other, here] });
    expect(await getPushStatus()).toEqual({ status: "on", subscriptions: [other, here] });
    expect(api.pushSubscriptions).toHaveBeenCalledWith("https://example");
    vi.mocked(api.pushSubscriptions).mockResolvedValueOnce({ subscriptions: [other] });
    expect(await getPushStatus()).toEqual({ status: "off" });
    expect(api.pushSubscribe).not.toHaveBeenCalled();
  });
});

describe("registerServiceWorker", () => {
  it("returns null when serviceWorker is unavailable", async () => {
    mockPushEnv({ serviceWorker: false });
    expect(await registerServiceWorker()).toBeNull();
  });

  it("returns null when registration throws", async () => {
    mockPushEnv({});
    (navigator.serviceWorker.register as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("fail"));
    expect(await registerServiceWorker()).toBeNull();
  });
});

describe("enablePush", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns denied when permission is denied", async () => {
    const reg = {
      pushManager: {
        getSubscription: vi.fn(),
        subscribe: vi.fn(),
      },
    } as unknown as ServiceWorkerRegistration;
    mockPushEnv({ permission: "denied", registration: reg });
    Object.assign(window.Notification, {
      permission: "denied",
      requestPermission: vi.fn(async () => "denied" as NotificationPermission),
    });

    expect(await enablePush()).toEqual({ status: "denied" });
    expect(api.vapidKey).not.toHaveBeenCalled();
  });

  it("subscribes and registers with the API when granted", async () => {
    const sub = {
      endpoint: "https://fcm.example/x",
      toJSON: () => ({ endpoint: "https://fcm.example/x", keys: { p256dh: "p", auth: "a" } }),
    };
    const reg = {
      pushManager: {
        getSubscription: vi.fn(async () => null),
        subscribe: vi.fn(async () => sub),
      },
    } as unknown as ServiceWorkerRegistration;

    mockPushEnv({ permission: "default", registration: reg });
    Object.assign(window.Notification, {
      permission: "default",
      requestPermission: vi.fn(async () => "granted" as NotificationPermission),
    });
    vi.mocked(api.vapidKey).mockResolvedValue({
      publicKey: "BPjbUbnReaJbKI4KldX9Qx2W6TWZ_-ksGVnS9wGSDPqmZOuVvBSpkIh9HvzeyqbM5ZQYWtkfnI4o5lQGWUftFwg",
    });
    vi.mocked(api.pushSubscribe).mockResolvedValue({ ok: true });

    const subscriptions = [{ id: "app", current: true, created_at: "2026-12-01T10:00:00Z" }];
    vi.mocked(api.pushSubscriptions).mockResolvedValueOnce({ subscriptions });
    expect(await enablePush()).toEqual({ status: "on", subscriptions });
    expect(reg.pushManager.subscribe).toHaveBeenCalled();
    expect(api.pushSubscribe).toHaveBeenCalledWith({
      endpoint: "https://fcm.example/x",
      keys: { p256dh: "p", auth: "a" },
    });
  });
});
