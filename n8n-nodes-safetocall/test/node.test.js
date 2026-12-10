// node --test (built-in runner, no network): logic + execute() with a fake n8n context.
const test = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../dist/nodes/SafeToCall/logic.js');
const { SafeToCall } = require('../dist/nodes/SafeToCall/SafeToCall.node.js');
const { SafeToCallApi } = require('../dist/credentials/SafeToCallApi.credentials.js');

const ADDR = '0x1111111111111111111111111111111111111111';
const rpc = (data, isError = false) => ({
	jsonrpc: '2.0',
	id: 1,
	result: { content: [{ type: 'text', text: JSON.stringify(data) }], isError },
});
const condensed = (verdict, extra = {}) => ({ verdict, reason: `r-${verdict}`, not_checked: ['logic bugs'], ...extra });

function ctx(params, responder, { continueOnFail = false } = {}) {
	const calls = [];
	const record = async (opts) => {
		calls.push(opts);
		return responder(opts);
	};
	return {
		calls,
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name, _i, fallback) => (name in params ? params[name] : fallback),
		getNode: () => ({ name: 'SafeToCall', type: 'safeToCall', typeVersion: 1, parameters: {} }),
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequest: record,
			httpRequestWithAuthentication: async function (cred, opts) {
				calls.push({ cred, ...opts });
				return responder(opts);
			},
		},
	};
}

test('validate rejects bad chain and address', () => {
	assert.equal(logic.validate(8453, ADDR), null);
	assert.match(logic.validate(999, ADDR), /Chain ID/);
	assert.match(logic.validate(1, 'USDC'), /not a ticker/);
});

test('outcome: verdicts, fail closed on safe / empty not_checked / tool error, SSE body', () => {
	assert.equal(logic.outcomeFromMcp(rpc(condensed('stop'))).blocked, true);
	assert.equal(logic.outcomeFromMcp(rpc(condensed('caution'))).blocked, false);
	const nf = logic.outcomeFromMcp(rpc(condensed('no_flags_found')));
	assert.equal(nf.verdict, 'no_flags_found');
	assert.equal(nf.source, 'free_mcp');
	const safe = logic.outcomeFromMcp(rpc(condensed('safe')));
	assert.equal(safe.verdict, null);
	assert.equal(safe.blocked, true);
	assert.equal(logic.outcomeFromMcp(rpc({ verdict: 'no_flags_found', not_checked: [] })).verdict, null);
	const limit = logic.outcomeFromMcp(rpc({ error: 'free limit reached' }, true));
	assert.equal(limit.blocked, true);
	assert.match(limit.error, /API credentials/);
	const sse = `event: message\ndata: ${JSON.stringify(rpc(condensed('stop')))}\n\n`;
	assert.equal(logic.outcomeFromMcp(sse).verdict, 'stop');
	assert.equal(logic.outcomeFromMcp({ jsonrpc: '2.0', id: 1, error: { code: -1 } }).blocked, true);
});

test('description: usable as tool, no "safe" claim, optional credentials only for apiKey', () => {
	const d = new SafeToCall().description;
	assert.equal(d.usableAsTool, true);
	assert.doesNotMatch(d.description.toLowerCase(), /\bsafe\b/);
	assert.deepEqual(d.credentials[0].displayOptions.show.authentication, ['apiKey']);
	const c = new SafeToCallApi();
	assert.equal(c.name, 'safeToCallApi');
	assert.equal(c.authenticate.properties.headers.Authorization, '=Bearer {{$credentials.apiKey}}');
});

test('execute: free route posts tools/call to /mcp', async () => {
	const c = ctx({ chainId: 8453, address: ADDR, authentication: 'none' }, () => rpc(condensed('caution')));
	const [[item]] = await new SafeToCall().execute.call(c);
	assert.equal(c.calls[0].method, 'POST');
	assert.equal(c.calls[0].url, 'https://safetocall.xyz/mcp');
	assert.deepEqual(c.calls[0].body.params, {
		name: 'check_contract_before_send',
		arguments: { chain_id: 8453, address: ADDR },
	});
	assert.equal(item.json.verdict, 'caution');
	assert.equal(item.json.blocked, false);
	assert.equal(item.json.chain_id, 8453);
});

test('execute: api key route uses credentials and /v1/check', async () => {
	const c = ctx({ chainId: 1, address: ADDR, authentication: 'apiKey' }, () => condensed('no_flags_found', { evidence: [] }));
	const [[item]] = await new SafeToCall().execute.call(c);
	assert.equal(c.calls[0].cred, 'safeToCallApi');
	assert.equal(c.calls[0].url, 'https://safetocall.xyz/v1/check');
	assert.deepEqual(c.calls[0].qs, { chain_id: 1, address: ADDR });
	assert.equal(item.json.source, 'api');
	assert.equal(item.json.verdict, 'no_flags_found');
});

test('execute: failOnStop throws on stop; continueOnFail returns blocked item; bad input throws', async () => {
	const stop = () => rpc(condensed('stop'));
	await assert.rejects(new SafeToCall().execute.call(ctx({ chainId: 8453, address: ADDR, failOnStop: true }, stop)), /stop/);
	const [[item]] = await new SafeToCall().execute.call(
		ctx({ chainId: 8453, address: ADDR, failOnStop: true }, stop, { continueOnFail: true }),
	);
	assert.equal(item.json.blocked, true);
	await assert.rejects(new SafeToCall().execute.call(ctx({ chainId: 8453, address: 'nope' }, stop)), /40 hex/);
});
