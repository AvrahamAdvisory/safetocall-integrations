// TEST-ONLY SHIM (not published): at test time "@coinbase/agentkit" resolves here (jest moduleNameMapper),
// to AgentKit's own base classes from a local source checkout of coinbase/agentkit main (0d52c8d), so the
// tests run without installing AgentKit's full dependency tree. Type checking and the build use the
// published @coinbase/agentkit 0.10.4 declarations.
import "reflect-metadata";
export { ActionProvider } from "@agentkit-src/action-providers/actionProvider";
export { CreateAction } from "@agentkit-src/action-providers/actionDecorator";
export { WalletProvider, EvmWalletProvider } from "@agentkit-src/wallet-providers";
export type { Network } from "@agentkit-src/network";
