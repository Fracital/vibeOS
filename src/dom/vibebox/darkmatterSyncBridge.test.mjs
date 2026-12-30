import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const {
	DARKMATTER_DEFAULT_API_BASE,
	DARKMATTER_DEFAULT_URL,
	DARKMATTER_SECONDARY_URL,
	DARKMATTER_SYNC_API_ROUTES,
	DARKMATTER_SYNC_AUTH_HEADERS,
	DARKMATTER_SYNC_CRYPTO_SPEC,
	DARKMATTER_SYNC_STORAGE_KEY,
	buildDarkmatterGuestSyncPayload,
	createDarkmatterSyncBridge,
	getLastDarkmatterSyncPayload,
	normalizeDarkmatterEndpoint,
	readDarkmatterSyncState,
	resolveDarkmatterApiUrl,
	resolveDarkmatterLaunchUrl,
	sanitizeSyncMetadata,
	writeDarkmatterSyncState,
} = await import('./darkmatterSyncBridge.ts');

const bridgeSource = readFileSync(new URL('./darkmatterSyncBridge.ts', import.meta.url), 'utf8');

function createMockStorage() {
	const map = new Map();
	return {
		getItem: (k) => (map.has(k) ? map.get(k) : null),
		setItem: (k, v) => {
			map.set(k, String(v));
		},
		removeItem: (k) => {
			map.delete(k);
		},
		clear: () => map.clear(),
	};
}

test('darkmatterSyncBridge has zero idle timers', () => {
	assert.ok(!bridgeSource.includes('setInterval('), 'must not use setInterval');
	assert.ok(!bridgeSource.includes('setTimeout('), 'must not use setTimeout');
});

test('normalizeDarkmatterEndpoint allows https and loopback http, rejects unsafe schemes', () => {
	assert.equal(normalizeDarkmatterEndpoint('https://kali.best/'), 'https://kali.best/');
	assert.equal(normalizeDarkmatterEndpoint('http://127.0.0.1:29415/'), 'http://127.0.0.1:29415/');
	assert.equal(normalizeDarkmatterEndpoint('http://localhost:29415'), 'http://localhost:29415/');
	assert.equal(normalizeDarkmatterEndpoint('http://evil.example/'), DARKMATTER_DEFAULT_URL);
	assert.equal(normalizeDarkmatterEndpoint('javascript:alert(1)'), DARKMATTER_DEFAULT_URL);
	assert.equal(normalizeDarkmatterEndpoint('https://user:pass@kali.best/'), DARKMATTER_DEFAULT_URL);
	assert.equal(normalizeDarkmatterEndpoint(''), DARKMATTER_DEFAULT_URL);
	assert.equal(normalizeDarkmatterEndpoint(undefined, DARKMATTER_SECONDARY_URL), DARKMATTER_SECONDARY_URL);
});

test('sanitizeSyncMetadata strips all secret keys and preserves safe metadata', () => {
	const sanitized = sanitizeSyncMetadata({
		syncChainId: 'chain_58e62665e2ad1394',
		endpoint: 'https://kali.best/',
		deviceLabel: 'vibeOS Desktop',
		accountHints: [
			{ id: 'acct-1', label: 'Primary', provider: 'antigravity', token: 'secret-token' },
			{ id: 'acct-1', label: 'Duplicate' },
		],
		settings: {
			theme: 'dark',
			syncEnabled: true,
			apiKey: 'should-be-stripped',
			csrfToken: 'should-be-stripped',
		},
		token: 'strip-me',
		cookie: 'strip-me',
		mnemonic: 'word1 word2',
		words: 'word1 word2',
		secret: 'strip-me',
		password: 'strip-me',
		privateKey: 'strip-me',
	});

	assert.equal(sanitized.syncChainId, 'chain_58e62665e2ad1394');
	assert.equal(sanitized.endpoint, 'https://kali.best/');
	assert.equal(sanitized.deviceLabel, 'vibeOS Desktop');
	assert.equal(sanitized.accountHints.length, 1);
	assert.deepEqual(sanitized.accountHints[0], { id: 'acct-1', label: 'Primary', provider: 'antigravity' });
	assert.equal(sanitized.settings.theme, 'dark');
	assert.equal(sanitized.settings.syncEnabled, true);

	const json = JSON.stringify(sanitized);
	for (const forbidden of ['strip-me', 'should-be-stripped', 'word1', 'secret-token', 'csrfToken', 'apiKey']) {
		assert.ok(!json.includes(forbidden), `sanitized metadata must not contain ${forbidden}`);
	}
});

test('resolveDarkmatterLaunchUrl uses non-secret hash fragment and never query tokens', () => {
	const url = resolveDarkmatterLaunchUrl(
		sanitizeSyncMetadata({ syncChainId: 'chain_abc123', endpoint: 'https://kali.best/' }),
		'winxp',
	);
	const parsed = new URL(url);
	assert.equal(parsed.origin, 'https://kali.best');
	assert.equal(parsed.search, '');
	assert.equal(parsed.hash, '#dm-sync&edition=winxp&chain=chain_abc123');
});

test('createDarkmatterSyncBridge propagates metadata across vibeOS and Windows editions', () => {
	const prevStorage = globalThis.localStorage;
	globalThis.localStorage = createMockStorage();
	try {
		const propagated = [];
		const bridge = createDarkmatterSyncBridge({
			onPropagate: (editionId, payload) => {
				propagated.push({ editionId, payload });
			},
		});

		const updated = writeDarkmatterSyncState(
			{
				syncChainId: 'chain_bridge01',
				endpoint: 'http://127.0.0.1:29415/',
				deviceLabel: 'vibeOS Lab',
				accountHints: [{ id: 'u1', label: 'Main' }],
				settings: { theme: 'dark', syncEnabled: true },
			},
			'vibeos',
		);
		assert.equal(updated.syncChainId, 'chain_bridge01');
		assert.equal(readDarkmatterSyncState().deviceLabel, 'vibeOS Lab');
		assert.ok(globalThis.localStorage.getItem(DARKMATTER_SYNC_STORAGE_KEY));

		let sinkCalled = false;
		const payload = bridge.propagateToEdition('win11', {
			applySyncPayload(editionId, p) {
				sinkCalled = true;
				assert.equal(editionId, 'win11');
				assert.equal(p.env.CSG_SYNC_CHAIN_ID, 'chain_bridge01');
				assert.equal(p.env.CSG_SYNC_ENDPOINT, 'http://127.0.0.1:29415/');
				assert.equal(p.env.CSG_SYNC_EDITION, 'win11');
			},
		});
		assert.equal(sinkCalled, true);
		assert.equal(propagated.length, 1);
		assert.equal(getLastDarkmatterSyncPayload('win11')?.launchUrl, payload.launchUrl);

		const guestPayload = buildDarkmatterGuestSyncPayload('win7');
		assert.equal(guestPayload.env.CSG_SYNC_EDITION, 'win7');
		assert.equal(guestPayload.env.CSG_SYNC_CHAIN_ID, 'chain_bridge01');
		assert.equal(guestPayload.env.CSG_SYNC_API_BASE, DARKMATTER_DEFAULT_API_BASE);

		bridge.ingestFromEdition('win11', { deviceLabel: 'Win11 Guest' });
		assert.equal(readDarkmatterSyncState().deviceLabel, 'Win11 Guest');
		assert.equal(readDarkmatterSyncState().sourceEdition, 'win11');

		bridge.dispose();
	} finally {
		globalThis.localStorage = prevStorage;
	}
});

test('real Darkmatter sync API contract constants and URL builder match live spec', () => {
	assert.equal(DARKMATTER_DEFAULT_API_BASE, 'https://api.kali.best');
	assert.equal(DARKMATTER_SYNC_CRYPTO_SPEC.kdf, 'HKDF-SHA256');
	assert.equal(DARKMATTER_SYNC_CRYPTO_SPEC.salt, 'holywisp-darkmatter-sync-v2');
	assert.equal(DARKMATTER_SYNC_CRYPTO_SPEC.authKeyInfo, 'chain-auth-key');
	assert.equal(DARKMATTER_SYNC_CRYPTO_SPEC.aeadKeyInfo, 'aead-enc-key');
	assert.equal(DARKMATTER_SYNC_CRYPTO_SPEC.cipher, 'AES-256-GCM');
	assert.equal(DARKMATTER_SYNC_CRYPTO_SPEC.frameVersion, 0x02);
	assert.equal(DARKMATTER_SYNC_AUTH_HEADERS.chain, 'X-HW-Sync-Chain');
	assert.equal(DARKMATTER_SYNC_AUTH_HEADERS.device, 'X-HW-Sync-Device');
	assert.equal(DARKMATTER_SYNC_AUTH_HEADERS.auth, 'X-HW-Sync-Auth');
	assert.equal(resolveDarkmatterApiUrl('push'), 'https://api.kali.best/v1/sync/push');
	assert.equal(resolveDarkmatterApiUrl('pull'), 'https://api.kali.best/v1/sync/pull');
	assert.equal(resolveDarkmatterApiUrl('sessions'), 'https://api.kali.best/v1/sync/sessions');
	assert.equal(resolveDarkmatterApiUrl('snapshot'), 'https://api.kali.best/v1/sync/snapshot');
	assert.equal(resolveDarkmatterApiUrl('events'), 'https://api.kali.best/v1/sync/events');
	assert.equal(resolveDarkmatterApiUrl('revoke'), 'https://api.kali.best/v1/sync/revoke');
	assert.equal(resolveDarkmatterApiUrl('accountsVault'), 'https://api.kali.best/v1/accounts/vault');
	assert.equal(resolveDarkmatterApiUrl('trustQrCode'), 'https://api.kali.best/v1/trust/qr-code');
	assert.equal(resolveDarkmatterApiUrl('trustQrRedeem'), 'https://api.kali.best/v1/trust/qr-redeem');
	assert.equal(Object.keys(DARKMATTER_SYNC_API_ROUTES).length, 9);
	assert.equal(
		resolveDarkmatterApiUrl('snapshot', 'http://127.0.0.1:29415/'),
		'http://127.0.0.1:29415/v1/sync/snapshot',
	);
});
