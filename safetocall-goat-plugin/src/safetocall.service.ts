import "reflect-metadata";
import { Tool, WalletClientBase } from "@goat-sdk/core";
import { getAddress } from "viem";
import { SafeToCallApi, freeTierMessage } from "./api";
import { CheckContractBeforeSendParameters } from "./parameters";

export const CHECK_CONTRACT_DESCRIPTION =
    "Checks an EVM smart contract with the SafeToCall API (read-only, sends no transaction): whether its code changed recently (for example a proxy upgrade), whether a timelock change is queued against it and when it can execute, and who can change it (single key, multisig with threshold, or timelock with delay). " +
    "Returns JSON with verdict (no_flags_found, caution or stop), reason, block checked, evidence links, not_checked and unknowns. no_flags_found means no listed check raised a warning signal; it is not an audit and does not cover phishing, malware or logic bugs. " +
    "Useful before sending a transaction to a contract. Paid per call over x402 or via a daily free tier; without either, the result holds the HTTP 402 payment requirements instead of a verdict.";

export interface SafeToCallServiceOptions {
    /** Sign the daily free-tier message (EIP-191) with the wallet client; needs an EOA-style signature. */
    useFreeTier?: boolean;
    /** Clock override for tests. */
    now?: () => Date;
}

export class SafeToCallService {
    private freeTierCache: { key: string; header: string } | null = null;

    constructor(
        private readonly api: SafeToCallApi,
        private readonly options: SafeToCallServiceOptions = {},
    ) {}

    @Tool({
        name: "safetocall_check_contract_before_send",
        description: CHECK_CONTRACT_DESCRIPTION,
    })
    async checkContractBeforeSend(walletClient: WalletClientBase, parameters: CheckContractBeforeSendParameters) {
        const chain = walletClient.getChain();
        const chainId = parameters.chainId ?? (chain.type === "evm" ? chain.id : undefined);
        if (chainId === undefined) {
            return {
                error: true,
                message: "Chain id not available",
                details: "No chainId was given and the wallet is not on an EVM chain.",
            };
        }
        const headers: Record<string, string> = {};
        if (this.options.useFreeTier) {
            try {
                headers["X-SafeToCall-Free"] = await this.freeTierHeader(walletClient);
            } catch {
                // fall through: the API answers 402 with the payment requirements
            }
        }
        return this.api.check({ chainId, address: parameters.address, days: parameters.days }, headers);
    }

    private async freeTierHeader(walletClient: WalletClientBase): Promise<string> {
        // The signed message contains the EIP-55 checksummed address (the server rebuilds it the same way).
        const address = getAddress(walletClient.getAddress());
        const day = (this.options.now ? this.options.now() : new Date()).toISOString().slice(0, 10);
        const key = `${address}|${day}`;
        if (this.freeTierCache?.key === key) return this.freeTierCache.header;
        const { signature } = await walletClient.signMessage(freeTierMessage(address, day));
        const header = `${address}:${day}:${signature}`;
        this.freeTierCache = { key, header };
        return header;
    }
}
