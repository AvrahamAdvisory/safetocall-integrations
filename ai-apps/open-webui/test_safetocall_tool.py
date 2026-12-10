import asyncio
import json
import unittest
from unittest import mock

import safetocall_tool as t

ADDR = "0x1111111111111111111111111111111111111111"


def rpc(data, is_error=False):
    return {"jsonrpc": "2.0", "id": 1, "result": {"content": [{"type": "text", "text": json.dumps(data)}], "isError": is_error}}


class T(unittest.TestCase):
    def run_tool(self, response, **valves):
        tool = t.Tools()
        for k, v in valves.items():
            setattr(tool.valves, k, v)
        with mock.patch.object(t, "_post_json", return_value=response) as p, mock.patch.object(t, "_get_json", return_value=response) as g:
            out = asyncio.run(tool.check_contract_before_send(8453, ADDR))
        return out, p, g

    def test_stop_lists_not_checked(self):
        out, p, _ = self.run_tool(rpc({"verdict": "stop", "reason": "upgrade queued", "not_checked": ["logic bugs"], "verdict_signals": ["queued"]}))
        self.assertIn("verdict for", out)
        self.assertIn(": stop", out)
        self.assertIn("- logic bugs", out)
        self.assertEqual(p.call_args[0][1]["params"]["arguments"], {"chain_id": 8453, "address": ADDR})

    def test_fail_closed(self):
        self.assertIn("NO VERDICT", self.run_tool(rpc({"verdict": "safe", "not_checked": ["x"]}))[0])
        self.assertIn("NO VERDICT", self.run_tool(rpc({"verdict": "no_flags_found", "not_checked": []}))[0])
        self.assertIn("NO VERDICT", self.run_tool(rpc({"error": "free limit"}, True))[0])

    def test_api_key_route(self):
        out, p, g = self.run_tool({"verdict": "caution", "reason": "r", "not_checked": ["x"]}, API_KEY="stc_live_k")
        self.assertTrue(g.called and not p.called)
        self.assertEqual(g.call_args[0][1]["authorization"], "Bearer stc_live_k")

    def test_bad_input(self):
        tool = t.Tools()
        self.assertIn("40 hex", asyncio.run(tool.check_contract_before_send(8453, "USDC")))
        self.assertIn("chain_id", asyncio.run(tool.check_contract_before_send(999, ADDR)))

    def test_never_says_safe(self):
        out = self.run_tool(rpc({"verdict": "no_flags_found", "reason": "none", "not_checked": ["x"]}))[0]
        self.assertNotIn(" is safe", out.lower())


if __name__ == "__main__":
    unittest.main()
