import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The Postgres suites reset the shared test database, so files must not run concurrently.
    fileParallelism: false,
  },
});
