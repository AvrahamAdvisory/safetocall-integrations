import { type Chain, PluginBase, type WalletClientBase } from "@goat-sdk/core";
import { SafeToCallApi, type SafeToCallApiOptions } from "./api";
import { SafeToCallService, type SafeToCallServiceOptions } from "./safetocall.service";

export type SafeToCallPluginOptions = SafeToCallApiOptions & SafeToCallServiceOptions;

export class SafeToCallPlugin extends PluginBase<WalletClientBase> {
    constructor(options: SafeToCallPluginOptions = {}) {
        super("safetocall", [new SafeToCallService(new SafeToCallApi(options), options)]);
    }

    supportsChain(chain: Chain): boolean {
        return chain.type === "evm";
    }
}

/**
 * Factory function to create a new SafeToCall plugin instance
 */
export function safetocall(options: SafeToCallPluginOptions = {}) {
    return new SafeToCallPlugin(options);
}
