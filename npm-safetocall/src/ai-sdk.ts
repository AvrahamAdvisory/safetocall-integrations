/**
 * Vercel AI SDK (ai@7) integration.
 *
 *   import { safeToCallTools } from "safetocall/ai-sdk";
 *   generateText({ model, tools: { ...safeToCallTools({ fetch: x402Fetch }) }, ... })
 *
 * - `checkContractTool()` : a read-only tool built with `tool({ description, inputSchema, execute })`.
 * - `guardSendTool()`     : wraps one of your own transaction-sending tools so the destination contract is
 *                           checked before its `execute` runs (see guard.ts for the warn/block/off rules).
 */
import { tool, type Tool, type ToolExecutionOptions } from "ai";
import { z } from "zod";
import { check, type CheckOptions, type CheckResult } from "./client";
import { preSendCheck, type GuardDecision, type GuardOptions, type PreSendTarget } from "./guard";

export const TOOL_NAME = "check_contract_before_send";

/** Factual description shown to the model. Payments settle in USDC on Base mainnet (eip155:8453). */
export const TOOL_DESCRIPTION =
  "Checks an EVM token or contract before a swap, token approval or deposit (read-only; sends no transaction) on " +
  "chain 1 (Ethereum), 8453 (Base), 42161 (Arbitrum One), 10 (Optimism), 137 (Polygon) or 56 (BSC). Tokens: " +
  "simulated buy/sell (honeypot, taxes), owner powers, liquidity. Any contract: recent code change (proxy upgrade), " +
  "queued timelock or governance change and when it executes, and who can change it. Input: the 0x address of the " +
  "token, spender or contract (not a ticker). Verdict is no_flags_found, caution or stop; no_flags_found means none " +
  "of the listed checks raised a warning signal - it is not an audit or a safety guarantee and does not detect " +
  "phishing, malware or logic bugs; not_checked lists what the answer did not cover. On stop: do not send. On " +
  "caution: tell the user the reason and ask first.";

export const checkContractInputSchema = z.object({
  chainId: z
    .number()
    .int()
    .describe("EVM chain id: 1 Ethereum, 8453 Base, 42161 Arbitrum One, 10 Optimism, 137 Polygon, 56 BSC"),
  address: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, "0x followed by 40 hex characters")
    .describe("0x address of the token, spender or contract the transaction would touch"),
  days: z
    .number()
    .int()
    .min(1)
    .max(365)
    .optional()
    .describe("Look-back window in days for recent code changes (default 7)"),
});
export type CheckContractInput = z.infer<typeof checkContractInputSchema>;

export interface SafeToCallToolOptions extends Omit<CheckOptions, "days" | "signal"> {
  /** Return every field of the answer instead of the compact view. Default false. */
  fullAnswer?: boolean;
}

/** Compact, model-facing view of a check result. Upgrades, queued changes and admin power come first. */
export function toolOutput(result: CheckResult, fullAnswer = false): Record<string, unknown> {
  if (result.status === "payment_required") {
    const { status, request, charged, paymentOptions, freeTier, freeTierRejected } = result;
    return { status, request, charged, paymentOptions, freeTier, freeTierRejected };
  }
  if (result.status === "error") return { ...result };
  const a = result.answer;
  if (fullAnswer) return { status: "answer", request: result.request, ...a };
  return {
    status: "answer",
    request: result.request,
    verdict: a.verdict,
    ...(a.verdict_as_returned !== undefined ? { verdict_as_returned: a.verdict_as_returned } : {}),
    ...(a.malformed !== undefined ? { malformed: a.malformed } : {}),
    verdict_meaning: a.verdict_meaning,
    ...(result.source ? { source: result.source } : {}),
    reason: a.reason,
    checked_at_block: a.checked_at_block,
    recent_code_changes: a.highlights.code_changes,
    queued_changes: a.highlights.queued_changes,
    who_can_change_it: a.highlights.who_can_change_it,
    verdict_signals: a.verdict_signals,
    not_checked: a.not_checked,
    unknowns: a.unknowns,
    evidence: a.evidence,
    // EIP-191 signature block (check with GET /v1/verify?message=..&signature=.. or POST /v1/verify with result.raw).
    signature: a.signature,
    ...(result.freeTierRemaining !== undefined ? { freeTierRemaining: result.freeTierRemaining } : {}),
  };
}

export function checkContractTool(opts: SafeToCallToolOptions = {}) {
  const { fullAnswer, ...checkOpts } = opts;
  return tool({
    description: TOOL_DESCRIPTION,
    inputSchema: checkContractInputSchema,
    execute: async ({ chainId, address, days }, options) =>
      toolOutput(await check(chainId, address, { ...checkOpts, days, signal: options?.abortSignal }), fullAnswer),
  });
}

/** `{ check_contract_before_send: checkContractTool(opts) }`, ready to spread into `tools`. */
export function safeToCallTools(opts: SafeToCallToolOptions = {}): { check_contract_before_send: ReturnType<typeof checkContractTool> } {
  return { check_contract_before_send: checkContractTool(opts) };
}

export interface BlockedBySafeToCall {
  status: "blocked_by_safetocall";
  reason: string;
  safetocall: Record<string, unknown> | null;
}

export interface GuardSendToolOptions<INPUT> extends GuardOptions {
  /** Maps the wrapped tool's input to the destination to check. Return null to skip the check. */
  extract: (input: INPUT) => PreSendTarget | null;
  /** Called with every decision (for logging or showing warnings in warn mode). */
  onDecision?: (decision: GuardDecision, input: INPUT) => void | Promise<void>;
}

/**
 * Wraps a transaction-sending tool. In "block" mode a blocked decision returns
 * `{ status: "blocked_by_safetocall", reason, safetocall }` and the wrapped `execute` is not called.
 * In "warn" mode the wrapped `execute` runs and its output is returned unchanged; use `onDecision` to see warnings.
 */
export function guardSendTool<INPUT, OUTPUT>(
  sendTool: Tool<INPUT, OUTPUT>,
  opts: GuardSendToolOptions<INPUT>,
): Tool<INPUT, OUTPUT | BlockedBySafeToCall> {
  const inner = sendTool.execute;
  if (typeof inner !== "function") throw new Error("guardSendTool: the wrapped tool has no execute function");
  const { extract, onDecision, ...guardOpts } = opts;
  return {
    ...sendTool,
    execute: async (input: INPUT, options: ToolExecutionOptions<unknown>) => {
      const target = extract(input);
      const decision: GuardDecision = target
        ? await preSendCheck(target, { ...guardOpts, signal: options?.abortSignal })
        : { allow: true, mode: guardOpts.mode ?? "warn", checked: false, reason: "No destination found in tool input; not checked." };
      await onDecision?.(decision, input);
      if (!decision.allow) {
        return {
          status: "blocked_by_safetocall",
          reason: decision.reason,
          safetocall: decision.result ? toolOutput(decision.result) : null,
        } satisfies BlockedBySafeToCall;
      }
      return inner(input, options as never) as never;
    },
  } as Tool<INPUT, OUTPUT | BlockedBySafeToCall>;
}
