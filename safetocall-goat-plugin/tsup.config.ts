import { defineConfig } from "tsup";

// Same options as goat-sdk/goat typescript/tsup.config.base.ts (treeShakableConfig)
export default defineConfig({
    splitting: true,
    clean: true,
    format: ["esm", "cjs"],
    bundle: true,
    skipNodeModulesBundle: true,
    watch: false,
    shims: true,
    entry: ["src/**/*.(ts|tsx)", "!src/**/*.test.(ts|tsx)"],
    outDir: "dist",
    dts: true,
    minify: false,
    sourcemap: true,
});
