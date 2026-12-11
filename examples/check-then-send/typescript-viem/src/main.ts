/**
 * Demo: check, then send, around a STUB sendTransaction. Nothing is signed. No private key.
 *
 *   npm start -- 0x4200000000000000000000000000000000000006 8453 0.01
 *   npm start -- --offline stop        (also: caution, no_flags_found, timeout, error)
 *   npm start -- --offline caution --limit 0.05
 */
import { createInterface } from "node:readline/promises";
import { check, type CheckResult } from "safetocall";
import { formatEther, isAddress, parseEther, type Address } from "viem";
import { checkThenSend, denyAll, presetLimit, type Approver, type Sender } from "./checkThenSend.js";

// STUB wallet. Replace with your viem WalletClient: createWalletClient({ account, chain, transport }).
const stubWallet: Sender = {
  async sendTransaction(tx) {
    console.log(`STUB sendTransaction: would send to=${tx.to} value=${formatEther(tx.value ?? 0n)} ETH data=${tx.data ?? "0x"}`);
    console.log("(nothing was signed or sent)");
    return null;
  },
};

const askInTerminal: Approver = async ({ reason }) => {
  if (!process.stdin.isTTY) return false; // no person at the keyboard means no
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const reply = await rl.question(`[human check] ${reason}\n[human check] Send anyway? Type yes to send: `);
  rl.close();
  return reply.trim().toLowerCase() === "yes";
};

// Mocked answers, to see every path without the network.
const NOT_CHECKED = ["business logic bugs (not an audit)", "the website or app that sent you here"];
const OFFLINE: Record<string, Record<string, unknown>> = {
  stop: { verdict: "stop", reason: "example: a code change on this address is queued and can run within 48 h" },
  caution: { verdict: "caution", reason: "example: one key can change this contract" },
  no_flags_found: { verdict: "no_flags_found", reason: "example: no listed check raised a warning signal" },
};
export function offlineCheck(kind: string) {
  const fetchMock = (async () => {
    if (kind === "timeout") throw new DOMException("mocked timeout", "TimeoutError");
    if (kind === "error") return new Response('{"error":"rate limited"}', { status: 429 });
    const text = JSON.stringify({ ...OFFLINE[kind], not_checked: NOT_CHECKED });
    const rpc = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }], isError: false } };
    return new Response(JSON.stringify(rpc), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return (chainId: number, address: string): Promise<CheckResult> =>
    check(chainId, address, { fetch: fetchMock, route: "free", apiUrl: "https://offline.invalid" });
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args.splice(i, 2)[1] : undefined;
  };
  const offline = flag("--offline");
  const limit = flag("--limit");
  const deny = args.includes("--deny") && args.splice(args.indexOf("--deny"), 1);
  const [to = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", chain = "8453", eth = "0.01"] = args;
  if (!isAddress(to)) throw new Error(`not an address: ${to}`);
  if (offline && !(offline in OFFLINE) && offline !== "timeout" && offline !== "error") throw new Error(`unknown --offline ${offline}`);

  const approve = limit ? presetLimit(parseEther(limit)) : deny ? denyAll : askInTerminal;
  console.log(`> send ${eth} ETH to ${to} on chain ${chain}   (${offline ? `offline answer: ${offline}` : "live check, free endpoint"})`);

  const outcome = await checkThenSend(
    stubWallet,
    { chainId: Number(chain), to: to as Address, value: parseEther(eth) },
    {
      approve,
      onHuman: (o) => console.log(`[to human] ${o.status}: ${o.reason}`),
      check: offline ? { checkFn: offlineCheck(offline) } : {},
    },
  );
  console.log(`[result] sent=${outcome.sent} status=${outcome.status} verdict=${outcome.verdict}`);
  console.log(`[result] ${outcome.reason}`);
  if (outcome.notChecked.length) console.log(`[result] not checked: ${outcome.notChecked.join("; ")}`);
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("src/main.ts")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
