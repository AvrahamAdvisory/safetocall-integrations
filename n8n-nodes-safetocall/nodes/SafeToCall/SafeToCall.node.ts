import {
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';

import {
	CHAINS,
	DEFAULT_BASE_URL,
	MCP_HEADERS,
	mcpRequestBody,
	outcomeFromAnswer,
	outcomeFromMcp,
	validate,
	type Outcome,
} from './logic';

export class SafeToCall implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'SafeToCall',
		name: 'safeToCall',
		icon: 'file:safetocall.png',
		group: ['transform'],
		version: 1,
		subtitle: '={{"check " + $parameter["address"]}}',
		description:
			'Token and contract risk check before a swap, approval or deposit on EVM chains (read-only). Verdict no_flags_found, caution or stop, with reason and not_checked. Not an audit; no_flags_found is not a safety guarantee.',
		defaults: { name: 'SafeToCall' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'safeToCallApi',
				required: true,
				displayOptions: { show: { authentication: ['apiKey'] } },
			},
		],
		properties: [
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				options: [
					{
						name: 'None (Free, Rate-Limited)',
						value: 'none',
						description: 'Public MCP endpoint: no account, condensed answer',
					},
					{
						name: 'API Key (Full Signed Answer)',
						value: 'apiKey',
						description: 'Prepaid checks: evidence links, block checked and a signature',
					},
				],
				default: 'none',
			},
			{
				displayName: 'Chain',
				name: 'chainId',
				type: 'options',
				options: Object.entries(CHAINS).map(([id, name]) => ({ name, value: Number(id) })),
				default: 8453,
				description: 'EVM chain of the token or contract',
			},
			{
				displayName: 'Address',
				name: 'address',
				type: 'string',
				default: '',
				required: true,
				placeholder: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
				description: 'The 0x address of the token, spender or contract the transaction would touch (not a ticker)',
			},
			{
				displayName: 'Stop Workflow on "Stop" or No Verdict',
				name: 'failOnStop',
				type: 'boolean',
				default: false,
				description:
					'Whether to throw an error when the verdict is stop or no usable verdict was obtained (fail closed). Otherwise check the "blocked" field.',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		for (let i = 0; i < items.length; i++) {
			try {
				const chainId = Number(this.getNodeParameter('chainId', i));
				const address = String(this.getNodeParameter('address', i, '')).trim();
				const auth = this.getNodeParameter('authentication', i, 'none') as string;
				const failOnStop = this.getNodeParameter('failOnStop', i, false) as boolean;
				const problem = validate(chainId, address);
				if (problem) throw new NodeOperationError(this.getNode(), problem, { itemIndex: i });

				let outcome: Outcome;
				if (auth === 'apiKey') {
					const answer = (await this.helpers.httpRequestWithAuthentication.call(this, 'safeToCallApi', {
						method: 'GET',
						url: `${DEFAULT_BASE_URL}/v1/check`,
						qs: { chain_id: chainId, address },
						json: true,
					})) as IDataObject;
					outcome = outcomeFromAnswer(answer, 'api');
				} else {
					const body = await this.helpers.httpRequest({
						method: 'POST',
						url: `${DEFAULT_BASE_URL}/mcp`,
						headers: MCP_HEADERS,
						body: mcpRequestBody(chainId, address),
						json: true,
					});
					outcome = outcomeFromMcp(body);
				}
				if (failOnStop && outcome.blocked) {
					throw new NodeOperationError(
						this.getNode(),
						`SafeToCall: ${outcome.verdict ?? 'no verdict'} for ${address} on chain ${chainId}: ${outcome.reason || outcome.error || ''}`,
						{ itemIndex: i },
					);
				}
				out.push({
					json: { chain_id: chainId, address, ...(outcome as unknown as IDataObject) },
					pairedItem: { item: i },
				});
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({
						json: { verdict: null, blocked: true, error: (error as Error).message },
						pairedItem: { item: i },
					});
					continue;
				}
				if (error instanceof NodeOperationError) throw error;
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}
		return [out];
	}
}
