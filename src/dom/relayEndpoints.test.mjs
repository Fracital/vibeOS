import assert from 'node:assert/strict';
import { test } from 'node:test';

const relay = await import('./relayEndpoints.ts');

test('relay endpoints: wisp.baby is primary with live WebSocket fallbacks (no SPA /wisp/ fallback)', () => {
	assert.deepEqual([...relay.RELAY_ENDPOINTS], [
		'wss://wisp.baby/',
		'wss://wisp.mercurywork.shop/',
		'wss://anura.pro/',
	]);
	assert.equal(relay.PRIMARY_RELAY, 'wss://wisp.baby/');
	assert.equal(relay.getRelayUrl(), 'wss://wisp.baby/', 'selection starts on the primary without waiting');
	assert.equal(relay.isKnownRelay('wss://wisp.baby/'), true);
	assert.equal(relay.isKnownRelay('wss://wisp.mercurywork.shop/'), true);
	assert.equal(relay.isKnownRelay('wss://anura.pro/'), true);
	assert.equal(relay.isKnownRelay('wss://vibeos.fracit.al/wisp/'), false);
	assert.equal(relay.isKnownRelay('wss://holywisp.fracit.al/'), false);
	assert.equal(relay.isKnownRelay('wss://example.test/'), false);
});

test('relay endpoints: probe picks the first endpoint in list order that opens', async () => {
	relay.resetRelayHealthForTest();
	const saved = globalThis.WebSocket;
	const opens = new Set(['wss://anura.pro/']);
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
		assert.equal(await relay.resolveRelayUrl(200), 'wss://anura.pro/');
		assert.equal(relay.getRelayUrl(), 'wss://anura.pro/');
		assert.deepEqual(changes, ['wss://anura.pro/']);

		// the fallback drops: switch back to the primary at once, then re-probe
		opens.clear();
		opens.add('wss://wisp.baby/');
		assert.equal(relay.reportRelayFailure('wss://anura.pro/'), 'wss://wisp.baby/');
		assert.equal(await relay.resolveRelayUrl(200), 'wss://wisp.baby/');
		off();
	} finally {
		globalThis.WebSocket = saved;
		relay.resetRelayHealthForTest();
	}
});

test('relay endpoints: supportsWebTransport disables WebTransport on WebSocket-only public relays', () => {
	const saved = globalThis.WebTransport;
	globalThis.WebTransport = class {};
	try {
		relay.resetRelayHealthForTest();
		assert.equal(relay.supportsWebTransport(), false);
		assert.equal(relay.supportsWebTransport('wss://wisp.baby/'), false);
		assert.equal(relay.supportsWebTransport('wss://wisp.mercurywork.shop/'), false);
		assert.equal(relay.supportsWebTransport('wss://anura.pro/'), false);
		assert.equal(relay.supportsWebTransport('wss://relay.example.test/'), true);
	} finally {
		globalThis.WebTransport = saved;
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
