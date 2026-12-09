/**
 * Minimal SafeToCall API client: one GET per check, optional x402 payment, optional free-tier
 * signature. Never throws for HTTP outcomes; every result is a tagged object.
 */
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { getAddress } from "viem";
import type { LocalAccount } from "viem/accounts";

export const DEFAULT_API_URL = "https://safetocall.xyz";
export const DEFAULT_MAX_PAYMENT_USDC = 0.05;
/** Note: payments run on Base Sepolia testnet (eip155:84532) until the mainnet launch to eip155:8453. */
export const DEFAULT_PAYMENT_NETWORKS = ["eip155:8453"];
export const FREE_TIER_HEADER = "X-SafeToCall-Free";
export const MAX_EVIDENCE = 8;
/**
 * 30 s. An already-seen or watched contract is answered with a warm p95 under 2 s; a brand-new contract or token can
 * take up to ~25 s (cold p95). A timeout is an error result with no verdict (the guard fails closed in block mode).
 */
export const DEFAULT_TIMEOUT_MS = 30_000;

export const SCHEMA_VERSION = "safetocall/v0.2";
export const VERDICTS = ["no_flags_found", "caution", "stop"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const VERDICT_MEANING: Record<Verdict, string> = {
  no_flags_found:
    "None of the listed checks raised a warning signal. This is not an audit and does not cover phishing, malware or logic bugs.",
  caution: "At least one listed check raised a warning signal (see verdict_signals and reason).",
  stop: "A listed check found a strong warning signal: a code or control change queued to execute within 48 hours (or executable now), a code change in the last 24 hours, unverified source code on an upgradeable contract, or (tokens) a simulated sell or transfer that fails or is taxed heavily.",
};

/** Explorer link: `{label, what, url}` with `label === what` (the server sends both keys). */
export interface EvidenceLink {
  label: string;
  /** Same text as `label`; kept for readers written against answers that carried only `what`. */
  what: string;
  url: string;
}

/** EIP-191 signature block (check with GET /v1/verify?message=..&signature=.. or POST /v1/verify with the whole answer). */
export interface AnswerSignature {
  scheme: "EIP-191 personal_sign";
  signer: string;
  message: string;
  signature: string;
  verify: string;
}

export interface SafeToCallAnswer {
  /** null = missing, unrecognized (for example "safe") or malformed: treated as caution or worse; the guard fails closed. */
  verdict: Verdict | null;
  /** Present only when the server sent an unrecognized verdict value. */
  verdict_as_returned?: string;
  /** Present when the answer was rejected as malformed (for example an empty not_checked[]). */
  malformed?: string;
  verdict_meaning: string;
  reason: string | null;
  checked_at_block: number | null;
  evidence: EvidenceLink[];
  /** What this answer did NOT check; never empty in a well-formed answer. */
  not_checked: string[];
  unknowns: Array<{ field: string; reason: string }>;
  verdict_signals: string[];
  signature: AnswerSignature | null;
  account?: { type?: string; [k: string]: unknown };
  token?: { checks_passed: boolean; checks_not_passed: string[]; [k: string]: unknown } | null;
  billing?: { tier: "x402" | "free" | "internal"; [k: string]: unknown };
  [key: string]: unknown;
}

export type CheckResult =
  | { kind: "answer"; answer: SafeToCallAnswer; freeTierRemaining?: number }
  | {
      kind: "payment_required";
      paymentOptions: Array<Record<string, unknown>>;
      freeTier: string | null;
      freeTierRejected: string | null;
    }
  | { kind: "error"; status?: number; message: string; details?: unknown; timedOut?: true };

export interface ClientOptions {
  apiUrl?: string;
  /** Base fetch (tests inject a mock). */
  fetch?: typeof fetch;
  /** Account that pays over x402 and/or signs the free-tier message. */
  account?: LocalAccount;
  /** Pay over x402 with `account` (spend-capped). */
  pay?: boolean;
  maxPaymentUsdc?: number;
  paymentNetworks?: string[];
  /** Sign and send the daily free-tier header with `account`. */
  useFreeTier?: boolean;
  timeoutMs?: number;
  /** Clock override for tests. */
  now?: () => Date;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Exact match only; any other value (including the old word "safe") is unrecognized: verdict null. */
export function normalizeVerdict(raw: unknown): { verdict: Verdict | null; asReturned?: string } {
  if (typeof raw !== "string") return { verdict: null };
  if ((VERDICTS as readonly string[]).includes(raw)) return { verdict: raw as Verdict };
  return { verdict: null, asReturned: raw };
}

/** Why a well-typed verdict cannot be trusted (fail closed), or null. */
export function malformedReason(raw: Obj, verdict: Verdict | null): string | null {
  if (strings(raw.not_checked).length === 0) return "not_checked[] missing or empty (safetocall/v0.2 requires a non-empty list)";
  const token = obj(raw.token);
  if (verdict === "no_flags_found" && token && token.checks_passed !== true) {
    return "token answer says no_flags_found but token.checks_passed is not true";
  }
  return null;
}

export function normalizeAnswer(raw: Obj): SafeToCallAnswer {
  const { verdict: recognized, asReturned } = normalizeVerdict(raw.verdict);
  const malformed = recognized === null ? null : malformedReason(raw, recognized);
  const verdict = malformed ? null : recognized;
  // Evidence entries are {label, what, url} with label === what: label is read first, then what (answers made
  // before 2026-12-09 carry only what).
  const evidence: EvidenceLink[] = (Array.isArray(raw.evidence) ? raw.evidence : [])
    .map((e) => obj(e))
    .filter((e): e is Obj => e !== null)
    .map((e) => {
      const label = typeof e.label === "string" ? e.label : typeof e.what === "string" ? e.what : "";
      return { label, what: label, url: typeof e.url === "string" ? e.url : "" };
    });
  const rest: Obj = { ...raw };
  for (const k of ["verdict", "reason", "checked_at_block", "evidence", "not_checked", "unknowns", "verdict_signals", "signature"]) {
    delete rest[k];
  }
  return {
    verdict,
    ...(asReturned !== undefined ? { verdict_as_returned: asReturned } : {}),
    ...(malformed ? { malformed } : {}),
    verdict_meaning: verdict
      ? VERDICT_MEANING[verdict]
      : malformed
        ? `answer malformed (${malformed}); treated as caution or worse`
        : "verdict missing or not recognized; treated as caution or worse",
    reason: typeof raw.reason === "string" ? raw.reason : null,
    checked_at_block: typeof raw.checked_at_block === "number" ? raw.checked_at_block : null,
    evidence: evidence.slice(0, MAX_EVIDENCE),
    not_checked: strings(raw.not_checked),
    unknowns: Array.isArray(raw.unknowns) ? (raw.unknowns as SafeToCallAnswer["unknowns"]) : [],
    verdict_signals: strings(raw.verdict_signals),
    signature: obj(raw.signature) ? (raw.signature as unknown as AnswerSignature) : null,
    ...rest,
  };
}

export function parsePaymentRequired(header: string | null, body: string): Array<Record<string, unknown>> {
  let required: { accepts?: Array<Record<string, unknown>> } | null = null;
  if (header) {
    try {
      required = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    } catch {
      required = null;
    }
  }
  if (!required) {
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === "object" && "accepts" in parsed) required = parsed;
    } catch {
      required = null;
    }
  }
  if (!required?.accepts || !Array.isArray(required.accepts)) return [];
  return required.accepts.map((o) => ({
    scheme: o.scheme,
    network: o.network,
    asset: o.asset,
    amount: o.amount ?? o.maxAmountRequired,
    payTo: o.payTo,
  }));
}

export function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function freeTierMessage(checksummedAddress: string, day: string): string {
  return `SafeToCall free tier|${checksummedAddress}|${day}`;
}

const STATUS_MESSAGES: Record<number, string> = {
  400: "Bad request: invalid address or unsupported chain (not charged)",
  422: "Invalid parameter (not charged)",
  429: "Rate limited",
  503: "Chain data unavailable (not charged)",
};

export class SafeToCallClient {
  readonly apiUrl: string;
  private readonly opts: ClientOptions;
  private freeTierCache: { key: string; header: string } | null = null;

  constructor(opts: ClientOptions = {}) {
    this.opts = opts;
    this.apiUrl = (opts.apiUrl || DEFAULT_API_URL).replace(/\/+$/, "");
  }

  private baseFetch(): typeof fetch {
    return this.opts.fetch ?? ((input, init) => fetch(input, init));
  }

  private buildFetch(): typeof fetch {
    const base = this.baseFetch();
    if (!this.opts.pay || !this.opts.account) return base;
    const cap = this.opts.maxPaymentUsdc ?? DEFAULT_MAX_PAYMENT_USDC;
    if (!Number.isFinite(cap) || cap < 0) {
      throw new Error(`Invalid max payment "${cap}": must be a non-negative finite number`);
    }
    const networks = this.opts.paymentNetworks ?? DEFAULT_PAYMENT_NETWORKS;
    const client = new x402Client();
    client.setSpendControls({ maxAmountPerPayment: cap });
    client.registerPolicy((_v, reqs) => reqs.filter((r) => networks.includes(r.network)));
    registerExactEvmScheme(client, { signer: this.opts.account });
    const noRedirect: typeof fetch = (input, init) => base(input, { ...init, redirect: "manual" });
    return wrapFetchWithPayment(noRedirect, client);
  }

  private async freeTierHeader(): Promise<string> {
    const account = this.opts.account;
    if (!account) throw new Error("free tier needs a signing account");
    const address = getAddress(account.address);
    const day = utcDay(this.opts.now ? this.opts.now() : new Date());
    const key = `${address}|${day}`;
    if (this.freeTierCache?.key === key) return this.freeTierCache.header;
    const signature = await account.signMessage({ message: freeTierMessage(address, day) });
    const header = `${address}:${day}:${signature}`;
    this.freeTierCache = { key, header };
    return header;
  }

  checkUrl(chainId: number, address: string, days?: number): string {
    const url = `${this.apiUrl}/v1/contract/${chainId}/${address}`;
    return days === undefined ? url : `${url}?days=${days}`;
  }

  async check(chainId: number, address: string, days?: number): Promise<CheckResult> {
    try {
      if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
        return { kind: "error", message: "address must be 0x followed by 40 hex characters" };
      }
      if (!Number.isInteger(chainId) || chainId <= 0) {
        return { kind: "error", message: "chain id must be a positive integer" };
      }
      const headers: Record<string, string> = { accept: "application/json" };
      let freeTierError: string | null = null;
      if (this.opts.useFreeTier) {
        try {
          headers[FREE_TIER_HEADER] = await this.freeTierHeader();
        } catch (e) {
          freeTierError = e instanceof Error ? e.message : String(e);
        }
      }
      const res = await this.buildFetch()(this.checkUrl(chainId, address, days), {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
      const body = await res.text();
      if (res.status === 402) {
        return {
          kind: "payment_required",
          paymentOptions: parsePaymentRequired(
            res.headers.get("payment-required") ?? res.headers.get("x-payment-required"),
            body,
          ),
          freeTier: res.headers.get("x-safetocall-free-tier"),
          freeTierRejected: res.headers.get("x-safetocall-free-rejected") ?? freeTierError,
        };
      }
      if (!res.ok) {
        let details: unknown = body;
        try {
          details = JSON.parse(body);
        } catch {
          // keep text
        }
        return {
          kind: "error",
          status: res.status,
          message: STATUS_MESSAGES[res.status] ?? `SafeToCall API error (HTTP ${res.status})`,
          details,
        };
      }
      const answer = normalizeAnswer(JSON.parse(body));
      const remaining = res.headers.get("x-safetocall-free-remaining");
      return {
        kind: "answer",
        answer,
        ...(remaining !== null ? { freeTierRemaining: Number(remaining) } : {}),
      };
    } catch (e) {
      if (typeof e === "object" && e !== null && (e as { name?: unknown }).name === "TimeoutError") {
        return {
          kind: "error",
          timedOut: true,
          message: `SafeToCall request timed out after ${this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS} ms: no verdict (a brand-new contract or token can take up to ~25 s)`,
        };
      }
      return { kind: "error", message: `SafeToCall request failed: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
}
