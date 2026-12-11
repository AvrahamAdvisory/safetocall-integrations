/** Offline tests: every path of the gate, with mocked SafeToCall answers (no network). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { check, type CheckResult } from "safetocall";
import { parseEther, type Address } from "viem";
import { checkThenSend, presetLimit, type Outcome, type Sender } from "../src/checkThenSend.js";

const ADDR = "0x1111111111111111111111111111111111111111" as Address;
const answer = (verdict: unknown, extra: Record<string, unknown> = {}) => ({
  verdict,
  reason: `test ${String(verdict)}`,
  not_checked: ["business logic bugs (not an audit)"],
  ...extra,
});

/** A check function that runs the real client against a mocked fetch. */
function mocked(respond: () => Response | Promise<Response>) {
  const calls: unknown[] = [];
  const fetchMock = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body });
    assert.ok(String(url).startsWith("https://api.test/"), "tests must not reach a real host");
    return respond();
  }) as typeof fetch;
  const checkFn = (chainId: number, address: string): Promise<CheckResult> =>
    check(chainId, address, { fetch: fetchMock, route: "free", apiUrl: "https://api.test" });
  return { checkFn, calls };
}
const rpc = (data: unknown, isError = false, status = 200) => () =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(data) }], isError } }), {
    status,
    headers: { "content-type": "application/json" },
  });

async function run(respond: () => Response | Promise<Response>, approve?: () => boolean, value = parseEther("0.01"), chainId = 8453) {
  const sends: unknown[] = [];
  const human: Outcome[] = [];
  const wallet: Sender = { sendTransaction: async (tx) => (sends.push(tx), null) };
  const m = mocked(respond);
  const outcome = await checkThenSend(wallet, { chainId, to: ADDR, value }, { approve, onHuman: (o) => human.push(o), check: { checkFn: m.checkFn } });
  return { outcome, sends, human, calls: m.calls };
}

test("stop: refused with the reason, cannot be approved", async () => {
  const r = await run(rpc(answer("stop")), () => true);
  assert.equal(r.outcome.sent, false);
  assert.equal(r.outcome.status, "refused_stop");
  assert.match(r.outcome.reason, /test stop/);
  assert.equal(r.sends.length, 0);
  assert.equal(r.human.length, 1);
});

test("caution: not sent without approval", async () => {
  const r = await run(rpc(answer("caution")));
  assert.equal(r.outcome.status, "not_approved");
  assert.equal(r.sends.length, 0);
  assert.equal(r.human.length, 1);
});

test("caution: sent when the human says yes", async () => {
  const r = await run(rpc(answer("caution")), () => true);
  assert.equal(r.outcome.status, "sent");
  assert.equal(r.outcome.verdict, "caution");
  assert.equal(r.sends.length, 1);
});

test("caution: pre-set limit", async () => {
  const limit = presetLimit(parseEther("0.05"));
  const wallet: Sender = { sendTransaction: async () => null };
  const opts = { approve: limit, check: { checkFn: mocked(rpc(answer("caution"))).checkFn } };
  assert.equal((await checkThenSend(wallet, { chainId: 8453, to: ADDR, value: parseEther("0.01") }, opts)).sent, true);
  assert.equal((await checkThenSend(wallet, { chainId: 8453, to: ADDR, value: parseEther("1") }, opts)).sent, false);
});

test("no_flags_found: sent, and not_checked is returned", async () => {
  const r = await run(rpc(answer("no_flags_found")));
  assert.equal(r.outcome.status, "sent");
  assert.deepEqual(r.outcome.notChecked, ["business logic bugs (not an audit)"]);
  assert.equal(r.outcome.needsHuman, false);
  assert.equal(r.human.length, 0);
  assert.equal(r.calls.length, 1);
});

const noVerdict: Record<string, () => Response | Promise<Response>> = {
  timeout: () => Promise.reject(new DOMException("mocked timeout", "TimeoutError")),
  network: () => Promise.reject(new TypeError("mocked network failure")),
  http429: rpc(answer("no_flags_found"), false, 429),
  tool_error: rpc({ error: "limit reached" }, true),
  verdict_safe: rpc(answer("safe")),
  empty_not_checked: rpc({ verdict: "no_flags_found", reason: "x", not_checked: [] }),
  complete_false: rpc(answer("no_flags_found", { complete: false })),
};
for (const [name, respond] of Object.entries(noVerdict)) {
  test(`no verdict (${name}): goes to the human, never a silent pass`, async () => {
    const r = await run(respond, () => true); // even an approver that says yes
    assert.equal(r.outcome.sent, false);
    assert.equal(r.outcome.status, "no_verdict");
    assert.equal(r.outcome.needsHuman, true);
    assert.equal(r.sends.length, 0);
    assert.equal(r.human.length, 1);
  });
}

test("unsupported chain: not sent, no request", async () => {
  const r = await run(rpc(answer("no_flags_found")), () => true, 0n, 84532);
  assert.equal(r.outcome.status, "no_verdict");
  assert.equal(r.sends.length, 0);
  assert.equal(r.calls.length, 0);
});
