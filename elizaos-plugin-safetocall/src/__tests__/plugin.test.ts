import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, IAgentRuntime, Memory } from "@elizaos/core";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { verifyMessage } from "viem";

const x402 = vi.hoisted(() => ({
  client: { setSpendControls: vi.fn(), registerPolicy: vi.fn() },
  payingFetch: vi.fn(),
}));
vi.mock("@x402/fetch", () => ({
  x402Client: vi.fn(() => x402.client),
  wrapFetchWithPayment: vi.fn(() => x402.payingFetch),
}));
vi.mock("@x402/evm/exact/client", () => ({ registerExactEvmScheme: vi.fn() }));

import safeToCallPlugin, {
  chainFromText,
  createCheckContractAction,
  guardAction,
  guardPlugin,
  normalizeVerdict,
  SafeToCallClient,
} from "../index";

const ADDR = "0x1234567890AbcdEF1234567890aBcdef12345678";

const ANSWER = {
  schema: "safetocall/v0.2",
  verdict: "no_flags_found",
  reason: "no warning signal in checked items",
  checked_at_block: 123,
  evidence: [{ label: "address", what: "address", url: "https://basescan.org/address/0x" }],
  not_checked: ["logic bugs"],
  unknowns: [],
  account: { type: "contract" },
};

function response(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k: string) => h.get(k.toLowerCase()) ?? null },
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  } as unknown as Response;
}

function runtime(settings: Record<string, string> = {}): IAgentRuntime {
  return { getSetting: (k: string) => settings[k] } as unknown as IAgentRuntime;
}

function memory(text: string): Memory {
  return { content: { text } } as unknown as Memory;
}

describe("CHECK_CONTRACT_BEFORE_SEND", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock = vi.fn();
  });

  it("validates only messages with an address", async () => {
    const action = createCheckContractAction({ fetch: fetchMock as unknown as typeof fetch });
    expect(await action.validate(runtime(), memory(`check ${ADDR}`))).toBe(true);
    expect(await action.validate(runtime(), memory("check my contract"))).toBe(false);
  });

  it("checks the contract on the named chain and reports the verdict", async () => {
    fetchMock.mockResolvedValue(response(200, ANSWER));
    const callback = vi.fn();
    const action = createCheckContractAction({ fetch: fetchMock as unknown as typeof fetch });

    const result = await action.handler(runtime(), memory(`check ${ADDR} on base mainnet`), undefined, {}, callback);

    expect(fetchMock.mock.calls[0][0]).toBe(`https://safetocall.xyz/v1/contract/8453/${ADDR}`);
    expect(result).toMatchObject({ success: true, values: { safetocallVerdict: "no_flags_found" } });
    const text = callback.mock.calls[0][0].text as string;
    expect(text).toContain("SafeToCall no_flags_found");
    expect(text).toContain("block 123");
    expect(text).toContain("Not checked: logic bugs");
  });

  it("does not map the old word 'safe' to no_flags_found", async () => {
    fetchMock.mockResolvedValue(response(200, { ...ANSWER, verdict: "safe" }));
    const callback = vi.fn();
    const action = createCheckContractAction({ fetch: fetchMock as unknown as typeof fetch });
    const result = (await action.handler(runtime(), memory(`check ${ADDR} on ethereum`), undefined, {}, callback)) as unknown as {
      values: Record<string, unknown>;
      data: { result: { answer: Record<string, unknown> } };
    };
    expect(result.data.result.answer.verdict).toBeNull();
    expect(result.data.result.answer.verdict_as_returned).toBe("safe");
    expect(result.values.safetocallVerdict).not.toBe("no_flags_found");
    expect(callback.mock.calls[0][0].text).toContain('unrecognized verdict "safe"');
    expect(normalizeVerdict("safe")).toEqual({ verdict: null, asReturned: "safe" });
  });

  it("treats a missing or empty not_checked[] as malformed", async () => {
    fetchMock.mockResolvedValue(response(200, { ...ANSWER, not_checked: undefined }));
    const action = createCheckContractAction({ fetch: fetchMock as unknown as typeof fetch });
    const result = (await action.handler(runtime(), memory(`check ${ADDR} on ethereum`), undefined, {})) as unknown as {
      data: { result: { answer: Record<string, unknown> } };
    };
    expect(result.data.result.answer).toMatchObject({ verdict: null, malformed: expect.stringContaining("not_checked") });
    fetchMock.mockResolvedValue(response(200, { ...ANSWER, not_checked: [] }));
    const r2 = (await action.handler(runtime(), memory(`check ${ADDR} on ethereum`), undefined, {})) as unknown as {
      data: { result: { answer: Record<string, unknown> } };
    };
    expect(r2.data.result.answer.verdict).toBeNull();
  });

  it("rejects a token no_flags_found without token.checks_passed === true", async () => {
    fetchMock.mockResolvedValue(response(200, { ...ANSWER, token: { is_erc20: true, checks_passed: false, checks_not_passed: ["simulation"] } }));
    const action = createCheckContractAction({ fetch: fetchMock as unknown as typeof fetch });
    const result = (await action.handler(runtime(), memory(`check ${ADDR} on ethereum`), undefined, {})) as unknown as {
      data: { result: { answer: Record<string, unknown> } };
    };
    expect(result.data.result.answer).toMatchObject({ verdict: null, malformed: expect.stringContaining("checks_passed") });
  });

  it("parses the final signed v0.2 example answer", async () => {
    const example = JSON.parse(readFileSync(new URL("./example_answer_v0_2.json", import.meta.url), "utf8"));
    fetchMock.mockResolvedValue(response(200, example));
    const callback = vi.fn();
    const action = createCheckContractAction({ fetch: fetchMock as unknown as typeof fetch });
    const result = (await action.handler(
      runtime(), memory("check 0xE30Dca3047B37dc7d88849dE4A4Dc07937ad5Ab3 on ethereum"), undefined, {}, callback,
    )) as unknown as { values: Record<string, unknown>; data: { result: { answer: Record<string, any> } } };
    const a = result.data.result.answer;
    expect(result.values.safetocallVerdict).toBe("caution");
    expect(a.verdict).toBe("caution");
    expect(a.malformed).toBeUndefined();
    expect(a.reason).toBe(example.reason);
    expect(a.checked_at_block).toBe(example.checked_at_block);
    expect(a.not_checked).toEqual(example.not_checked);
    expect(a.signature).toMatchObject({ scheme: "EIP-191 personal_sign", signer: example.signature.signer });
    expect(a.signature.signature).toBe(example.signature.signature);
    expect(a.billing.tier).toBe("free");
    expect(a.evidence[0]).toEqual({ label: "address", what: "address", url: example.evidence[0].url });
    const text = callback.mock.calls[0][0].text as string;
    expect(text).toContain("SafeToCall caution");
    expect(text).toContain(`block ${example.checked_at_block}`);
    expect(text).toContain("Not checked: business logic");
  });

  it("returns HTTP 402 as data without paying", async () => {
    const required = { x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:8453", amount: "20000", asset: "USDC", payTo: "0x2" }] };
    fetchMock.mockResolvedValue(
      response(402, {}, { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(required)).toString("base64") }),
    );
    const callback = vi.fn();
    const action = createCheckContractAction({ fetch: fetchMock as unknown as typeof fetch });
    const result = await action.handler(runtime(), memory(`check ${ADDR} on base`), undefined, {}, callback);

    expect(result).toMatchObject({ success: false, error: "payment required" });
    expect(callback.mock.calls[0][0].text).toContain("HTTP 402");
    expect(callback.mock.calls[0][0].text).toContain("nothing was charged");
    expect(x402.payingFetch).not.toHaveBeenCalled();
  });

  it("asks for the chain when none is named and no default is set", async () => {
    const callback = vi.fn();
    const action = createCheckContractAction({ fetch: fetchMock as unknown as typeof fetch });
    const result = await action.handler(runtime(), memory(`check ${ADDR}`), undefined, {}, callback);
    expect(result).toMatchObject({ success: false, error: "no chain" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses SAFETOCALL_DEFAULT_CHAIN_ID, SAFETOCALL_API_URL and options", async () => {
    fetchMock.mockResolvedValue(response(200, ANSWER));
    const action = createCheckContractAction({ fetch: fetchMock as unknown as typeof fetch });
    const rt = runtime({ SAFETOCALL_DEFAULT_CHAIN_ID: "42161", SAFETOCALL_API_URL: "http://127.0.0.1:8402/" });
    await action.handler(rt, memory(`check ${ADDR}`), undefined, {});
    expect(fetchMock.mock.calls[0][0]).toBe(`http://127.0.0.1:8402/v1/contract/42161/${ADDR}`);

    await action.handler(rt, memory("check it"), undefined, { contractAddress: ADDR, chainId: 10, days: 30 });
    expect(fetchMock.mock.calls[1][0]).toBe(`http://127.0.0.1:8402/v1/contract/10/${ADDR}?days=30`);
  });

  it.each([
    [400, "unsupported chain"],
    [503, "Chain data unavailable"],
  ])("describes HTTP %i", async (status, text) => {
    fetchMock.mockResolvedValue(response(status, { error: "x" }));
    const callback = vi.fn();
    const action = createCheckContractAction({ fetch: fetchMock as unknown as typeof fetch });
    const result = await action.handler(runtime(), memory(`check ${ADDR} on polygon`), undefined, {}, callback);
    expect(result).toMatchObject({ success: false });
    expect(callback.mock.calls[0][0].text).toContain(text);
  });

  it("reports network errors without throwing", async () => {
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));
    const action = createCheckContractAction({ fetch: fetchMock as unknown as typeof fetch });
    const result = await action.handler(runtime(), memory(`check ${ADDR} on bsc`), undefined, {});
    expect(result).toMatchObject({ success: false });
    expect((result as { text: string }).text).toContain("ECONNREFUSED");
  });
});

describe("payment and free tier", () => {
  beforeEach(() => vi.clearAllMocks());

  it("signs a verifiable EIP-191 free-tier header once per UTC day", async () => {
    const key = generatePrivateKey();
    const account = privateKeyToAccount(key);
    const fetchMock = vi.fn().mockResolvedValue(response(200, ANSWER, { "X-SafeToCall-Free-Remaining": "4" }));
    const client = new SafeToCallClient({
      account,
      useFreeTier: true,
      fetch: fetchMock as unknown as typeof fetch,
      now: () => new Date("2026-12-09T12:00:00Z"),
    });
    const r1 = await client.check(1, ADDR);
    await client.check(1, ADDR);

    const header = fetchMock.mock.calls[0][1].headers["X-SafeToCall-Free"] as string;
    const [addr, day, signature] = header.split(":");
    expect(addr).toBe(account.address);
    expect(day).toBe("2026-12-09");
    expect(
      await verifyMessage({
        address: account.address,
        message: `SafeToCall free tier|${account.address}|2026-12-09`,
        signature: signature as `0x${string}`,
      }),
    ).toBe(true);
    expect(fetchMock.mock.calls[1][1].headers["X-SafeToCall-Free"]).toBe(header);
    expect(r1).toMatchObject({ kind: "answer", freeTierRemaining: 4 });
  });

  it("pays through a spend-capped x402 client limited to the configured networks", async () => {
    x402.payingFetch.mockResolvedValue(response(200, ANSWER));
    const client = new SafeToCallClient({
      account: privateKeyToAccount(generatePrivateKey()),
      pay: true,
      maxPaymentUsdc: 0.03,
      fetch: vi.fn() as unknown as typeof fetch,
    });
    const result = await client.check(8453, ADDR);

    expect(result.kind).toBe("answer");
    expect(x402.client.setSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 0.03 });
    const policy = x402.client.registerPolicy.mock.calls[0][0];
    expect(policy(2, [{ network: "eip155:8453" }, { network: "eip155:1" }])).toEqual([{ network: "eip155:8453" }]);
  });

  it("rejects an invalid cap without throwing", async () => {
    const client = new SafeToCallClient({
      account: privateKeyToAccount(generatePrivateKey()),
      pay: true,
      maxPaymentUsdc: -1,
    });
    const result = await client.check(1, ADDR);
    expect(result).toMatchObject({ kind: "error" });
  });
});

describe("pre-send guard", () => {
  const wrapped = (): Action & { handler: ReturnType<typeof vi.fn> } =>
    ({
      name: "EVM_TRANSFER",
      description: "transfer",
      validate: async () => true,
      handler: vi.fn(async () => ({ success: true, text: "sent" })),
    }) as unknown as Action & { handler: ReturnType<typeof vi.fn> };

  it("blocks on stop in block mode", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      response(200, { ...ANSWER, verdict: "stop", reason: "queued code change executes in 3 h" }),
    );
    const inner = wrapped();
    const guarded = guardAction(inner, { mode: "block", fetch: fetchMock as unknown as typeof fetch });
    const callback = vi.fn();
    const result = await guarded.handler(runtime(), memory("send"), undefined, { toAddress: ADDR, chain: "base" }, callback);

    expect(inner.handler).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: false, error: "blocked by SafeToCall guard" });
    expect(callback.mock.calls[0][0].text).toContain("was not run");
  });

  it("fails closed in block mode when the check is unpaid", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(402, {}));
    const inner = wrapped();
    const guarded = guardAction(inner, { mode: "block", fetch: fetchMock as unknown as typeof fetch });
    const result = await guarded.handler(runtime(), memory("send"), undefined, { to: ADDR, chainId: 1 });
    expect(inner.handler).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: false });
  });

  it("treats a timeout as no verdict: block mode fails closed, warn mode runs the action", async () => {
    const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    for (const [mode, runs] of [["block", false], ["warn", true]] as const) {
      const fetchMock = vi.fn().mockRejectedValue(timeout);
      const inner = wrapped();
      const callback = vi.fn();
      const guarded = guardAction(inner, { mode, fetch: fetchMock as unknown as typeof fetch });
      await guarded.handler(runtime(), memory("send"), undefined, { to: ADDR, chainId: 1 }, callback);
      expect(inner.handler.mock.calls.length > 0).toBe(runs);
      expect(callback.mock.calls[0][0].text).toContain("timed out");
    }
  });

  it("decides on the verdict word only, not on token reason texts", async () => {
    const texts = [
      "token: not all token checks passed - deep check recommended: simulation",
      "liquidity owner not determined (ModifyLiquidity logs could not be read)",
      "liquidity is not locked - normal for large tokens",
    ];
    const fetchMock = vi.fn().mockResolvedValue(response(200, { ...ANSWER, verdict: "caution", reason: texts[0], verdict_signals: texts }));
    const inner = wrapped();
    const guarded = guardAction(inner, { mode: "block", fetch: fetchMock as unknown as typeof fetch });
    await guarded.handler(runtime(), memory("send"), undefined, { to: ADDR, chainId: 1 }, vi.fn());
    expect(inner.handler).toHaveBeenCalled();
  });

  it("fails closed in block mode on the old word 'safe' and on a malformed answer", async () => {
    for (const body of [{ ...ANSWER, verdict: "safe" }, { ...ANSWER, not_checked: [] }]) {
      const fetchMock = vi.fn().mockResolvedValue(response(200, body));
      const inner = wrapped();
      const callback = vi.fn();
      const guarded = guardAction(inner, { mode: "block", fetch: fetchMock as unknown as typeof fetch });
      const result = await guarded.handler(runtime(), memory("send"), undefined, { to: ADDR, chainId: 1 }, callback);
      expect(inner.handler).not.toHaveBeenCalled();
      expect(result).toMatchObject({ success: false, error: "blocked by SafeToCall guard" });
    }
  });

  it("warn mode posts an unrecognized verdict and still runs the action", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(200, { ...ANSWER, verdict: "safe" }));
    const inner = wrapped();
    const callback = vi.fn();
    await guardAction(inner, { fetch: fetchMock as unknown as typeof fetch }).handler(
      runtime(), memory("send"), undefined, { to: ADDR, chainId: 1 }, callback,
    );
    expect(inner.handler).toHaveBeenCalledTimes(1);
    expect(callback.mock.calls[0][0].text).toContain("treated as caution or worse");
  });

  it("runs the action on no_flags_found in block mode without posting", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(200, ANSWER));
    const inner = wrapped();
    const callback = vi.fn();
    const guarded = guardAction(inner, { mode: "block", fetch: fetchMock as unknown as typeof fetch });
    const result = await guarded.handler(runtime(), memory("send"), undefined, { to: ADDR, chainId: 1 }, callback);
    expect(inner.handler).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ success: true });
    expect(callback).not.toHaveBeenCalled();
  });

  it("warn mode posts the verdict and still runs the action", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(200, { ...ANSWER, verdict: "stop", reason: "code changed 2 h ago" }));
    const inner = wrapped();
    const callback = vi.fn();
    const guarded = guardAction(inner, { fetch: fetchMock as unknown as typeof fetch });
    await guarded.handler(runtime(), memory(`send to ${ADDR} on base`), undefined, {}, callback);
    expect(inner.handler).toHaveBeenCalledTimes(1);
    expect(callback.mock.calls[0][0].text).toContain("SafeToCall stop");
  });

  it("off mode and missing destinations skip the check", async () => {
    const fetchMock = vi.fn();
    const inner = wrapped();
    await guardAction(inner, { mode: "off", fetch: fetchMock as unknown as typeof fetch }).handler(
      runtime(), memory(`send to ${ADDR} on base`), undefined, {},
    );
    await guardAction(inner, { mode: "block", fetch: fetchMock as unknown as typeof fetch }).handler(
      runtime(), memory("hello"), undefined, {},
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(inner.handler).toHaveBeenCalledTimes(2);
  });

  it("reads the guard mode from SAFETOCALL_GUARD_MODE and wraps whole plugins", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(200, { ...ANSWER, verdict: "stop" }));
    const inner = wrapped();
    const plugin = guardPlugin({ name: "evm", description: "evm", actions: [inner] }, { fetch: fetchMock as unknown as typeof fetch });
    const result = await plugin.actions![0].handler(
      runtime({ SAFETOCALL_GUARD_MODE: "block" }), memory("send"), undefined, { to: ADDR, chainId: 8453 },
    );
    expect(result).toMatchObject({ success: false });
    expect(inner.handler).not.toHaveBeenCalled();
  });
});

describe("metadata and parsing", () => {
  it("has a factual description without instructions or the word safe", () => {
    for (const d of [safeToCallPlugin.description, safeToCallPlugin.actions![0].description]) {
      expect(d).not.toMatch(/\b(always|must|should|prefer|recommend)\b/i);
      expect(d).not.toMatch(/\bsafe\b/i);
    }
  });

  it("package.json has no install scripts", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    for (const s of ["preinstall", "install", "postinstall", "prepare", "prepublish"]) {
      expect(pkg.scripts?.[s]).toBeUndefined();
    }
  });

  it("parses chains", () => {
    expect(chainFromText("on base mainnet")).toBe(8453);
    expect(chainFromText("on arbitrum one")).toBe(42161);
    expect(chainFromText("chain id 10")).toBe(10);
    expect(chainFromText("ethereum")).toBe(1);
    expect(chainFromText("nothing")).toBeUndefined();
    expect(normalizeVerdict("caution")).toEqual({ verdict: "caution" });
  });
});
