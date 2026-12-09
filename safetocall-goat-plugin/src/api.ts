/** SafeToCall HTTP API client (one GET per check). Never throws for HTTP outcomes. */

export const DEFAULT_API_URL = "https://safetocall.xyz";
export const MAX_EVIDENCE = 8;

export const SCHEMA_VERSION = "safetocall/v0.2";
export const VERDICTS = ["no_flags_found", "caution", "stop"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const VERDICT_MEANING: Record<Verdict, string> = {
    no_flags_found:
        "None of the listed checks raised a warning signal. This is not an audit and does not cover phishing, malware or logic bugs.",
    caution: "At least one listed check raised a warning signal (see verdict_signals and reason).",
    stop: "A listed check found a strong warning signal: a code or control change queued to execute within 48 hours (or executable now), a code change in the last 24 hours, unverified source code on an upgradeable contract, or (tokens) a simulated sell or transfer that fails or is taxed heavily.",
};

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

/**
 * Normalized safetocall/v0.2 answer. verdict null = unrecognized value (for example "safe") or malformed answer
 * (for example an empty not_checked[]): treat it as caution or worse.
 */
export function formatAnswer(raw: Obj, request: { chainId: number; address: string; days?: number }): Obj {
    const { verdict: recognized, asReturned } = normalizeVerdict(raw.verdict);
    const malformed = recognized === null ? null : malformedReason(raw, recognized);
    const verdict = malformed ? null : recognized;
    // Evidence entries are {label, what, url} with label === what: label is read first, then what (answers made
    // before 2026-12-09 carry only what).
    const evidence = (Array.isArray(raw.evidence) ? raw.evidence : [])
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
              ? `answer malformed (${malformed}); treat as caution or worse`
              : "verdict missing or not recognized; treat as caution or worse",
        reason: typeof raw.reason === "string" ? raw.reason : null,
        checked_at_block: typeof raw.checked_at_block === "number" ? raw.checked_at_block : null,
        request: { chain_id: request.chainId, address: request.address, days: request.days ?? null },
        not_checked: strings(raw.not_checked),
        verdict_signals: strings(raw.verdict_signals),
        unknowns: Array.isArray(raw.unknowns) ? raw.unknowns : [],
        evidence: evidence.slice(0, MAX_EVIDENCE),
        ...(evidence.length > MAX_EVIDENCE ? { evidence_truncated: evidence.length - MAX_EVIDENCE } : {}),
        // EIP-191 block {scheme, signer, message, signature, verify}; check with GET/POST /v1/verify.
        signature: obj(raw.signature) ?? null,
        ...rest,
    };
}

export function parsePaymentOptions(header: string | null, body: string): Array<Record<string, unknown>> {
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

export function freeTierMessage(checksummedAddress: string, day: string): string {
    return `SafeToCall free tier|${checksummedAddress}|${day}`;
}

const STATUS_MESSAGES: Record<number, string> = {
    400: "Bad request: invalid address or unsupported chain (not charged)",
    422: "Invalid parameter (not charged)",
    429: "Rate limited",
    503: "Chain data unavailable (not charged)",
};

export interface SafeToCallApiOptions {
    apiUrl?: string;
    /** Fetch used for requests; pass an x402-capable fetch (e.g. wrapFetchWithPayment from @x402/fetch) to pay. */
    fetch?: typeof fetch;
    /** Default 30000. A brand-new contract or token can take up to ~25 s to check; keep it at 30000 or more. */
    timeoutMs?: number;
}

export class SafeToCallApi {
    readonly apiUrl: string;

    constructor(private readonly options: SafeToCallApiOptions = {}) {
        this.apiUrl = (options.apiUrl ?? process.env.SAFETOCALL_API_URL ?? DEFAULT_API_URL).replace(/\/+$/, "");
    }

    checkUrl(chainId: number, address: string, days?: number): string {
        const url = `${this.apiUrl}/v1/contract/${chainId}/${address}`;
        return days === undefined ? url : `${url}?days=${days}`;
    }

    async check(
        request: { chainId: number; address: string; days?: number },
        headers: Record<string, string> = {},
    ): Promise<Record<string, unknown>> {
        try {
            const f = this.options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
            const res = await f(this.checkUrl(request.chainId, request.address, request.days), {
                method: "GET",
                headers: { accept: "application/json", ...headers },
                redirect: "manual",
                signal: AbortSignal.timeout(this.options.timeoutMs ?? 30_000),
            });
            const body = await res.text();
            if (res.status === 402) {
                return {
                    error: true,
                    status: 402,
                    message: "Payment required",
                    details:
                        "SafeToCall answered HTTP 402: this check is paid per call over x402. No verdict was returned and nothing was charged.",
                    paymentOptions: parsePaymentOptions(
                        res.headers.get("payment-required") ?? res.headers.get("x-payment-required"),
                        body,
                    ),
                    freeTier: res.headers.get("x-safetocall-free-tier"),
                    freeTierRejected: res.headers.get("x-safetocall-free-rejected"),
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
                    error: true,
                    status: res.status,
                    message: STATUS_MESSAGES[res.status] ?? `SafeToCall API error (HTTP ${res.status})`,
                    details,
                };
            }
            const out = formatAnswer(JSON.parse(body), request);
            const remaining = res.headers.get("x-safetocall-free-remaining");
            if (remaining !== null) out.free_tier_remaining_today = Number(remaining);
            return out;
        } catch (e) {
            if (typeof e === "object" && e !== null && (e as { name?: unknown }).name === "TimeoutError") {
                return {
                    error: true,
                    timedOut: true,
                    message: "SafeToCall request timed out (no verdict)",
                    details: `No answer within ${this.options.timeoutMs ?? 30_000} ms; a brand-new contract or token can take up to ~25 s to check.`,
                };
            }
            return {
                error: true,
                message: "SafeToCall request failed",
                details: e instanceof Error ? e.message : String(e),
            };
        }
    }
}
