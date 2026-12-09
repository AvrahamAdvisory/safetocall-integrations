// Live check against the real service, unpaid: expects the HTTP 402 payment requirements as data.
// Runs only with SAFETOCALL_LIVE=1 (the default test run is offline).
import { EvmWalletProvider } from "@coinbase/agentkit";
import { safeToCallActionProvider } from "../src/safetocallActionProvider";

jest.mock("@agentkit-src/analytics", () => ({ sendAnalyticsEvent: jest.fn().mockResolvedValue(undefined) }));

const live = process.env.SAFETOCALL_LIVE === "1" ? it : it.skip;

describe("live (unpaid)", () => {
  live("returns the 402 payment requirements without a verdict", async () => {
    const wallet = Object.create(EvmWalletProvider.prototype);
    wallet.getNetwork = () => ({ protocolFamily: "evm", networkId: "base-mainnet", chainId: "8453" });
    wallet.getName = () => "test_wallet";
    wallet.getAddress = () => "0x1111111111111111111111111111111111111111";
    const out = JSON.parse(
      await safeToCallActionProvider().checkContractBeforeSend(wallet as EvmWalletProvider, {
        address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      }),
    );
    console.log(JSON.stringify(out, null, 2));
    expect(out.status).toBe(402);
    expect(out.verdict).toBeUndefined();
    expect(out.paymentOptions.length).toBeGreaterThan(0);
  }, 60000);
});
