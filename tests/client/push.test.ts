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
    expect(await getPushStatus()).toBe("unsupported");
  });

  it("returns denied when permission is denied", async () => {
    mockPushEnv({ permission: "denied" });
    expect(await getPushStatus()).toBe("denied");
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
    expect(await getPushStatus()).toBe("off");
  });

  it("returns on when a subscription exists", async () => {
    mockPushEnv({
      permission: "granted",
      registration: {
        pushManager: {
          getSubscription: vi.fn(async () => ({ endpoint: "https://example" })),
        },
      } as unknown as ServiceWorkerRegistration,
    });
    expect(await getPushStatus()).toBe("on");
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

    expect(await enablePush()).toBe("denied");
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

    expect(await enablePush()).toBe("on");
    expect(reg.pushManager.subscribe).toHaveBeenCalled();
    expect(api.pushSubscribe).toHaveBeenCalledWith({
      endpoint: "https://fcm.example/x",
      keys: { p256dh: "p", auth: "a" },
    });
  });
});
