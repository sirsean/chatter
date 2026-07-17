import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: false,
    include: ["tests/**/*.test.ts"],
    environment: "node",
    coverage: {
      include: ["worker/src/**/*.ts", "client/src/api.ts", "client/src/push.ts"],
      exclude: ["worker/src/types.ts", "worker/src/index.ts"],
    },
  },
});
