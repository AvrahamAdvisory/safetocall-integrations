/**
 * SafeToCall API client: one GET per check. No runtime dependencies.
 *
 * - Never throws for HTTP outcomes: every result is a tagged object (`status`).
 * - HTTP 402 Payment Required is returned as data (`status: "payment_required"`); nothing is charged.
 * - Payment: pass a fetch wrapped with an x402 client (for example `wrapFetchWithPayment` from `@x402/fetch`).
 *   This package does not hold keys and does not sign payments itself.
 * - Free tier: pass `freeTierSigner` (any object with an EIP-55 `address` and EIP-191 `signMessage`, such as a viem
 *   account). It signs "SafeToCall free tier|<address>|<YYYY-MM-DD>"; no funds move.
 */
import { normalizeAnswer, type SafeToCallAnswer } from "./answer";
import { isAddress, isSupportedChain, SUPPORTED_CHAIN_IDS } from "./chains";

/** Public base URL of the SafeToCall API. */
export const DEFAULT_API_URL = "https://safetocall.xyz";
export const FREE_TIER_HEADER = "X-SafeToCall-Free";
/**
 * 30 s. An already-seen or watched contract is answered with a warm p95 under 2 s; a brand-new contract or token can
 * take up to ~25 s (cold p95). Keep `timeoutMs` at 30000 or more for full answers. A timeout is an `error` result
 * with `timedOut: true` and no verdict (the guard treats it like any other missing verdict).
 */
export const DEFAULT_TIMEOUT_MS = 30_000;

export interface FreeTierSigner {
  /** EIP-55 checksummed address (viem accounts provide this form). */
  address: string;
  signMessage(args: { message: string }): Promise<string>;
}

export interface CheckOptions {
  /** Look-back window for "recent" code changes, 1..365 (server default 7). */
  days?: number;
  /** Fetch to use. Pass an x402-wrapped fetch to pay per call; tests pass a mock. */
  fetch?: typeof fetch;
  freeTierSigner?: FreeTierSigner;
  apiUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Clock override (tests). */
  now?: () => Date;
}

export interface CheckRequest {
  chain_id: number;
  address: string;
  days?: number;
}

export type CheckResult =
  | {
      status: "answer";
      request: CheckRequest;
      answer: SafeToCallAnswer;
      /** The answer exactly as returned (needed for signature verification). */
      raw: Record<string, unknown>;
      freeTierRemaining?: number;
    }
  | {
      status: "payment_required";
      request: CheckRequest;
      charged: false;
      paymentOptions: Array<Record<string, unknown>>;
      freeTier: string | null;
      freeTierRejected: string | null;
    }
  | {
      status: "error";
      request: CheckRequest;
      httpStatus?: number;
      /** False when the API states that failed calls are not charged (400, 422, 503) or no request was sent. */
      charged: false | null;
      /** True when no answer arrived within `timeoutMs` (no verdict). */
      timedOut?: true;
      message: string;
      details?: unknown;
    };

const STATUS_MESSAGES: Record<number, string> = {
  400: "Bad request: invalid address, unsupported chain or bad parameter (not charged)",
  422: "Invalid parameter (not charged)",
  429: "Rate limited",
  503: "Chain data unavailable (not charged)",
};
const NOT_CHARGED = new Set([400, 422, 503]);

export function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function freeTierMessage(checksummedAddress: string, day: string): string {
  return `SafeToCall free tier|${checksummedAddress}|${day}`;
}

function decodeBase64(s: string): string {
  const bin = globalThis.atob(s);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Reads x402 payment requirements from the PAYMENT-REQUIRED header (base64 JSON), else from the body. */
export function parsePaymentRequired(header: string | null, body: string): Array<Record<string, unknown>> {
  let required: { accepts?: Array<Record<string, unknown>> } | null = null;
  if (header) {
    try {
      required = JSON.parse(decodeBase64(header));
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

export async function freeTierHeader(signer: FreeTierSigner, now: Date = new Date()): Promise<string> {
  const address = signer.address;
  if (!isAddress(address)) throw new Error("freeTierSigner.address is not a 0x address");
  const hex = address.slice(2);
  if (hex === hex.toLowerCase() || hex === hex.toUpperCase()) {
    if (/[a-fA-F]/.test(hex)) throw new Error("freeTierSigner.address is not EIP-55 checksummed (expected mixed case)");
  }
  const day = utcDay(now);
  const signature = await signer.signMessage({ message: freeTierMessage(address, day) });
  return `${address}:${day}:${signature}`;
}

export function checkUrl(apiUrl: string, chainId: number, address: string, days?: number): string {
  const url = `${apiUrl.replace(/\/+$/, "")}/v1/contract/${chainId}/${address}`;
  return days === undefined ? url : `${url}?days=${days}`;
}

/** Validates input locally (same rules as the API's 400 answers). Returns an error message or null. */
export function validateCheckInput(chainId: unknown, address: unknown, days?: unknown): string | null {
  if (!isAddress(address)) return "address: expected 0x followed by 40 hex characters";
  if (!isSupportedChain(chainId)) return `unsupported chain id ${String(chainId)}; supported: ${SUPPORTED_CHAIN_IDS.join(", ")}`;
  if (days !== undefined && !(typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= 365)) {
    return "days: expected an integer 1..365";
  }
  return null;
}

/** Checks one contract. Never throws. */
export async function check(chainId: number, address: string, opts: CheckOptions = {}): Promise<CheckResult> {
  const request: CheckRequest = { chain_id: chainId, address, ...(opts.days !== undefined ? { days: opts.days } : {}) };
  const invalid = validateCheckInput(chainId, address, opts.days);
  if (invalid) return { status: "error", request, charged: false, message: invalid };
  try {
    const headers: Record<string, string> = { accept: "application/json" };
    let freeTierError: string | null = null;
    if (opts.freeTierSigner) {
      try {
        headers[FREE_TIER_HEADER] = await freeTierHeader(opts.freeTierSigner, opts.now ? opts.now() : new Date());
      } catch (e) {
        freeTierError = e instanceof Error ? e.message : String(e);
      }
    }
    const doFetch = opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    const res = await doFetch(checkUrl(opts.apiUrl ?? DEFAULT_API_URL, chainId, address, opts.days), {
      method: "GET",
      headers,
      redirect: "manual",
      signal,
    });
    const body = await res.text();
    if (res.status === 402) {
      return {
        status: "payment_required",
        request,
        charged: false,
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
        status: "error",
        request,
        httpStatus: res.status,
        charged: NOT_CHARGED.has(res.status) ? false : null,
        message: STATUS_MESSAGES[res.status] ?? `SafeToCall API error (HTTP ${res.status})`,
        details,
      };
    }
    const raw = JSON.parse(body) as Record<string, unknown>;
    const remaining = res.headers.get("x-safetocall-free-remaining");
    return {
      status: "answer",
      request,
      answer: normalizeAnswer(raw),
      raw,
      ...(remaining !== null && remaining !== "" ? { freeTierRemaining: Number(remaining) } : {}),
    };
  } catch (e) {
    if (isTimeout(e)) {
      return {
        status: "error",
        request,
        charged: null,
        timedOut: true,
        message: `SafeToCall request timed out after ${opts.timeoutMs ?? DEFAULT_TIMEOUT_MS} ms: no verdict (a brand-new contract or token can take up to ~25 s)`,
      };
    }
    return {
      status: "error",
      request,
      charged: null,
      message: `SafeToCall request failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

function isTimeout(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { name?: unknown }).name === "TimeoutError";
}

export interface VerifyResult {
  valid: boolean;
  reason?: string;
  recovered_signer?: string;
  service_signer?: string;
  signed_fields?: Record<string, unknown>;
  /** POST /v1/verify only: the body hash matches the signed response_sha256. */
  body_hash_matches?: boolean;
  [k: string]: unknown;
}

type VerifyOptions = Pick<CheckOptions, "fetch" | "apiUrl" | "timeoutMs">;

async function getJson(url: string, init: RequestInit, opts: VerifyOptions): Promise<{ ok: boolean; status: number; body: unknown }> {
  const doFetch = opts.fetch ?? ((input: RequestInfo | URL, i?: RequestInit) => globalThis.fetch(input, i));
  const res = await doFetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS) });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // keep text
  }
  return { ok: res.ok, status: res.status, body };
}

const base = (opts: VerifyOptions) => (opts.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, "");

/**
 * Free `POST /v1/verify` with the whole answer: checks the EIP-191 signature block AND that the body was not edited
 * ("signature is genuine but the answer body was modified"). Pass the answer exactly as returned (`result.raw`),
 * not the normalized one.
 */
export async function verifyAnswer(raw: Record<string, unknown>, opts: VerifyOptions = {}): Promise<VerifyResult> {
  try {
    const r = await getJson(
      `${base(opts)}/v1/verify`,
      { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(raw) },
      opts,
    );
    if (!r.ok) return { valid: false, reason: `verify endpoint answered HTTP ${r.status}` };
    return r.body as VerifyResult;
  } catch (e) {
    return { valid: false, reason: `verify request failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Free `GET /v1/verify?message=..&signature=..`: checks the signature block only (`answer.signature.message/signature`). */
export async function verifySignature(message: string, signature: string, opts: VerifyOptions = {}): Promise<VerifyResult> {
  try {
    const q = new URLSearchParams({ message, signature }).toString();
    const r = await getJson(`${base(opts)}/v1/verify?${q}`, { method: "GET", headers: { accept: "application/json" } }, opts);
    if (!r.ok) return { valid: false, reason: `verify endpoint answered HTTP ${r.status}` };
    return r.body as VerifyResult;
  } catch (e) {
    return { valid: false, reason: `verify request failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Free `GET /v1/signer`: the service address that signs answers ({ service_signer, scheme }). */
export async function getSigner(opts: VerifyOptions = {}): Promise<{ service_signer?: string; scheme?: string; [k: string]: unknown } | null> {
  try {
    const r = await getJson(`${base(opts)}/v1/signer`, { method: "GET", headers: { accept: "application/json" } }, opts);
    return r.ok && r.body && typeof r.body === "object" ? (r.body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Client bound to fixed options. */
export function createClient(defaults: Omit<CheckOptions, "days" | "signal"> = {}) {
  return {
    check: (chainId: number, address: string, opts: CheckOptions = {}) => check(chainId, address, { ...defaults, ...opts }),
    verifyAnswer: (raw: Record<string, unknown>) => verifyAnswer(raw, defaults),
    verifySignature: (message: string, signature: string) => verifySignature(message, signature, defaults),
    getSigner: () => getSigner(defaults),
  };
}
export type SafeToCallClient = ReturnType<typeof createClient>;
