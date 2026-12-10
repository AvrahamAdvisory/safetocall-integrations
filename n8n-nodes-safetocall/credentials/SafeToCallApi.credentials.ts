import type { IAuthenticateGeneric, ICredentialTestRequest, ICredentialType, INodeProperties } from 'n8n-workflow';

/** Optional: an API key with prepaid checks gives the full signed answer. The node works without it (free route). */
export class SafeToCallApi implements ICredentialType {
	name = 'safeToCallApi';

	displayName = 'SafeToCall API';

	documentationUrl = 'https://safetocall.xyz/docs';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			description: 'SafeToCall API key (starts with stc_live_). Buy a pack of checks at https://safetocall.xyz/buy.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: { headers: { Authorization: '=Bearer {{$credentials.apiKey}}' } },
	};

	test: ICredentialTestRequest = {
		request: { baseURL: 'https://safetocall.xyz', url: '/v1/credits', method: 'GET' },
	};
}
