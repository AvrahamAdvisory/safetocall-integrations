import type { IAgentRuntime } from "@elizaos/core";
import { privateKeyToAccount } from "viem/accounts";
import { DEFAULT_API_URL, DEFAULT_MAX_PAYMENT_USDC, DEFAULT_PAYMENT_NETWORKS, DEFAULT_TIMEOUT_MS, SafeToCallClient } from "./client";

export type GuardMode = "warn" | "block" | "off";

export interface SafeToCallSettings {
  apiUrl: string;
  payerKeySet: boolean;
  pay: boolean;
  maxPaymentUsdc: number;
  paymentNetworks: string[];
  useFreeTier: boolean;
  guardMode: GuardMode;
  defaultChainId?: number;
  /** Request timeout in ms (SAFETOCALL_TIMEOUT_MS, default 30000). */
  timeoutMs: number;
}

function str(runtime: IAgentRuntime, key: string): string | undefined {
  const v = runtime.getSetting(key);
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim();
  return s === "" ? undefined : s;
}

function bool(v: string | undefined, dflt: boolean): boolean {
  if (v === undefined) return dflt;
  return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

export function readSettings(runtime: IAgentRuntime): SafeToCallSettings {
  const key = str(runtime, "SAFETOCALL_PAYER_PRIVATE_KEY");
  const mode = (str(runtime, "SAFETOCALL_GUARD_MODE") ?? "warn").toLowerCase();
  const chain = Number(str(runtime, "SAFETOCALL_DEFAULT_CHAIN_ID"));
  const cap = Number(str(runtime, "SAFETOCALL_MAX_PAYMENT_USDC") ?? DEFAULT_MAX_PAYMENT_USDC);
  const timeout = Number(str(runtime, "SAFETOCALL_TIMEOUT_MS") ?? DEFAULT_TIMEOUT_MS);
  return {
    apiUrl: str(runtime, "SAFETOCALL_API_URL") ?? DEFAULT_API_URL,
    payerKeySet: key !== undefined,
    pay: key !== undefined && bool(str(runtime, "SAFETOCALL_PAY"), true),
    maxPaymentUsdc: cap,
    paymentNetworks: (str(runtime, "SAFETOCALL_PAYMENT_NETWORKS") ?? DEFAULT_PAYMENT_NETWORKS.join(","))
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    useFreeTier: key !== undefined && bool(str(runtime, "SAFETOCALL_USE_FREE_TIER"), false),
    guardMode: mode === "block" || mode === "off" ? mode : "warn",
    defaultChainId: Number.isInteger(chain) && chain > 0 ? chain : undefined,
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS,
  };
}

const clients = new WeakMap<object, SafeToCallClient>();

/** One client per runtime (keeps the daily free-tier signature cached). */
export function clientFor(runtime: IAgentRuntime, fetchImpl?: typeof fetch): SafeToCallClient {
  const cached = clients.get(runtime);
  if (cached && !fetchImpl) return cached;
  const s = readSettings(runtime);
  const key = str(runtime, "SAFETOCALL_PAYER_PRIVATE_KEY");
  const account = key ? privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as `0x${string}`) : undefined;
  const client = new SafeToCallClient({
    apiUrl: s.apiUrl,
    account,
    pay: s.pay,
    maxPaymentUsdc: s.maxPaymentUsdc,
    paymentNetworks: s.paymentNetworks,
    useFreeTier: s.useFreeTier,
    timeoutMs: s.timeoutMs,
    fetch: fetchImpl,
  });
  if (!fetchImpl) clients.set(runtime, client);
  return client;
}
