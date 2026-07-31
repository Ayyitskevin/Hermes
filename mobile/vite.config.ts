import { defineConfig } from "vitest/config";

const REPORT_MODULES = new Set([
  "account-review-coverage-view.ts",
  "direction-mix-view.ts",
  "emotion-patterns-view.ts",
  "evidence-linked-weekly-review-view.ts",
  "mistake-patterns-view.ts",
  "opening-weekday-mix-view.ts",
  "reports-view.ts",
  "review-session-coverage-view.ts",
  "setup-performance-view.ts",
  "symbol-breakdown-view.ts",
  "tag-patterns-view.ts",
]);

function normalizedModulePath(moduleId: string): string {
  return moduleId.split("?", 1)[0]?.replaceAll("\\", "/") ?? "";
}

function mobileChunk(moduleId: string): string | undefined {
  const modulePath = normalizedModulePath(moduleId);
  if (modulePath.endsWith("/src/ui/startup.ts")) return undefined;
  if (modulePath.includes("/node_modules/")) return undefined;

  const uiMarker = "/src/ui/";
  const uiIndex = modulePath.lastIndexOf(uiMarker);
  if (uiIndex !== -1) {
    const uiModule = modulePath.slice(uiIndex + uiMarker.length);
    if (REPORT_MODULES.has(uiModule)) return "reports";
    return "ui";
  }

  if (
    modulePath.includes("/src/core/")
    || modulePath.includes("/src/application/")
    || modulePath.includes("/src/data/")
  ) return "domain";

  return undefined;
}

export default defineConfig({
  base: "./",
  build: {
    outDir: "dist-mobile",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: mobileChunk,
      },
    },
  },
  test: {
    exclude: ["e2e/**", "node_modules/**", "dist-mobile/**"],
  },
});
