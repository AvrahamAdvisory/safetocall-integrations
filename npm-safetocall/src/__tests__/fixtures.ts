import { readFileSync } from "node:fs";

/** Test fixtures shaped like safetocall/v0.2 answers (SCHEMA.md). */
export const ADDR = "0x1111111111111111111111111111111111111111";
export const IMPL = "0x2222222222222222222222222222222222222222";
export const SAFE = "0x3333333333333333333333333333333333333333";
export const TIMELOCK = "0x4444444444444444444444444444444444444444";

export function answerFixture(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: "safetocall/v0.2",
    verdict: "stop",
    reason: "queued code change upgradeTo(address) executes in 20.5 h",
    checked_at_block: 21000000,
    account: { type: "contract" },
    proxy: { is_proxy: true, pattern: "eip1967-transparent", implementation: IMPL },
    code_history: {
      last_code_change: { kind: "upgrade", tx: "0xabc", timestamp: 1765000000 },
      code_age_days: 3.2,
      code_changed_last_24h: false,
      upgraded_last_7d: true,
    },
    pending_changes: {
      radar_covers_chain: true,
      operations: [
        {
          call: "upgradeTo(address)",
          change_class: "CODE",
          eta: "2026-12-10T08:00:00Z",
          eta_in_hours: 20.5,
          eta_passed: false,
          timelock: TIMELOCK,
          timelock_kind: "oz-timelock",
          status_at_radar_run: "pending",
          scheduled_tx: "0xdef",
        },
      ],
    },
    control: { authority_leaves: [{ address: SAFE, kind: "safe-multisig", safe_threshold: "3/5", single_key: false }] },
    flags: { upgraded_last_7d: true, change_pending_48h: true, admin_is_eoa: false, unverified_source: false },
    verdict_signals: ["queued code change upgradeTo(address) executes in 20.5 h"],
    not_checked: ["logic bugs", "phishing / malware"],
    unknowns: [],
    evidence: [{ label: "address", what: "address", url: `https://etherscan.io/address/${ADDR}` }],
    billing: { tier: "x402" },
    signature: {
      scheme: "EIP-191 personal_sign",
      signer: "0x5555555555555555555555555555555555555555",
      message: "{\"address\":\"0x1111111111111111111111111111111111111111\",\"verdict\":\"stop\"}",
      signature: "0xsig",
      verify: "GET /v1/verify?message=<message>&signature=<signature> or POST /v1/verify with the whole answer",
    },
    ...over,
  };
}

/** The final signed v0.2 example answer (signed by the live service, free tier; verdict caution, billing.tier free). */
export function exampleAnswerV02(): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL("./example_answer_v0_2.json", import.meta.url), "utf-8"));
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

export function paymentRequiredResponse(): Response {
  const required = {
    x402Version: 2,
    accepts: [{ scheme: "exact", network: "eip155:8453", asset: "0xUSDC", amount: "20000", payTo: "0xOWNER_PUBLIC_PAYTO_ADDRESS" }],
  };
  const header = Buffer.from(JSON.stringify(required)).toString("base64");
  return new Response(JSON.stringify({}), {
    status: 402,
    headers: { "payment-required": header, "x-safetocall-free-tier": "5/day per signing address; GET /v1/free-tier" },
  });
}

/** A mock fetch that records calls and answers from a queue. Never touches the network. */
export function mockFetch(...responses: Array<Response | (() => Response) | Error>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const next = responses.shift();
    if (!next) throw new Error("mockFetch: no response queued");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  }) as typeof fetch;
  return { fetch: fn, calls };
}

/** A fetch that never answers: it rejects only when the request's signal aborts (for example the timeout). */
export function hangingFetch() {
  return ((_input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) return reject(signal.reason);
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    })) as typeof fetch;
}

/** Token texts of 2026-12-09 (all caution); decisions must not depend on them. */
export const TOKEN_CAUTION_TEXTS = [
  "token: not all token checks passed - deep check recommended: simulation",
  "liquidity owner not determined (ModifyLiquidity logs could not be read)",
  "liquidity is not locked - normal for large tokens",
];
