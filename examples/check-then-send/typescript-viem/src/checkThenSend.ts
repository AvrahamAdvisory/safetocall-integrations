/**
 * Check, then send: a pre-send gate around viem's sendTransaction, using the `safetocall` package.
 *
 *   verdict stop            -> not sent. The reason goes to the caller and the human.
 *   verdict caution         -> sent only if `approve(request)` says yes
 *                              (a human prompt, or a limit the human set in advance).
 *   verdict no_flags_found  -> sent. `notChecked` is returned and should be shown.
 *   no verdict              -> not sent. The case goes to the human.
 *     (error, timeout, rate limit, unsupported chain, no address, malformed answer,
 *      unrecognized verdict, or `complete: false`)
 *
 * A missing verdict is never treated as no_flags_found.
 * Copy this file into your project. It does not sign anything; your wallet client does.
 */
import { preSendCheck, type GuardOptions } from "safetocall";
import type { Address, Hex } from "viem";

export interface Tx {
  chainId: number;
  /** Destination contract: the token, router, vault or spender you are about to call. */
  to: Address;
  value?: bigint;
  data?: Hex;
}

/** Anything with a viem-style sendTransaction, for example a viem WalletClient. */
export interface Sender {
  sendTransaction(tx: { to: Address; value?: bigint; data?: Hex }): Promise<Hex | null>;
}

export interface ApprovalRequest {
  tx: Tx;
  verdict: string | null;
  reason: string;
}

export type Approver = (request: ApprovalRequest) => boolean | Promise<boolean>;

export interface Outcome {
  sent: boolean;
  /** "sent" | "refused_stop" | "not_approved" | "no_verdict" */
  status: "sent" | "refused_stop" | "not_approved" | "no_verdict";
  verdict: "no_flags_found" | "caution" | "stop" | null;
  reason: string;
  /** What the check did not look at. Show it next to the result. */
  notChecked: string[];
  /** True when a person should look at this (every outcome except a plain send). */
  needsHuman: boolean;
  hash?: Hex | null;
}

export interface Options {
  /** Called on a caution verdict. Return true to send. Default: never send. */
  approve?: Approver;
  /** Called whenever a send was stopped and a person should look at it. */
  onHuman?: (outcome: Outcome, tx: Tx) => void;
  /** Passed to the SafeToCall check (apiKey, timeoutMs, fetch, route). Default: free public endpoint. */
  check?: Omit<GuardOptions, "mode" | "blockOn">;
}

/** Approve a caution verdict only when the amount is inside a limit set in advance. */
export function presetLimit(maxWei: bigint): Approver {
  return ({ tx }) => (tx.value ?? 0n) <= maxWei;
}

export const denyAll: Approver = () => false;

export async function checkThenSend(wallet: Sender, tx: Tx, options: Options = {}): Promise<Outcome> {
  const approve = options.approve ?? denyAll;
  const stopped = (o: Omit<Outcome, "sent" | "needsHuman">): Outcome => {
    const outcome: Outcome = { ...o, sent: false, needsHuman: true };
    options.onHuman?.(outcome, tx);
    return outcome;
  };

  // mode "block": stop, and any missing verdict, come back as allow === false (fail closed).
  const decision = await preSendCheck({ chainId: tx.chainId, to: tx.to }, { ...options.check, mode: "block" });
  const answer = decision.result?.status === "answer" ? decision.result.answer : undefined;
  const verdict = answer?.verdict ?? null;
  const notChecked = (answer?.not_checked ?? []).map(String);

  if (!decision.allow) {
    const status = verdict === "stop" ? "refused_stop" : "no_verdict";
    return stopped({ status, verdict, reason: decision.reason, notChecked });
  }
  if (!answer || verdict === null) {
    return stopped({ status: "no_verdict", verdict: null, reason: decision.reason, notChecked });
  }
  if ((answer as Record<string, unknown>).complete === false) {
    const reason = `${decision.reason} The check is still running (complete is false). Check the same address again before deciding.`;
    return stopped({ status: "no_verdict", verdict: null, reason, notChecked });
  }
  if (verdict !== "no_flags_found") {
    // caution (or stop on an address that is not a contract): a person or a pre-set limit decides.
    if (!(await approve({ tx, verdict, reason: decision.reason }))) {
      return stopped({ status: "not_approved", verdict, reason: decision.reason, notChecked });
    }
  }
  const hash = await wallet.sendTransaction({ to: tx.to, value: tx.value, data: tx.data });
  return { sent: true, status: "sent", verdict, reason: decision.reason, notChecked, needsHuman: false, hash };
}
