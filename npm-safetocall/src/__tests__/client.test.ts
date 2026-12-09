import { privateKeyToAccount } from "viem/accounts";
import { verifyMessage } from "viem";
import { describe, expect, it } from "vitest";
import { check, createClient, freeTierMessage, normalizeAnswer, verifyAnswer, verifySignature } from "../index";
import { ADDR, answerFixture, exampleAnswerV02, IMPL, jsonResponse, mockFetch, paymentRequiredResponse, SAFE, TIMELOCK } from "./fixtures";

const TEST_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // well-known test key, no funds

describe("check", () => {
  it("GETs /v1/contract/{chain}/{address}?days and returns the normalized answer", async () => {
    const m = mockFetch(jsonResponse(answerFixture()));
    const r = await check(1, ADDR, { fetch: m.fetch, days: 30, apiUrl: "http://localhost:9/" });
    expect(m.calls[0].url).toBe(`http://localhost:9/v1/contract/1/${ADDR}?days=30`);
    expect(m.calls[0].init?.method).toBe("GET");
    expect(r.status).toBe("answer");
    if (r.status !== "answer") return;
    expect(r.answer.verdict).toBe("stop");
    expect(r.answer.not_checked).toEqual(["logic bugs", "phishing / malware"]);
    expect(r.answer.highlights.code_changes).toMatchObject({ upgradeable: true, implementation: IMPL, upgraded_last_7d: true });
    expect(r.answer.highlights.queued_changes?.operations[0]).toMatchObject({
      call: "upgradeTo(address)",
      eta_in_hours: 20.5,
      timelock: TIMELOCK,
      status: "pending",
    });
    expect(r.answer.highlights.who_can_change_it).toEqual([
      { address: SAFE, kind: "safe-multisig", safe_threshold: "3/5", single_key: false },
    ]);
    expect(r.answer.signature).toBeDefined();
    expect(r.raw.verdict).toBe("stop");
    expect(Object.keys(r.answer).slice(0, 5)).toEqual(["verdict", "verdict_meaning", "reason", "checked_at_block", "highlights"]);
    expect(r.answer.evidence[0]).toEqual({ label: "address", what: "address", url: `https://etherscan.io/address/${ADDR}` });
  });

  it("parses the final signed v0.2 example answer through check()", async () => {
    const example = exampleAnswerV02();
    const m = mockFetch(jsonResponse(example));
    const r = await check(1, "0xE30Dca3047B37dc7d88849dE4A4Dc07937ad5Ab3", { fetch: m.fetch });
    if (r.status !== "answer") throw new Error("expected answer");
    const a = r.answer;
    expect(a.verdict).toBe("caution");
    expect(a.malformed).toBeUndefined();
    expect(a.reason).toBe(example.reason);
    expect(a.checked_at_block).toBe(example.checked_at_block);
    expect(a.not_checked).toEqual(example.not_checked);
    expect(a.not_checked.length).toBeGreaterThan(0);
    expect(a.signature?.scheme).toBe("EIP-191 personal_sign");
    expect(a.signature?.signer).toBe("0x78585402AD09c20c006dF142ab7d7054B5B4B31f");
    expect(JSON.parse(a.signature!.message)).toMatchObject({ verdict: "caution", block: example.checked_at_block, schema: "safetocall/v0.2" });
    expect(a.billing?.tier).toBe("free");
    expect(a.evidence[0].label).toBe("address");
    expect(a.evidence[0].what).toBe("address");
    expect(r.raw).toEqual(example);
  });

  it("does not map the old word 'safe' to no_flags_found (unrecognized, fail closed)", () => {
    const a = normalizeAnswer(answerFixture({ verdict: "safe" }));
    expect(a.verdict).toBeNull();
    expect(a.verdict).not.toBe("no_flags_found");
    expect(a.verdict_as_returned).toBe("safe");
    expect(a.verdict_meaning).toMatch(/not recognized/);
    expect(normalizeAnswer(answerFixture({ verdict: "No_Flags_Found" })).verdict).toBeNull();
  });

  it("treats a missing or empty not_checked[] as malformed (verdict null)", () => {
    const raw = answerFixture({ verdict: "no_flags_found" });
    delete raw.not_checked;
    expect(normalizeAnswer(raw)).toMatchObject({ verdict: null, malformed: /not_checked/ });
    expect(normalizeAnswer(answerFixture({ verdict: "no_flags_found", not_checked: [] })).verdict).toBeNull();
  });

  it("rejects a token no_flags_found without token.checks_passed === true", () => {
    const tok = (checks_passed: unknown) =>
      normalizeAnswer(answerFixture({ verdict: "no_flags_found", token: { is_erc20: true, checks_passed, checks_not_passed: [] } }));
    expect(tok(true).verdict).toBe("no_flags_found");
    expect(tok(false)).toMatchObject({ verdict: null, malformed: /checks_passed/ });
    expect(tok(undefined).verdict).toBeNull();
  });

  it("returns HTTP 402 as data, nothing charged", async () => {
    const m = mockFetch(paymentRequiredResponse());
    const r = await check(8453, ADDR, { fetch: m.fetch });
    expect(r).toMatchObject({ status: "payment_required", charged: false });
    if (r.status !== "payment_required") return;
    expect(r.paymentOptions[0]).toMatchObject({ network: "eip155:8453", amount: "20000" });
    expect(r.freeTier).toMatch(/5\/day/);
  });

  it("rejects bad input locally without any request", async () => {
    const m = mockFetch();
    expect(await check(999, ADDR, { fetch: m.fetch })).toMatchObject({ status: "error", charged: false });
    expect(await check(1, "0x123", { fetch: m.fetch })).toMatchObject({ status: "error", charged: false });
    expect(await check(1, ADDR, { fetch: m.fetch, days: 0 })).toMatchObject({ status: "error" });
    expect(m.calls).toHaveLength(0);
  });

  it("maps 400/503 to not-charged errors and other codes to charged:null", async () => {
    const m = mockFetch(jsonResponse({ error: "x" }, 400), jsonResponse({ error: "y" }, 503), jsonResponse({}, 500));
    expect(await check(1, ADDR, { fetch: m.fetch })).toMatchObject({ status: "error", httpStatus: 400, charged: false });
    expect(await check(1, ADDR, { fetch: m.fetch })).toMatchObject({ status: "error", httpStatus: 503, charged: false });
    expect(await check(1, ADDR, { fetch: m.fetch })).toMatchObject({ status: "error", httpStatus: 500, charged: null });
  });

  it("reads evidence label first, then what, and returns {label, what, url}", async () => {
    const evidence = [{ label: "a", what: "b", url: "u1" }, { what: "proxy implementation", url: "u2" }, "x"];
    const r = await check(1, ADDR, { fetch: mockFetch(jsonResponse(answerFixture({ evidence }))).fetch });
    if (r.status !== "answer") throw new Error("expected answer");
    expect(r.answer.evidence).toEqual([
      { label: "a", what: "a", url: "u1" },
      { label: "proxy implementation", what: "proxy implementation", url: "u2" },
    ]);
  });

  it("returns network failures as data", async () => {
    const m = mockFetch(new Error("ECONNREFUSED"));
    expect(await check(1, ADDR, { fetch: m.fetch })).toMatchObject({ status: "error", message: /ECONNREFUSED/ });
  });

  it("sends a valid free-tier header signed by the signer", async () => {
    const account = privateKeyToAccount(TEST_KEY);
    const m = mockFetch(jsonResponse(answerFixture(), 200, { "x-safetocall-free-remaining": "4" }));
    const now = () => new Date("2026-12-09T12:00:00Z");
    const r = await check(1, ADDR, { fetch: m.fetch, freeTierSigner: account, now });
    const header = (m.calls[0].init?.headers as Record<string, string>)["X-SafeToCall-Free"];
    const [address, day, signature] = header.split(":");
    expect(address).toBe(account.address);
    expect(day).toBe("2026-12-09");
    const ok = await verifyMessage({
      address: account.address,
      message: freeTierMessage(account.address, day),
      signature: signature as `0x${string}`,
    });
    expect(ok).toBe(true);
    expect(r).toMatchObject({ status: "answer", freeTierRemaining: 4 });
  });

  it("does not send a free-tier header for a non-checksummed signer address", async () => {
    const account = privateKeyToAccount(TEST_KEY);
    const lower = { address: account.address.toLowerCase(), signMessage: account.signMessage };
    const m = mockFetch(paymentRequiredResponse());
    const r = await check(1, ADDR, { fetch: m.fetch, freeTierSigner: lower });
    expect((m.calls[0].init?.headers as Record<string, string>)["X-SafeToCall-Free"]).toBeUndefined();
    expect(r).toMatchObject({ status: "payment_required", freeTierRejected: /EIP-55/ });
  });

  it("createClient binds defaults and verifyAnswer POSTs the raw answer to /v1/verify", async () => {
    const m = mockFetch(jsonResponse(answerFixture()), jsonResponse({ valid: true }));
    const c = createClient({ fetch: m.fetch, apiUrl: "http://localhost:9" });
    const r = await c.check(1, ADDR);
    if (r.status !== "answer") throw new Error("expected answer");
    expect(await c.verifyAnswer(r.raw)).toEqual({ valid: true });
    expect(m.calls[1].url).toBe("http://localhost:9/v1/verify");
    expect(JSON.parse(String(m.calls[1].init?.body))).toEqual(r.raw);
    const failing = mockFetch(jsonResponse({}, 500));
    expect(await verifyAnswer(r.raw, { fetch: failing.fetch })).toMatchObject({ valid: false });
  });

  it("verifySignature GETs /v1/verify with message and signature", async () => {
    const sig = exampleAnswerV02().signature as { message: string; signature: string };
    const m = mockFetch(jsonResponse({ valid: true, service_signer: "0x78585402AD09c20c006dF142ab7d7054B5B4B31f" }));
    expect(await verifySignature(sig.message, sig.signature, { fetch: m.fetch, apiUrl: "http://localhost:9" })).toMatchObject({ valid: true });
    const u = new URL(m.calls[0].url);
    expect(u.pathname).toBe("/v1/verify");
    expect(u.searchParams.get("message")).toBe(sig.message);
    expect(u.searchParams.get("signature")).toBe(sig.signature);
    expect(m.calls[0].init?.method).toBe("GET");
  });
});
