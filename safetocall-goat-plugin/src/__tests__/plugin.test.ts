// Tests run against the built bundle (dist/), because tsup+swc emits the decorator metadata GOAT's @Tool needs.
import { readFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { verifyMessage } from "viem";
import { describe, expect, it, vi } from "vitest";
// @ts-ignore - built output
import * as built from "../../dist/index.mjs";

const { safetocall, normalizeVerdict, CHECK_CONTRACT_DESCRIPTION } = built as typeof import("../index");

const ADDR = "0x1234567890AbcdEF1234567890aBcdef12345678";
const ANSWER = {
    schema: "safetocall/v0.2",
    verdict: "no_flags_found",
    reason: "no warning signal in checked items",
    checked_at_block: 77,
    evidence: Array.from({ length: 10 }, (_, i) => ({ label: `e${i}`, url: `u${i}` })),
    not_checked: ["logic bugs"],
    unknowns: [],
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

function wallet(chain: { type: string; id?: number } = { type: "evm", id: 8453 }, key = generatePrivateKey()) {
    const account = privateKeyToAccount(key);
    return {
        account,
        getAddress: () => account.address.toLowerCase(),
        getChain: () => chain,
        signMessage: vi.fn(async (message: string) => ({ signature: await account.signMessage({ message }) })),
        balanceOf: vi.fn(),
        getCoreTools: () => [],
    };
}

async function tool(options: Record<string, unknown>, w = wallet()) {
    const tools = await safetocall(options as never).getTools(w as never);
    expect(tools).toHaveLength(1);
    return { t: tools[0], w };
}

describe("safetocall GOAT plugin", () => {
    it("exposes one tool with a factual description", async () => {
        const { t } = await tool({});
        expect(t.name).toBe("safetocall_check_contract_before_send");
        expect(t.description).toBe(CHECK_CONTRACT_DESCRIPTION);
        expect(t.description).not.toMatch(/\b(always|must|should|prefer|recommend)\b/i);
        expect(t.description).not.toMatch(/\bsafe\b/i);
        expect(t.parameters.safeParse({ address: "0x12" }).success).toBe(false);
        expect(t.parameters.safeParse({ address: ADDR, days: 400 }).success).toBe(false);
    });

    it("supports EVM chains only", () => {
        const p = safetocall();
        expect(p.supportsChain({ type: "evm", id: 1 } as never)).toBe(true);
        expect(p.supportsChain({ type: "solana" } as never)).toBe(false);
    });

    it("checks the contract and returns the normalized answer", async () => {
        const f = vi.fn().mockResolvedValue(response(200, ANSWER));
        const { t } = await tool({ fetch: f });
        const out = (await t.execute({ address: ADDR, chainId: 1, days: 30 })) as Record<string, unknown>;
        expect(f.mock.calls[0][0]).toBe(`https://safetocall.xyz/v1/contract/1/${ADDR}?days=30`);
        expect(f.mock.calls[0][1].redirect).toBe("manual");
        expect(out.verdict).toBe("no_flags_found");
        expect(out.not_checked).toEqual(["logic bugs"]);
        expect((out.evidence as unknown[]).length).toBe(8);
        expect(out.evidence_truncated).toBe(2);
        expect(out.request).toEqual({ chain_id: 1, address: ADDR, days: 30 });
    });

    it("uses the wallet chain when chainId is omitted and a custom API URL", async () => {
        const f = vi.fn().mockResolvedValue(response(200, ANSWER));
        const { t } = await tool({ fetch: f, apiUrl: "http://127.0.0.1:8402/" });
        await t.execute({ address: ADDR });
        expect(f.mock.calls[0][0]).toBe(`http://127.0.0.1:8402/v1/contract/8453/${ADDR}`);
    });

    it("does not map the old word 'safe' to no_flags_found", async () => {
        const f = vi.fn().mockResolvedValue(response(200, { ...ANSWER, verdict: "safe" }));
        const { t } = await tool({ fetch: f });
        const out = (await t.execute({ address: ADDR, chainId: 1 })) as Record<string, unknown>;
        expect(out.verdict).toBeNull();
        expect(out.verdict_as_returned).toBe("safe");
        expect(out.verdict_meaning).toMatch(/caution or worse/);
        expect(normalizeVerdict("stop")).toEqual({ verdict: "stop" });
        expect(normalizeVerdict("safe")).toEqual({ verdict: null, asReturned: "safe" });
    });

    it("treats a missing or empty not_checked[] as malformed (verdict null)", async () => {
        const f = vi
            .fn()
            .mockResolvedValueOnce(response(200, { ...ANSWER, not_checked: undefined }))
            .mockResolvedValueOnce(response(200, { ...ANSWER, not_checked: [] }));
        const { t } = await tool({ fetch: f });
        for (let i = 0; i < 2; i++) {
            const out = (await t.execute({ address: ADDR, chainId: 1 })) as Record<string, unknown>;
            expect(out.verdict).toBeNull();
            expect(out.malformed).toMatch(/not_checked/);
        }
    });

    it("parses the final signed v0.2 example answer", async () => {
        const example = JSON.parse(readFileSync(new URL("./example_answer_v0_2.json", import.meta.url), "utf8"));
        const f = vi.fn().mockResolvedValue(response(200, example));
        const { t } = await tool({ fetch: f });
        const out = (await t.execute({ address: "0xE30Dca3047B37dc7d88849dE4A4Dc07937ad5Ab3", chainId: 1 })) as Record<string, any>;
        expect(out.verdict).toBe("caution");
        expect(out.malformed).toBeUndefined();
        expect(out.reason).toBe(example.reason);
        expect(out.checked_at_block).toBe(example.checked_at_block);
        expect(out.not_checked).toEqual(example.not_checked);
        expect(out.signature).toEqual(example.signature);
        expect(out.billing.tier).toBe("internal");
        expect(out.evidence[0]).toEqual({ label: "address", what: "address", url: example.evidence[0].url });
    });

    it("returns HTTP 402 requirements as data", async () => {
        const req = { x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:8453", amount: "20000", asset: "USDC", payTo: "0x2" }] };
        const f = vi.fn().mockResolvedValue(
            response(402, {}, { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(req)).toString("base64") }),
        );
        const { t } = await tool({ fetch: f });
        const out = (await t.execute({ address: ADDR, chainId: 1 })) as Record<string, unknown>;
        expect(out).toMatchObject({ error: true, status: 402 });
        expect(out.paymentOptions).toEqual([{ scheme: "exact", network: "eip155:8453", amount: "20000", asset: "USDC", payTo: "0x2" }]);
    });

    it.each([
        [400, "unsupported chain"],
        [503, "not charged"],
        [500, "HTTP 500"],
    ])("describes HTTP %i", async (status, text) => {
        const f = vi.fn().mockResolvedValue(response(status, { error: "x" }));
        const { t } = await tool({ fetch: f });
        const out = (await t.execute({ address: ADDR, chainId: 1 })) as Record<string, string>;
        expect(out.message).toContain(text);
    });

    it("returns a timeout as an error without a verdict", async () => {
        const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
        const f = vi.fn().mockRejectedValue(timeout);
        const { t } = await tool({ fetch: f });
        const out = (await t.execute({ address: ADDR, chainId: 1 })) as Record<string, unknown>;
        expect(out).toMatchObject({ error: true, timedOut: true });
        expect(out.verdict).toBeUndefined();
    });

    it("reads evidence label first, then what", async () => {
        const evidence = [{ label: "a", what: "b", url: "u1" }, { what: "proxy implementation", url: "u2" }];
        const f = vi.fn().mockResolvedValue(response(200, { ...ANSWER, evidence }));
        const { t } = await tool({ fetch: f });
        const out = (await t.execute({ address: ADDR, chainId: 1 })) as Record<string, unknown>;
        expect(out.evidence).toEqual([
            { label: "a", what: "a", url: "u1" },
            { label: "proxy implementation", what: "proxy implementation", url: "u2" },
        ]);
    });

    it("reports network errors and non-EVM wallets without throwing", async () => {
        const f = vi.fn().mockRejectedValue(new Error("ECONNREFUSED"));
        const { t } = await tool({ fetch: f });
        expect(await t.execute({ address: ADDR, chainId: 1 })).toMatchObject({ error: true, details: "ECONNREFUSED" });
        const { t: t2 } = await tool({ fetch: f }, wallet({ type: "solana" }));
        expect(await t2.execute({ address: ADDR })).toMatchObject({ message: "Chain id not available" });
    });

    it("signs a verifiable free-tier header with the checksummed address once per day", async () => {
        const f = vi.fn().mockResolvedValue(response(200, ANSWER, { "X-SafeToCall-Free-Remaining": "3" }));
        const w = wallet();
        const { t } = await tool({ fetch: f, useFreeTier: true, now: () => new Date("2026-12-09T05:00:00Z") }, w);
        const out = (await t.execute({ address: ADDR, chainId: 1 })) as Record<string, unknown>;
        await t.execute({ address: ADDR, chainId: 1 });
        const header = f.mock.calls[0][1].headers["X-SafeToCall-Free"] as string;
        const [addr, day, sig] = header.split(":");
        expect(addr).toBe(w.account.address);
        expect(day).toBe("2026-12-09");
        expect(
            await verifyMessage({ address: w.account.address, message: `SafeToCall free tier|${w.account.address}|2026-12-09`, signature: sig as `0x${string}` }),
        ).toBe(true);
        expect(w.signMessage).toHaveBeenCalledTimes(1);
        expect(out.free_tier_remaining_today).toBe(3);
    });

    it("package.json has no install scripts", () => {
        const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
        for (const s of ["preinstall", "install", "postinstall", "prepare", "prepublish"]) expect(pkg.scripts?.[s]).toBeUndefined();
    });
});
