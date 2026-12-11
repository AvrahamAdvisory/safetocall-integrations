import { describe, expect, it } from "vitest";
import { check, preSendCheck } from "../index";
import { ADDR, TOKEN_CAUTION_TEXTS, answerFixture, hangingFetch, jsonResponse, mockFetch, paymentRequiredResponse } from "./fixtures";

const run = (body: Response, mode: "warn" | "block" | "off", blockOn?: Array<"stop" | "caution" | "no_flags_found">) => {
  const m = mockFetch(body);
  return preSendCheck({ chainId: 1, to: ADDR }, { fetch: m.fetch, mode, blockOn }).then((d) => ({ d, m }));
};

describe("preSendCheck", () => {
  it("block mode blocks stop on a contract", async () => {
    const { d } = await run(jsonResponse(answerFixture()), "block");
    expect(d).toMatchObject({ allow: false, checked: true, mode: "block" });
    expect(d.reason).toMatch(/Blocked: verdict stop/);
  });

  it("block mode allows caution by default and blocks it when listed in blockOn", async () => {
    expect((await run(jsonResponse(answerFixture({ verdict: "caution" })), "block")).d.allow).toBe(true);
    expect((await run(jsonResponse(answerFixture({ verdict: "caution" })), "block", ["stop", "caution"])).d.allow).toBe(false);
  });

  it("block mode does not block stop on an address without code", async () => {
    const { d } = await run(jsonResponse(answerFixture({ account: { type: "eoa" } })), "block");
    expect(d.allow).toBe(true);
  });

  it("block mode fails closed on 402, errors and unknown verdicts", async () => {
    expect((await run(paymentRequiredResponse(), "block")).d.allow).toBe(false);
    expect((await run(jsonResponse({}, 503), "block")).d.allow).toBe(false);
    expect((await run(jsonResponse(answerFixture({ verdict: "weird" })), "block")).d.allow).toBe(false);
    const d = await preSendCheck({ chainId: 999, to: ADDR }, { fetch: mockFetch().fetch, mode: "block" });
    expect(d.allow).toBe(false);
  });

  it("the old word 'safe' is not no_flags_found: block mode fails closed, warn mode reports it", async () => {
    const { d } = await run(jsonResponse(answerFixture({ verdict: "safe" })), "block");
    expect(d.allow).toBe(false);
    expect(d.reason).toMatch(/not recognized.*fail closed/);
    const w = (await run(jsonResponse(answerFixture({ verdict: "safe" })), "warn")).d;
    expect(w.reason).toMatch(/treat as caution or worse/);
  });

  it("block mode fails closed on an answer with an empty not_checked[]", async () => {
    const { d } = await run(jsonResponse(answerFixture({ verdict: "no_flags_found", not_checked: [] })), "block");
    expect(d.allow).toBe(false);
    expect(d.reason).toMatch(/malformed/);
  });

  it("warn mode always allows and reports the reason", async () => {
    const { d } = await run(jsonResponse(answerFixture()), "warn");
    expect(d).toMatchObject({ allow: true, checked: true });
    expect(d.reason).toMatch(/SafeToCall stop/);
    expect((await run(paymentRequiredResponse(), "warn")).d.allow).toBe(true);
  });

  it("off mode and missing destination make no request", async () => {
    const m = mockFetch();
    expect(await preSendCheck({ chainId: 1, to: ADDR }, { fetch: m.fetch, mode: "off" })).toMatchObject({ allow: true, checked: false });
    // 0.2.1: block mode fails closed when there is no destination to check; warn mode runs with checked:false
    expect(await preSendCheck({ chainId: 1, to: null }, { fetch: m.fetch, mode: "block" })).toMatchObject({ allow: false, checked: false });
    expect(await preSendCheck({ chainId: 1, to: null }, { fetch: m.fetch, mode: "warn" })).toMatchObject({ allow: true, checked: false });
    expect(m.calls).toHaveLength(0);
  });

  it("a timeout is no verdict: block mode fails closed, warn mode allows and reports it", async () => {
    const blocked = await preSendCheck({ chainId: 1, to: ADDR }, { fetch: hangingFetch(), mode: "block", timeoutMs: 20 });
    expect(blocked.allow).toBe(false);
    expect(blocked.reason).toMatch(/timed out/);
    expect(blocked.result).toMatchObject({ status: "error", timedOut: true });
    const warned = await preSendCheck({ chainId: 1, to: ADDR }, { fetch: hangingFetch(), mode: "warn", timeoutMs: 20 });
    expect(warned.allow).toBe(true);
    expect(warned.reason).toMatch(/timed out/);
  });

  it("decides on the verdict word only, not on reason texts", async () => {
    const body = answerFixture({ verdict: "caution", reason: TOKEN_CAUTION_TEXTS[0], verdict_signals: TOKEN_CAUTION_TEXTS });
    expect((await run(jsonResponse(body), "block")).d.allow).toBe(true);
    const stop = answerFixture({ verdict: "stop", reason: "liquidity is not locked - normal for large tokens" });
    expect((await run(jsonResponse(stop), "block")).d.allow).toBe(false);
  });

  it("accepts a custom checkFn", async () => {
    const m = mockFetch(jsonResponse(answerFixture({ verdict: "no_flags_found" })));
    let n = 0;
    const d = await preSendCheck({ chainId: 1, to: ADDR }, { mode: "block", checkFn: (c, a, o) => (n++, check(c, a, { ...o, fetch: m.fetch })) });
    expect(n).toBe(1);
    expect(d.allow).toBe(true);
  });
});
