// Offline example: a mock model calls the SafeToCall tool; fetch is mocked, so nothing leaves this machine.
// Run from the package root after `npm run build`:  node examples/ai-sdk-basic/index.mjs
//
// For real use, drop the mock model and the mock fetch:
//   - model: any AI SDK model (for example 'openai/gpt-5-mini' through the AI Gateway)
//   - fetch: an x402-paying fetch, e.g. wrapFetchWithPayment(fetch, x402Client) from @x402/fetch,
//            or `freeTierSigner: privateKeyToAccount(process.env.SAFETOCALL_FREE_TIER_KEY)` for 5 free calls/day.
import { generateText, isStepCount } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { safeToCallTools } from "safetocall/ai-sdk";

const CONTRACT = "0x1111111111111111111111111111111111111111";

// Mocked API answer, shaped like a safetocall/v0.2 answer (illustrative values, not a real contract, unsigned).
const mockAnswer = {
  verdict: "caution",
  reason: "queued change setFee(uint256) executes in 30.0 h",
  checked_at_block: 21000000,
  account: { type: "contract" },
  proxy: { is_proxy: true, pattern: "eip1967-transparent", implementation: "0x2222222222222222222222222222222222222222" },
  code_history: { last_code_change: { kind: "upgrade", tx: "0xabc" }, code_age_days: 41.5, code_changed_last_24h: false, upgraded_last_7d: false },
  pending_changes: {
    radar_covers_chain: true,
    operations: [{ call: "setFee(uint256)", change_class: "PARAM", eta: "2026-12-10T18:00:00Z", eta_in_hours: 30.0, eta_passed: false, timelock: "0x4444444444444444444444444444444444444444", timelock_kind: "oz-timelock", status_at_radar_run: "pending" }],
  },
  control: { authority_leaves: [{ address: "0x3333333333333333333333333333333333333333", kind: "safe-multisig", safe_threshold: "3/5" }] },
  not_checked: ["logic bugs", "phishing / malware"],
  unknowns: [],
  evidence: [{ label: "address", what: "address", url: `https://basescan.org/address/${CONTRACT}` }],
  verdict_signals: ["queued change setFee(uint256) executes in 30.0 h"],
  schema: "safetocall/v0.2",
};
const mockFetch = async (url) => {
  console.log(`[mock fetch] GET ${url}`);
  return new Response(JSON.stringify(mockAnswer), { status: 200, headers: { "content-type": "application/json" } });
};

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const model = new MockLanguageModelV4({
  doGenerate: [
    {
      content: [{ type: "tool-call", toolCallId: "call-1", toolName: "check_contract_before_send", input: JSON.stringify({ chainId: 8453, address: CONTRACT }) }],
      finishReason: { unified: "tool-calls", raw: undefined },
      usage,
      warnings: [],
    },
    {
      content: [{ type: "text", text: "(mock model) A fee change is queued in a timelock and executes in about 30 hours." }],
      finishReason: { unified: "stop", raw: undefined },
      usage,
      warnings: [],
    },
  ],
});

const { text, steps } = await generateText({
  model,
  prompt: `Before I deposit into ${CONTRACT} on Base: was it upgraded recently, is a change queued, and who can change it?`,
  tools: safeToCallTools({ fetch: mockFetch }),
  stopWhen: isStepCount(3),
});

console.log("tool output:", JSON.stringify(steps[0].toolResults[0].output, null, 2));
console.log("text:", text);
