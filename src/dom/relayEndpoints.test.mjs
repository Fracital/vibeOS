import assert from 'node:assert/strict';
import { test } from 'node:test';

const relay = await import('./relayEndpoints.ts');

test('relay endpoints: wisp.baby is primary, holywisp is the fallback', () => {
	assert.deepEqual([...relay.RELAY_ENDPOINTS], ['wss://wisp.baby/', 'wss://holywisp.fracit.al/']);
	assert.equal(relay.PRIMARY_RELAY, 'wss://wisp.baby/');
	assert.equal(relay.getRelayUrl(), 'wss://wisp.baby/', 'selection starts on the primary without waiting');
	assert.equal(relay.isKnownRelay('wss://holywisp.fracit.al/'), true);
	assert.equal(relay.isKnownRelay('wss://example.test/'), false);
});

test('relay endpoints: probe picks the first endpoint in list order that opens', async () => {
	const saved = globalThis.WebSocket;
	const opens = new Set(['wss://holywisp.fracit.al/']);
	globalThis.WebSocket = class {
		constructor(url) {
			this.url = url;
			setTimeout(() => (opens.has(url) ? this.onopen?.() : this.onerror?.()), 5);
		}
		close() {}
	};
	try {
		const changes = [];
		const off = relay.onRelayChange((url) => changes.push(url));
		assert.equal(await relay.resolveRelayUrl(200), 'wss://holywisp.fracit.al/');
		assert.equal(relay.getRelayUrl(), 'wss://holywisp.fracit.al/');
		assert.deepEqual(changes, ['wss://holywisp.fracit.al/']);

		// the fallback drops: switch back to the primary at once, then re-probe
		opens.clear();
		opens.add('wss://wisp.baby/');
		assert.equal(relay.reportRelayFailure('wss://holywisp.fracit.al/'), 'wss://wisp.baby/');
		assert.equal(await relay.resolveRelayUrl(200), 'wss://wisp.baby/');
		off();
	} finally {
		globalThis.WebSocket = saved;
	}
});

test('relay endpoints: probe gives up after its timeout', async () => {
	const saved = globalThis.WebSocket;
	globalThis.WebSocket = class {
		close() {}
	};
	try {
		const t0 = Date.now();
		assert.equal(await relay.probeRelay('wss://wisp.baby/', 50), false);
		assert.ok(Date.now() - t0 < 1000);
	} finally {
		globalThis.WebSocket = saved;
	}
});
