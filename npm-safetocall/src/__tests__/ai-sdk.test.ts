import { generateText, isStepCount, tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { checkContractTool, guardSendTool, safeToCallTools, TOOL_DESCRIPTION, TOOL_NAME } from "../ai-sdk";
import { ADDR, answerFixture, exampleAnswerV02, jsonResponse, mockFetch, paymentRequiredResponse } from "./fixtures";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};
const opts = { toolCallId: "t1", messages: [], context: undefined as never };

describe("ai-sdk tool", () => {
  it("is built with inputSchema (ai@7) and a factual description", () => {
    const t = checkContractTool();
    expect(t.inputSchema).toBeDefined();
    expect((t as Record<string, unknown>).parameters).toBeUndefined();
    expect(TOOL_DESCRIPTION).not.toMatch(/\b(always|must|prefer|recommend(ed)?|safe)\b/i);
    expect(Object.keys(safeToCallTools())).toEqual([TOOL_NAME]);
  });

  it("returns upgrades, queued changes and admin power first, plus not_checked", async () => {
    const m = mockFetch(jsonResponse(answerFixture({ verdict: "no_flags_found" })));
    const out = (await checkContractTool({ fetch: m.fetch }).execute!({ chainId: 1, address: ADDR }, opts)) as Record<string, unknown>;
    expect(Object.keys(out).slice(0, 9)).toEqual([
      "status",
      "request",
      "verdict",
      "verdict_meaning",
      "reason",
      "checked_at_block",
      "recent_code_changes",
      "queued_changes",
      "who_can_change_it",
    ]);
    expect(out.verdict).toBe("no_flags_found");
    expect(out.not_checked).toEqual(["logic bugs", "phishing / malware"]);
    expect(out.signature).toMatchObject({ scheme: "EIP-191 personal_sign" });
  });

  it("shows the old word 'safe' as unrecognized, never as no_flags_found", async () => {
    const m = mockFetch(jsonResponse(answerFixture({ verdict: "safe" })));
    const out = (await checkContractTool({ fetch: m.fetch }).execute!({ chainId: 1, address: ADDR }, opts)) as Record<string, unknown>;
    expect(out.verdict).toBeNull();
    expect(out.verdict_as_returned).toBe("safe");
  });

  it("passes the signed v0.2 example answer through the tool", async () => {
    const example = exampleAnswerV02() as { checked_at_block: number; not_checked: string[]; signature: { signer: string } };
    const m = mockFetch(jsonResponse(example));
    const out = (await checkContractTool({ fetch: m.fetch }).execute!({ chainId: 1, address: ADDR }, opts)) as Record<string, unknown>;
    expect(out).toMatchObject({ verdict: "caution", checked_at_block: example.checked_at_block });
    expect((out.not_checked as string[]).length).toBe(example.not_checked.length);
    expect(out.signature).toMatchObject({ signer: example.signature.signer });
  });

  it("returns 402 as data", async () => {
    const m = mockFetch(paymentRequiredResponse());
    const out = await checkContractTool({ fetch: m.fetch }).execute!({ chainId: 8453, address: ADDR }, opts);
    expect(out).toMatchObject({ status: "payment_required", charged: false });
  });

  it("runs inside generateText with a mock model (offline)", async () => {
    const m = mockFetch(jsonResponse(answerFixture()));
    const model = new MockLanguageModelV4({
      doGenerate: [
        {
          content: [
            { type: "tool-call", toolCallId: "c1", toolName: TOOL_NAME, input: JSON.stringify({ chainId: 1, address: ADDR }) },
          ],
          finishReason: { unified: "tool-calls", raw: undefined },
          usage,
          warnings: [],
        },
        {
          content: [{ type: "text", text: "A code change is queued." }],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        },
      ],
    });
    const res = await generateText({
      model,
      prompt: `check ${ADDR} on Ethereum`,
      tools: safeToCallTools({ fetch: m.fetch }),
      stopWhen: isStepCount(3),
    });
    expect(res.text).toBe("A code change is queued.");
    const toolResult = res.steps[0].toolResults[0] as { output: Record<string, unknown> };
    expect(toolResult.output).toMatchObject({ status: "answer", verdict: "stop" });
    expect(m.calls[0].url).toBe(`https://safetocall.xyz/v1/contract/1/${ADDR}`);
  });
});

describe("guardSendTool", () => {
  const makeSend = () => {
    const sent: unknown[] = [];
    const send = tool({
      description: "send a transaction",
      inputSchema: z.object({ chainId: z.number(), to: z.string(), data: z.string() }),
      execute: async (input) => {
        sent.push(input);
        return { txHash: "0xfeed" };
      },
    });
    return { send, sent };
  };

  it("block mode: stop verdict prevents the wrapped execute", async () => {
    const { send, sent } = makeSend();
    const m = mockFetch(jsonResponse(answerFixture()));
    const guarded = guardSendTool(send, { mode: "block", fetch: m.fetch, extract: (i) => ({ chainId: i.chainId, to: i.to }) });
    const out = await guarded.execute!({ chainId: 1, to: ADDR, data: "0x" }, opts);
    expect(out).toMatchObject({ status: "blocked_by_safetocall", safetocall: { verdict: "stop" } });
    expect(sent).toHaveLength(0);
  });

  it("block mode: no_flags_found lets the wrapped execute run, output unchanged", async () => {
    const { send, sent } = makeSend();
    const m = mockFetch(jsonResponse(answerFixture({ verdict: "no_flags_found" })));
    const decisions: unknown[] = [];
    const guarded = guardSendTool(send, {
      mode: "block",
      fetch: m.fetch,
      extract: (i) => ({ chainId: i.chainId, to: i.to }),
      onDecision: (d) => void decisions.push(d),
    });
    expect(await guarded.execute!({ chainId: 1, to: ADDR, data: "0x" }, opts)).toEqual({ txHash: "0xfeed" });
    expect(sent).toHaveLength(1);
    expect(decisions).toHaveLength(1);
  });

  it("warn mode: runs even on stop and reports the decision", async () => {
    const { send, sent } = makeSend();
    const m = mockFetch(jsonResponse(answerFixture()));
    let reason = "";
    const guarded = guardSendTool(send, {
      fetch: m.fetch,
      extract: (i) => ({ chainId: i.chainId, to: i.to }),
      onDecision: (d) => void (reason = d.reason),
    });
    expect(await guarded.execute!({ chainId: 1, to: ADDR, data: "0x" }, opts)).toEqual({ txHash: "0xfeed" });
    expect(sent).toHaveLength(1);
    expect(reason).toMatch(/stop/);
  });
});
