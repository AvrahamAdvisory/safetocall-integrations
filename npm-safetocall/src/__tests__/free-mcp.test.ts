import { afterEach, describe, expect, it, vi } from "vitest";
import { check, parseJsonRpc, preSendCheck, usesFreeMcp } from "../index";
import { checkContractTool } from "../ai-sdk";
import { ADDR, mockFetch } from "./fixtures";

const condensed = (verdict: unknown = "caution", extra: Record<string, unknown> = {}) => ({
  verdict,
  reason: `test ${String(verdict)}`,
  not_checked: ["business logic bugs (not an audit)"],
  query: { chain_id: 8453, address: ADDR },
  note: "Condensed free answer",
  ...extra,
});

const rpc = (data: unknown, isError = false, sse = false) => {
  const text = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(data) }], isError } });
  return sse
    ? new Response(`event: message\ndata: ${text}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } })
    : new Response(text, { status: 200, headers: { "content-type": "application/json" } });
};

afterEach(() => vi.unstubAllEnvs());

describe("free MCP route", () => {
  it("is the default with no key, fetch or signer", () => {
    vi.stubEnv("SAFETOCALL_API_KEY", "");
    expect(usesFreeMcp()).toBe(true);
    expect(usesFreeMcp({ apiKey: "stc_live_x" })).toBe(false);
    expect(usesFreeMcp({ fetch: globalThis.fetch })).toBe(false);
    expect(usesFreeMcp({ fetch: globalThis.fetch, route: "free" })).toBe(true);
    expect(usesFreeMcp({ route: "http" })).toBe(false);
    vi.stubEnv("SAFETOCALL_API_KEY", "stc_live_env");
    expect(usesFreeMcp()).toBe(false);
  });

  it("posts a JSON-RPC tools/call and returns the condensed answer", async () => {
    const m = mockFetch(rpc(condensed("stop", { verdict_signals: ["upgrade queued within 48h"] })));
    const r = await check(8453, ADDR, { fetch: m.fetch, route: "free", apiUrl: "https://api.test" });
    expect(m.calls[0].url).toBe("https://api.test/mcp");
    expect(m.calls[0].init?.method).toBe("POST");
    const body = JSON.parse(String(m.calls[0].init?.body));
    expect(body).toMatchObject({ method: "tools/call", params: { name: "check_contract_before_send", arguments: { chain_id: 8453, address: ADDR } } });
    const headers = m.calls[0].init?.headers as Record<string, string>;
    expect(headers.accept).toContain("text/event-stream");
    expect(headers.authorization).toBeUndefined();
    expect(r.status).toBe("answer");
    if (r.status !== "answer") return;
    expect(r.answer.verdict).toBe("stop");
    expect(r.source).toBe("free_mcp");
    expect(r.answer.not_checked.length).toBeGreaterThan(0);
  });

  it("reads an SSE body", async () => {
    const m = mockFetch(rpc(condensed("no_flags_found"), false, true));
    const r = await check(8453, ADDR, { fetch: m.fetch, route: "free" });
    expect(r.status === "answer" && r.answer.verdict).toBe("no_flags_found");
  });

  it("fails closed on 'safe', empty not_checked and tool errors", async () => {
    let r = await check(8453, ADDR, { fetch: mockFetch(rpc(condensed("safe"))).fetch, route: "free" });
    expect(r.status === "answer" && r.answer.verdict).toBe(null);
    r = await check(8453, ADDR, { fetch: mockFetch(rpc({ verdict: "no_flags_found", reason: "x", not_checked: [] })).fetch, route: "free" });
    expect(r.status === "answer" && r.answer.verdict).toBe(null);
    r = await check(8453, ADDR, { fetch: mockFetch(rpc({ error: "free limit reached" }, true)).fetch, route: "free" });
    expect(r).toMatchObject({ status: "error", charged: false });
    expect(r.status === "error" && r.message).toMatch(/SAFETOCALL_API_KEY/);
    const d2 = await preSendCheck(
      { chainId: 8453, to: ADDR },
      { fetch: mockFetch(rpc({ error: "limit" }, true)).fetch, mode: "block", checkFn: (c, a, o) => check(c, a, { ...o, route: "free" }) },
    );
    expect(d2.allow).toBe(false);
  });

  it("handles HTTP and JSON-RPC errors", async () => {
    let r = await check(8453, ADDR, { fetch: mockFetch(new Response("rate", { status: 429 })).fetch, route: "free" });
    expect(r).toMatchObject({ status: "error", httpStatus: 429 });
    r = await check(8453, ADDR, { fetch: mockFetch(new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602 } }))).fetch, route: "free" });
    expect(r).toMatchObject({ status: "error" });
    expect(parseJsonRpc("garbage")).toBe(null);
  });

  it("sends the API key as Bearer on the HTTP route", async () => {
    const m = mockFetch(new Response(JSON.stringify(condensed("caution")), { status: 200 }));
    await check(8453, ADDR, { fetch: m.fetch, apiKey: "stc_live_abc", apiUrl: "https://api.test" });
    expect(m.calls[0].url).toMatch(/^https:\/\/api\.test\/v1\/contract\/8453\//);
    expect((m.calls[0].init?.headers as Record<string, string>).authorization).toBe("Bearer stc_live_abc");
  });

  it("AI SDK tool output carries source free_mcp", async () => {
    const t = checkContractTool({ fetch: mockFetch(rpc(condensed("caution"))).fetch, route: "free" });
    const out = (await t.execute!({ chainId: 8453, address: ADDR }, { toolCallId: "1", messages: [] } as never)) as Record<string, unknown>;
    expect(out).toMatchObject({ status: "answer", verdict: "caution", source: "free_mcp" });
  });
});
