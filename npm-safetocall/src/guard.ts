/**
 * Pre-send guard helper: check the destination contract of a transaction and return a decision object.
 * The rules match the wave-1 ElizaOS guard (elizaos-plugin-safetocall/src/guard.ts):
 *
 * - "warn"  (default): `allow` is always true; `reason` carries the caution/stop summary for the caller to show.
 * - "block": `allow` is false when the verdict is in `blockOn` (default ["stop"]) and the address is a contract,
 *            and also when no verdict was obtained (unsupported chain, failed or timed-out check, unpaid HTTP 402, an
 *            unrecognized verdict such as "safe", or a malformed answer such as an empty not_checked[]): fail closed.
 *            A brand-new contract or token can take up to ~25 s to check: keep `timeoutMs` at 30000 (default) or more.
 * - "off":   no check; `allow` is true.
 *
 * The helper does not send, sign or modify any transaction; the caller decides what to do with the decision.
 */
import type { Verdict } from "./answer";
import { check, type CheckOptions, type CheckResult } from "./client";

export type GuardMode = "warn" | "block" | "off";

export interface PreSendTarget {
  chainId: number;
  /** Destination contract of the transaction (the `to` field). */
  to: string | null | undefined;
}

export interface GuardOptions extends CheckOptions {
  mode?: GuardMode;
  /** Verdicts that block in "block" mode. Default ["stop"]. */
  blockOn?: Verdict[];
  /** Reuse an existing check function (tests, caching). Default: this package's `check`. */
  checkFn?: (chainId: number, address: string, opts: CheckOptions) => Promise<CheckResult>;
}

export interface GuardDecision {
  allow: boolean;
  mode: GuardMode;
  checked: boolean;
  reason: string;
  result?: CheckResult;
}

export function summarize(result: CheckResult): string {
  const where = `${result.request.address} on chain ${result.request.chain_id}`;
  if (result.status === "payment_required") {
    return `SafeToCall: no verdict for ${where}: HTTP 402 Payment Required (nothing charged; payment or free tier not configured${
      result.freeTierRejected ? `; free tier: ${result.freeTierRejected}` : ""
    }).`;
  }
  if (result.status === "error") return `SafeToCall: check of ${where} failed: ${result.message}`;
  const a = result.answer;
  if (a.verdict === null) {
    const why = a.malformed
      ? `malformed answer (${a.malformed})`
      : `verdict ${a.verdict_as_returned !== undefined ? JSON.stringify(a.verdict_as_returned) : "missing"} not recognized`;
    return `SafeToCall: no usable verdict for ${where}: ${why}; treat as caution or worse.`;
  }
  return `SafeToCall ${a.verdict} for ${where}: ${a.reason ?? "no reason given"}`;
}

function isContract(result: CheckResult): boolean {
  if (result.status !== "answer") return false;
  const account = result.answer.account as { type?: string } | undefined;
  return account?.type === undefined || account.type === "contract";
}

/** Pure decision from a check result (no I/O). */
export function decide(result: CheckResult, mode: GuardMode, blockOn: Verdict[] = ["stop"]): GuardDecision {
  const reason = summarize(result);
  if (mode !== "block") return { allow: true, mode, checked: true, reason, result };
  if (result.status !== "answer") return { allow: false, mode, checked: true, reason: `${reason} Blocked: no verdict (fail closed).`, result };
  const v = result.answer.verdict;
  if (v === null) return { allow: false, mode, checked: true, reason: `${reason} Blocked: no usable verdict (fail closed).`, result };
  if (blockOn.includes(v) && isContract(result)) {
    return { allow: false, mode, checked: true, reason: `${reason} Blocked: verdict ${v}.`, result };
  }
  return { allow: true, mode, checked: true, reason, result };
}

export async function preSendCheck(target: PreSendTarget, opts: GuardOptions = {}): Promise<GuardDecision> {
  const mode: GuardMode = opts.mode ?? "warn";
  if (mode === "off") return { allow: true, mode, checked: false, reason: "SafeToCall guard off; not checked." };
  // 0.2.1: block mode never lets an unchecked send through (fail closed), same rule as the Python packages.
  if (!target.to) {
    const reason = "No destination address found; not checked.";
    return mode === "block"
      ? { allow: false, mode, checked: false, reason: `${reason} Blocked (fail closed).` }
      : { allow: true, mode, checked: false, reason };
  }
  const { mode: _m, blockOn, checkFn, ...checkOpts } = opts;
  const result = await (checkFn ?? check)(target.chainId, target.to, checkOpts);
  return decide(result, mode, blockOn);
}
