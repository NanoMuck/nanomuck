import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

// Unit tests only; app/e2e holds the Playwright end-to-end tests (npm run e2e).
export default mergeConfig(viteConfig, defineConfig({
  // A test that loads the whole app or the manual waits for hundreds of files to be translated: on a busy PC that alone takes over 5 s.
  test: { include: ["src/**/*.test.{ts,tsx}"], testTimeout: 60_000 },
}));
