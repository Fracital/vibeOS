import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import {
	computeOverlayRect,
	DEFAULT_CAMERA_FOV,
	DEFAULT_LOCAL_RCC_BASE_URL,
	normalizeCameraCFrame,
	RobloxViewportBridge,
	STUDIO_GRAPHICS_MODE_NO_GRAPHICS,
	STUDIO_VIEWPORT_SCHEMA_VERSION,
	STUDIO_VIEWPORT_VAS,
} from './robloxViewportBridge.ts';

function startTestServer(handler) {
	return new Promise((resolve, reject) => {
		const requests = [];
		const server = http.createServer((req, res) => {
			const chunks = [];
			req.on('data', (chunk) => chunks.push(chunk));
			req.on('end', () => {
				const rawBody = Buffer.concat(chunks);
				const entry = {
					method: req.method,
					url: req.url,
					contentType: req.headers['content-type'] ?? '',
					rawBody,
					json: null,
				};
				if (entry.contentType.includes('application/json') && rawBody.length > 0) {
					entry.json = JSON.parse(rawBody.toString('utf8'));
				}
				requests.push(entry);
				handler(entry, res);
			});
		});
		server.on('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const addr = server.address();
			resolve({
				server,
				requests,
				baseUrl: `http://127.0.0.1:${addr.port}`,
				close: () => new Promise((r) => server.close(() => r())),
			});
		});
	});
}

function sendJson(res, status, obj) {
	const body = JSON.stringify(obj);
	res.writeHead(status, { 'Content-Type': 'application/json' });
	res.end(body);
}

test('STUDIO_VIEWPORT_VAS exposes all verified schema 1.2.0 addresses', () => {
	assert.equal(STUDIO_VIEWPORT_SCHEMA_VERSION, '1.2.0');
	assert.equal(STUDIO_GRAPHICS_MODE_NO_GRAPHICS, 9);
	assert.equal(DEFAULT_LOCAL_RCC_BASE_URL, 'http://127.0.0.1:53640');
	assert.deepEqual(STUDIO_VIEWPORT_VAS, {
		SERVER_REPLICATOR: 0x47b66dc,
		JOIN_DATA_ITEM_V2: 0x47b9e8c,
		CHANGE_PROPERTY_ITEM: 0x47b91b4,
		EVENT_INVOCATION_ITEM: 0x47b952c,
		INSTANCE_REMOVAL_ITEM: 0x47beacc,
		SCENE_UPDATER: 0x10edb50,
		SCENE_UPDATER_UPDATE_CFRAME: 0x10f4a50,
		SERIALIZER_BINARY_WRITER: 0x1582220,
		SERIALIZER_OSTREAM_WRITER: 0x1583350,
		QOGRE_WIDGET_CTOR: 0xbf1c30,
		QOGRE_WIDGET_VTABLE: 0x3f36a74,
		GRAPHICS_MODE_GLOBAL: 0x5cb8b04,
	});
});

test('coalesces consecutive single create ops into one batch POST /delta', async () => {
	const srv = await startTestServer((req, res) => {
		if (req.url === '/delta' && req.json?.op === 'create' && Array.isArray(req.json.instances)) {
			sendJson(res, 200, { ok: true, created: req.json.instances.length });
			return;
		}
		sendJson(res, 200, { ok: true });
	});
	try {
		const bridge = new RobloxViewportBridge({ baseUrl: srv.baseUrl });
		bridge.enqueueDelta({
			op: 'create',
			id: 2097152,
			class: 'Part',
			parent: 'Workspace',
			props: { Name: 'PartA', Size: [4, 1, 2] },
		});
		bridge.enqueueDelta({
			op: 'create',
			id: 2097153,
			class: 'Part',
			parent: 2097152,
			props: { Name: 'PartB', Color: [255, 0, 128] },
		});
		assert.equal(bridge.pendingCount, 2);

		const results = await bridge.flush();
		assert.equal(bridge.pendingCount, 0);
		assert.equal(results.length, 1);
		assert.deepEqual(results[0], { ok: true, created: 2 });
		assert.equal(srv.requests.length, 1);
		assert.equal(srv.requests[0].method, 'POST');
		assert.equal(srv.requests[0].url, '/delta');
		assert.deepEqual(srv.requests[0].json, {
			op: 'create',
			instances: [
				{
					id: 2097152,
					class: 'Part',
					parent: 'Workspace',
					props: { Name: 'PartA', Size: [4, 1, 2] },
				},
				{
					id: 2097153,
					class: 'Part',
					parent: 2097152,
					props: { Name: 'PartB', Color: [255, 0, 128] },
				},
			],
		});
		bridge.dispose();
	} finally {
		await srv.close();
	}
});

test('microtask auto-flush sends queued deltas without manual flush()', async () => {
	const srv = await startTestServer((_req, res) => {
		sendJson(res, 200, { ok: true });
	});
	try {
		const bridge = new RobloxViewportBridge({ baseUrl: srv.baseUrl });
		bridge.enqueueDelta({ op: 'set', id: 100, prop: 'Anchored', value: true, class: 'Part' });
		bridge.enqueueDelta({ op: 'reparent', id: 100, parent: 'ReplicatedStorage' });
		// Wait for the microtask flush and HTTP round-trips (bounded poll under parallel load).
		const deadline = Date.now() + 2000;
		while (Date.now() < deadline && !(srv.requests.length >= 2 && bridge.pendingCount === 0)) {
			await new Promise((r) => setTimeout(r, 10));
		}
		assert.equal(bridge.pendingCount, 0);
		assert.equal(srv.requests.length, 2);
		assert.deepEqual(srv.requests.map((r) => r.json.op), ['set', 'reparent']);
		bridge.dispose();
	} finally {
		await srv.close();
	}
});

test('sends every delta op (create, set, reparent, delete, camera, event) in order', async () => {
	const srv = await startTestServer((req, res) => {
		if (req.json?.op === 'camera') {
			sendJson(res, 200, { ok: true, cam_event_id: 2097160, bytes: 64 });
			return;
		}
		if (req.json?.op === 'delete') {
			sendJson(res, 200, { ok: true, id: req.json.id, bytes: 5 });
			return;
		}
		sendJson(res, 200, { ok: true, id: req.json?.id ?? 0 });
	});
	try {
		const bridge = new RobloxViewportBridge({ baseUrl: srv.baseUrl });
		const camCf = [1, 2, 3, 1, 0, 0, 0, 1, 0, 0, 0, 1];
		bridge.enqueueDelta({ op: 'create', id: 2097152, class: 'Part', parent: 'Workspace' });
		bridge.enqueueDelta({ op: 'set', id: 2097152, prop: 'Transparency', value: 0.5, class: 'Part' });
		bridge.enqueueDelta({ op: 'reparent', id: 2097152, parent: 'Workspace' });
		bridge.enqueueDelta({ op: 'event', id: 2097160, name: 'OnClientEvent', class: 'RemoteEvent', args: ['ping'] });
		bridge.enqueueDelta({ op: 'camera', cframe: camCf, fov: 60 });
		bridge.enqueueDelta({ op: 'delete', id: 2097152 });

		const results = await bridge.flush();
		assert.equal(results.length, 6);
		assert.equal(srv.requests.length, 6);
		assert.deepEqual(
			srv.requests.map((r) => r.json.op),
			['create', 'set', 'reparent', 'event', 'camera', 'delete'],
		);
		assert.deepEqual(srv.requests[0].json, {
			op: 'create',
			id: 2097152,
			class: 'Part',
			parent: 'Workspace',
		});
		assert.deepEqual(srv.requests[1].json, {
			op: 'set',
			id: 2097152,
			prop: 'Transparency',
			value: 0.5,
			class: 'Part',
		});
		assert.deepEqual(srv.requests[2].json, {
			op: 'reparent',
			id: 2097152,
			parent: 'Workspace',
		});
		assert.deepEqual(srv.requests[3].json, {
			op: 'event',
			id: 2097160,
			name: 'OnClientEvent',
			class: 'RemoteEvent',
			args: ['ping'],
		});
		assert.deepEqual(srv.requests[4].json, {
			op: 'camera',
			cframe: camCf,
			fov: 60,
		});
		assert.deepEqual(srv.requests[5].json, {
			op: 'delete',
			id: 2097152,
		});
		assert.equal(results[4].cam_event_id, 2097160);
		assert.equal(results[5].bytes, 5);
		bridge.dispose();
	} finally {
		await srv.close();
	}
});

test('syncCamera pads 3-element position cframe to identity rotation 12-float array', async () => {
	const srv = await startTestServer((_req, res) => {
		sendJson(res, 200, { ok: true, cam_event_id: 2097161 });
	});
	try {
		const bridge = new RobloxViewportBridge({ baseUrl: srv.baseUrl });
		const res = await bridge.syncCamera([10, 20, -5]);
		assert.equal(res.ok, true);
		assert.equal(res.cam_event_id, 2097161);
		assert.deepEqual(srv.requests[0].json, {
			op: 'camera',
			cframe: [10, 20, -5, 1, 0, 0, 0, 1, 0, 0, 0, 1],
			fov: DEFAULT_CAMERA_FOV,
		});
		assert.throws(() => normalizeCameraCFrame([1, 2]), RangeError);
		assert.throws(() => normalizeCameraCFrame([0, NaN, 0]), RangeError);
		await assert.rejects(() => bridge.syncCamera([0, 0, 0], 0), RangeError);
		bridge.dispose();
	} finally {
		await srv.close();
	}
});

test('sendSnapshot posts raw rbxl bytes and sendSnapshotPath matches session.c', async () => {
	const srv = await startTestServer((req, res) => {
		if (req.url === '/snapshot') {
			sendJson(res, 200, { ok: true });
			return;
		}
		sendJson(res, 404, { error: 'not found' });
	});
	try {
		const bridge = new RobloxViewportBridge({ baseUrl: srv.baseUrl });
		const bytes = new Uint8Array([0x3c, 0x72, 0x6f, 0x62, 0x6c, 0x6f, 0x78, 0x21]);
		const r1 = await bridge.sendSnapshot(bytes);
		assert.deepEqual(r1, { ok: true });
		assert.equal(srv.requests[0].url, '/snapshot');
		assert.equal(srv.requests[0].contentType, 'application/octet-stream');
		assert.deepEqual(new Uint8Array(srv.requests[0].rawBody), bytes);

		const r2 = await bridge.sendSnapshotPath('/tmp/test.rbxl');
		assert.deepEqual(r2, { ok: true });
		assert.equal(srv.requests[1].url, '/snapshot');
		assert.equal(srv.requests[1].contentType, 'application/json');
		assert.deepEqual(srv.requests[1].json, { op: 'snapshot', rbxl_path: '/tmp/test.rbxl' });
		bridge.dispose();
	} finally {
		await srv.close();
	}
});

test('surfaces HTTP errors and invokes onError callback', async () => {
	const srv = await startTestServer((_req, res) => {
		sendJson(res, 400, { error: 'unknown op: event' });
	});
	try {
		const seenErrors = [];
		const bridge = new RobloxViewportBridge({
			baseUrl: srv.baseUrl,
			onError: (err, delta) => seenErrors.push({ message: err.message, op: delta?.op }),
		});
		bridge.enqueueDelta({ op: 'event', id: 1, name: 'Test' });
		await assert.rejects(() => bridge.flush(), /local-rcc \/delta failed \(400\): unknown op: event/);
		assert.equal(seenErrors.length, 1);
		assert.equal(seenErrors[0].op, 'event');

		await assert.rejects(
			() => bridge.sendSnapshot(new Uint8Array([1, 2, 3])),
			/local-rcc \/snapshot failed \(400\)/,
		);
		bridge.dispose();
	} finally {
		await srv.close();
	}
});

test('dispose clears pending queue and ignores subsequent enqueues', async () => {
	const srv = await startTestServer((_req, res) => {
		sendJson(res, 200, { ok: true });
	});
	try {
		const bridge = new RobloxViewportBridge({ baseUrl: srv.baseUrl });
		bridge.enqueueDelta({ op: 'delete', id: 42 });
		bridge.dispose();
		assert.equal(bridge.disposed, true);
		assert.equal(bridge.pendingCount, 0);
		bridge.enqueueDelta({ op: 'delete', id: 43 });
		const res = await bridge.flush();
		assert.deepEqual(res, []);
		assert.equal(srv.requests.length, 0);
	} finally {
		await srv.close();
	}
});

test('computeOverlayRect handles DPR scaling, clamping, and hidden widgets', () => {
	const rect = computeOverlayRect({ x: 120, y: 84, width: 800, height: 600 }, 1.5);
	assert.deepEqual(rect, {
		cssLeft: 120,
		cssTop: 84,
		cssWidth: 800,
		cssHeight: 600,
		pixelWidth: 1200,
		pixelHeight: 900,
		devicePixelRatio: 1.5,
		visible: true,
	});

	const zero = computeOverlayRect({ x: 0, y: 0, width: -10, height: 0 }, 0);
	assert.deepEqual(zero, {
		cssLeft: 0,
		cssTop: 0,
		cssWidth: 0,
		cssHeight: 0,
		pixelWidth: 0,
		pixelHeight: 0,
		devicePixelRatio: 1,
		visible: false,
	});
});
