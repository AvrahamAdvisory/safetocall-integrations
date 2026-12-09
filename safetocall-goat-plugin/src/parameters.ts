import { createToolParameters } from "@goat-sdk/core";
import { z } from "zod";

export class CheckContractBeforeSendParameters extends createToolParameters(
    z.object({
        address: z
            .string()
            .regex(/^0x[0-9a-fA-F]{40}$/)
            .describe("The contract address to check (0x followed by 40 hex characters)"),
        chainId: z
            .number()
            .int()
            .positive()
            .optional()
            .describe(
                "EVM chain id of the contract (1, 8453, 42161, 10, 137 or 56). When omitted, the chain id of the connected wallet is used",
            ),
        days: z
            .number()
            .int()
            .min(1)
            .max(365)
            .optional()
            .describe("Look-back window in days for recent code changes (1-365, server default 7)"),
    }),
) {}
