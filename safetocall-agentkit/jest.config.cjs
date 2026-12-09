// AGENTKIT_SRC: path to a checkout of coinbase/agentkit typescript/agentkit/src (see test/agentkit.shim.ts).
const agentkitSrc =
  process.env.AGENTKIT_SRC || "../agentkit/typescript/agentkit/src";
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["**/test/**/*.test.ts"],
  moduleNameMapper: {
    "^@coinbase/agentkit$": "<rootDir>/test/agentkit.shim.ts",
    "^@agentkit-src/(.*)$": agentkitSrc + "/$1",
  },
  transform: { "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.test.json" }] },
  collectCoverageFrom: ["src/**/*.ts"],
};
