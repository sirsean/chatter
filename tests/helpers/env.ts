import type { Env, PushJob } from "../../worker/src/types";
import { createTestDb } from "./sqlite-d1";

/** Deterministic test VAPID keys (not used in production). */
export const TEST_VAPID = {
  publicKey: "BPjbUbnReaJbKI4KldX9Qx2W6TWZ_-ksGVnS9wGSDPqmZOuVvBSpkIh9HvzeyqbM5ZQYWtkfnI4o5lQGWUftFwg",
  privateKey: "test-private-key-not-used-when-mocked",
  subject: "mailto:test@example.com",
};

type StoredObject = {
  body: ArrayBuffer;
  httpMetadata?: { contentType?: string };
};

export function createMockR2() {
  const objects = new Map<string, StoredObject>();
  const bucket = {
    async put(key: string, value: ArrayBuffer | ArrayBufferView | string | Blob | ReadableStream, options?: R2PutOptions) {
      let body: ArrayBuffer;
      if (typeof value === "string") {
        body = new TextEncoder().encode(value).buffer as ArrayBuffer;
      } else if (value instanceof Blob) {
        body = await value.arrayBuffer();
      } else if (ArrayBuffer.isView(value)) {
        body = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
      } else if (value instanceof ArrayBuffer) {
        body = value;
      } else {
        // ReadableStream — not needed in tests
        body = new ArrayBuffer(0);
      }
      objects.set(key, {
        body,
        httpMetadata: options?.httpMetadata as { contentType?: string } | undefined,
      });
      return {} as R2Object;
    },
    async get(key: string) {
      const obj = objects.get(key);
      if (!obj) return null;
      return {
        body: obj.body,
        httpMetadata: obj.httpMetadata,
      } as unknown as R2ObjectBody;
    },
    async head(key: string) {
      return objects.has(key) ? ({} as R2Object) : null;
    },
    async delete(key: string) { objects.delete(key); },
    async list() {
      return { objects: [], truncated: false };
    },
  } as unknown as R2Bucket;

  return { bucket, objects };
}

export function createMockQueue(opts?: { failSend?: boolean }) {
  const sent: PushJob[] = [];
  const queue = {
    send: async (body: PushJob) => {
      if (opts?.failSend) throw new Error("queue unavailable");
      sent.push(body);
    },
    sendBatch: async () => {},
  } as unknown as Queue<PushJob>;
  return { queue, sent };
}

export type TestEnv = Env & {
  _sent: PushJob[];
  _media: Map<string, StoredObject>;
};

export function createTestEnv(overrides: Partial<Env> = {}, queueOpts?: { failSend?: boolean }): TestEnv {
  const { queue, sent } = createMockQueue(queueOpts);
  const { bucket, objects } = createMockR2();
  return {
    DB: createTestDb(),
    MEDIA: bucket,
    ASSETS: {
      fetch: async () => new Response("asset", { status: 200 }),
    } as Fetcher,
    PUSH_QUEUE: queue,
    APP_NAME: "Chatter",
    VAPID_PUBLIC_KEY: TEST_VAPID.publicKey,
    VAPID_PRIVATE_KEY: TEST_VAPID.privateKey,
    VAPID_SUBJECT: TEST_VAPID.subject,
    ADMIN_USERNAME: "admin",
    ...overrides,
    _sent: sent,
    _media: objects,
  };
}
