/** Pure request/response logic of the SafeToCall node (no n8n imports; unit-tested). */

export const DEFAULT_BASE_URL = 'https://safetocall.xyz';
export const TOOL_NAME = 'check_contract_before_send';
export const CHAINS: Record<number, string> = {
	1: 'Ethereum',
	8453: 'Base',
	42161: 'Arbitrum One',
	10: 'Optimism',
	137: 'Polygon',
	56: 'BSC',
};
export const VERDICTS = ['no_flags_found', 'caution', 'stop'] as const;
export type Verdict = (typeof VERDICTS)[number];
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function validate(chainId: unknown, address: unknown): string | null {
	if (typeof chainId !== 'number' || !(chainId in CHAINS)) {
		return `Chain ID must be one of ${Object.keys(CHAINS).join(', ')}`;
	}
	if (typeof address !== 'string' || !ADDRESS.test(address.trim())) {
		return 'Address must be 0x followed by 40 hex characters (the token, spender or contract, not a ticker)';
	}
	return null;
}

export function mcpRequestBody(chainId: number, address: string) {
	return {
		jsonrpc: '2.0',
		id: 1,
		method: 'tools/call',
		params: { name: TOOL_NAME, arguments: { chain_id: chainId, address } },
	};
}

export const MCP_HEADERS = {
	'Content-Type': 'application/json',
	Accept: 'application/json, text/event-stream',
	'MCP-Protocol-Version': '2025-06-18',
};

function parseRpc(body: unknown): Record<string, unknown> | null {
	if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
	if (typeof body !== 'string') return null;
	const text = body.trim();
	const candidates = text.startsWith('{')
		? [text]
		: text
				.split(/\r?\n/)
				.filter((l) => l.startsWith('data:'))
				.map((l) => l.slice(5).trim())
				.reverse();
	for (const c of candidates) {
		try {
			const v = JSON.parse(c);
			if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
		} catch {
			// next candidate
		}
	}
	return null;
}

export interface Outcome {
	/** no_flags_found | caution | stop, or null when no usable verdict was obtained (treat as "do not proceed"). */
	verdict: Verdict | null;
	/** true for stop and for "no verdict" (fail closed). false for no_flags_found and caution (caution still needs a
	 * human look at the reason). */
	blocked: boolean;
	reason: string;
	not_checked: unknown[];
	source: 'free_mcp' | 'api';
	error?: string;
	answer: Record<string, unknown>;
}

/** Normalizes a SafeToCall answer object. Any verdict other than the three (for example "safe") or an answer without
 * a non-empty not_checked list is treated as no verdict (fail closed). Never returns the word "safe". */
export function outcomeFromAnswer(answer: Record<string, unknown>, source: Outcome['source']): Outcome {
	const raw = answer.verdict;
	const notChecked = Array.isArray(answer.not_checked) ? answer.not_checked : [];
	let verdict: Verdict | null = (VERDICTS as readonly unknown[]).includes(raw) ? (raw as Verdict) : null;
	let error: string | undefined;
	if (verdict === null) error = `verdict missing or not recognized (${JSON.stringify(raw)}): no verdict`;
	if (notChecked.length === 0) {
		verdict = null;
		error = 'answer malformed (not_checked missing or empty): no verdict';
	}
	return {
		verdict,
		blocked: verdict === null || verdict === 'stop',
		reason: typeof answer.reason === 'string' ? answer.reason : '',
		not_checked: notChecked,
		source,
		...(error ? { error } : {}),
		answer,
	};
}

export function outcomeFromMcp(body: unknown): Outcome {
	const msg = parseRpc(body);
	const fail = (error: string, answer: Record<string, unknown> = {}): Outcome => ({
		verdict: null,
		blocked: true,
		reason: '',
		not_checked: [],
		source: 'free_mcp',
		error,
		answer,
	});
	if (!msg) return fail('free MCP answer was not JSON-RPC');
	if (msg.error !== undefined) return fail('free MCP endpoint returned a JSON-RPC error', { error: msg.error });
	const result = (msg.result && typeof msg.result === 'object' ? msg.result : {}) as {
		content?: Array<{ type?: string; text?: string }>;
		structuredContent?: unknown;
		isError?: boolean;
	};
	let data: unknown = null;
	const item = (result.content ?? []).find((c) => c && c.type === 'text');
	if (item) {
		try {
			data = JSON.parse(item.text ?? '');
		} catch {
			data = { error: String(item.text ?? '').slice(0, 500) };
		}
	}
	if ((!data || typeof data !== 'object') && result.structuredContent && typeof result.structuredContent === 'object') {
		data = result.structuredContent;
	}
	if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('free MCP answer had no JSON content');
	if (result.isError) {
		return fail(
			'free check refused or failed (for example the free daily limit): no verdict. Add SafeToCall API credentials for full answers without the free limit.',
			data as Record<string, unknown>,
		);
	}
	return outcomeFromAnswer(data as Record<string, unknown>, 'free_mcp');
}
