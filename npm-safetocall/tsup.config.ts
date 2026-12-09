import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", "ai-sdk": "src/ai-sdk.ts" },
  outDir: "dist",
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: false,
  clean: true,
  target: "node20",
  splitting: false,
  external: ["ai", "zod"],
});
