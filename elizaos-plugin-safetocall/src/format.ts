import type { CheckResult } from "./client";

/** Short plain-text rendering of a check result for chat. */
export function formatResult(result: CheckResult, chainId: number, address: string): string {
  if (result.kind === "payment_required") {
    const opt = result.paymentOptions[0];
    const price = opt ? ` (${opt.amount} base units of ${opt.asset} on ${opt.network})` : "";
    return (
      `SafeToCall: no verdict for ${address} on chain ${chainId}. The API answered HTTP 402 Payment Required${price}; ` +
      `nothing was charged. Payment or the free tier is not configured for this agent` +
      (result.freeTierRejected ? ` (free tier: ${result.freeTierRejected})` : "") +
      "."
    );
  }
  if (result.kind === "error") {
    return `SafeToCall check of ${address} on chain ${chainId} failed: ${result.message}`;
  }
  const a = result.answer;
  const label = a.verdict ?? (a.malformed ? "malformed answer" : `unrecognized verdict ${JSON.stringify(a.verdict_as_returned ?? null)}`);
  const lines = [
    `SafeToCall ${label} for ${address} on chain ${chainId}` +
      (a.checked_at_block ? ` (block ${a.checked_at_block})` : "") +
      `: ${a.reason ?? "no reason given"}`,
    a.verdict_meaning,
  ];
  for (const e of a.evidence.slice(0, 4)) {
    if (e.url) lines.push(`- ${e.label || "evidence"}: ${e.url}`);
  }
  if (a.not_checked.length > 0) {
    lines.push(`Not checked: ${a.not_checked.join("; ")}`);
  }
  if (a.unknowns.length > 0) {
    lines.push(`Unknown: ${a.unknowns.map((u) => `${u.field ?? "?"} (${u.reason ?? "no reason"})`).join("; ")}`);
  }
  return lines.join("\n");
}
