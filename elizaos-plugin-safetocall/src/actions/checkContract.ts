import type {
  Action,
  ActionResult,
  HandlerCallback,
  IAgentRuntime,
  Memory,
  State,
} from "@elizaos/core";
import { formatResult } from "../format";
import { ADDRESS_RE, targetFromOptions, targetFromText } from "../parse";
import { clientFor, readSettings } from "../settings";

export const CHECK_CONTRACT_DESCRIPTION =
  "Checks an EVM smart contract with the SafeToCall API (read-only, sends no transaction): whether its code changed " +
  "recently (for example a proxy upgrade), whether a timelock change is queued against it and when it can execute, " +
  "and who can change it (single key, multisig with threshold, or timelock with delay). Returns no_flags_found, " +
  "caution or stop with a reason, the block checked, evidence links and what was not checked. no_flags_found means " +
  "no listed check raised a warning signal; it is not an audit and does not cover phishing, malware or logic bugs. " +
  "Useful before sending a transaction to a contract. Paid per call over x402 or via a daily free tier.";

export interface CheckContractActionOptions {
  /** Fetch override (tests). */
  fetch?: typeof fetch;
}

export function createCheckContractAction(opts: CheckContractActionOptions = {}): Action {
  return {
    name: "CHECK_CONTRACT_BEFORE_SEND",
    similes: ["SAFETOCALL_CHECK", "CHECK_CONTRACT", "CONTRACT_UPGRADE_CHECK", "CHECK_CONTRACT_ADMIN"],
    description: CHECK_CONTRACT_DESCRIPTION,
    validate: async (_runtime: IAgentRuntime, message: Memory, _state?: State): Promise<boolean> =>
      ADDRESS_RE.test(message.content?.text ?? ""),
    handler: async (
      runtime: IAgentRuntime,
      message: Memory,
      _state?: State,
      options?: Record<string, unknown>,
      callback?: HandlerCallback,
    ): Promise<ActionResult> => {
      const fromOptions = targetFromOptions(options);
      const target = fromOptions ?? targetFromText(message.content?.text ?? "");
      if (!target) {
        const text = "SafeToCall: no contract address (0x followed by 40 hex characters) found in the request.";
        await callback?.({ text });
        return { success: false, text, error: "no address" };
      }
      const chainId = target.chainId ?? readSettings(runtime).defaultChainId;
      if (chainId === undefined) {
        const text =
          `SafeToCall: the chain of ${target.address} is not known. Name the chain (Ethereum, Base, Arbitrum, ` +
          "Optimism, Polygon, BSC) or its chain id, or set SAFETOCALL_DEFAULT_CHAIN_ID.";
        await callback?.({ text });
        return { success: false, text, error: "no chain" };
      }
      const days = typeof options?.days === "number" ? options.days : undefined;
      const result = await clientFor(runtime, opts.fetch).check(chainId, target.address, days);
      const text = formatResult(result, chainId, target.address);
      await callback?.({ text, actions: ["CHECK_CONTRACT_BEFORE_SEND"] });
      return {
        success: result.kind === "answer",
        text,
        values: result.kind === "answer" ? { safetocallVerdict: result.answer.verdict } : {},
        data: { chainId, address: target.address, result },
        ...(result.kind === "answer" ? {} : { error: result.kind === "error" ? result.message : "payment required" }),
      };
    },
    examples: [
      [
        {
          name: "{{user1}}",
          content: { text: "Before I deposit, check 0x1234567890AbcdEF1234567890aBcdef12345678 on Ethereum" },
        },
        {
          name: "{{agent}}",
          content: {
            text: "SafeToCall caution for 0x1234567890AbcdEF1234567890aBcdef12345678 on chain 1: owner/upgrade authority ends in a single key (EOA)",
            actions: ["CHECK_CONTRACT_BEFORE_SEND"],
          },
        },
      ],
      [
        {
          name: "{{user1}}",
          content: { text: "Has 0xABCDEFabcdef0123456789ABCDEFabcdef012345 on base been upgraded recently or got a queued change?" },
        },
        {
          name: "{{agent}}",
          content: {
            text: "SafeToCall stop for 0xABCDEFabcdef0123456789ABCDEFabcdef012345 on chain 8453: queued code change upgradeToAndCall executes in 31 h",
            actions: ["CHECK_CONTRACT_BEFORE_SEND"],
          },
        },
      ],
    ],
  };
}

export const checkContractAction: Action = createCheckContractAction();
