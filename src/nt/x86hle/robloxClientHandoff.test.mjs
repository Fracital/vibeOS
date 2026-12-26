import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	ROBLOX_BINARY_PLACE_MAGIC,
	buildRobloxPlayFrameUrl,
	detectRobloxPlaceKind,
	handoffStudioPlaceToWebClient,
	sanitizeRccPlaceToken,
} from './robloxClientHandoff.ts';

function makeBinaryPlace(extra = [0xff, 0xaa, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]) {
	const out = new Uint8Array(ROBLOX_BINARY_PLACE_MAGIC.byteLength + extra.length);
	out.set(ROBLOX_BINARY_PLACE_MAGIC, 0);
	out.set(extra, ROBLOX_BINARY_PLACE_MAGIC.byteLength);
	return out;
}

const SAMPLE_EVENT = {
	exePath: 'C:\\RobloxStudio\\RobloxStudioBeta.exe',
	rawParameters:
		'-parentPid 1200 -parentSessionGuid {1111-2222} -instanceId inst-42 -baseUrl https://roblox.int.eli.gift -task StartServer -localPlaceFile C:\\RobloxStudio\\Places\\baseplate.rbxlx -port 53640',
	parentPid: 1200,
	parentSessionGuid: '{1111-2222}',
	instanceId: 'inst-42',
	baseUrl: 'https://roblox.int.eli.gift',
	channel: 'production',
	task: 'StartServer',
	localPlaceFile: 'C:\\RobloxStudio\\Places\\baseplate.rbxlx',
	port: 53640,
	args: [],
	syntheticPid: 4304,
	syntheticTid: 4308,
};

test('detectRobloxPlaceKind identifies binary .rbxl, XML .rbxlx, and rejects garbage', () => {
	assert.equal(detectRobloxPlaceKind(makeBinaryPlace()), 'rbxl');
	assert.equal(
		detectRobloxPlaceKind(new TextEncoder().encode('<roblox version="4"><Item class="Workspace"/></roblox>')),
		'rbxlx',
	);
	assert.equal(
		detectRobloxPlaceKind(
			new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('  <?xml version="1.0"?><roblox version="4"/>')]),
		),
		'rbxlx',
	);
	assert.equal(detectRobloxPlaceKind(new Uint8Array([0x00, 0x01, 0x02, 0x03])), null);
	assert.equal(detectRobloxPlaceKind(new TextEncoder().encode('<html>not a place</html>')), null);
});

test('sanitizeRccPlaceToken strips directory traversal and appends canonical extension', () => {
	assert.equal(sanitizeRccPlaceToken('C:\\Temp\\My Place (v2).rbxl', 'rbxl'), 'My_Place_v2_.rbxl');
	assert.equal(sanitizeRccPlaceToken('../evil/../../baseplate.rbxlx', 'rbxlx'), 'baseplate.rbxlx');
	assert.equal(sanitizeRccPlaceToken('!!!', 'rbxl'), 'studio_place.rbxl');
});

test('buildRobloxPlayFrameUrl constructs exact /play-frame URL with wss wt-relay and ws room endpoints', () => {
	const raw = buildRobloxPlayFrameUrl({
		baseUrl: 'https://roblox.int.eli.gift/',
		roomId: 'room-abc',
		ticket: 'deadbeef1234',
		placeId: 'studio_inst-42',
		title: 'Studio StartServer (studio_inst-42)',
		creator: 'Roblox Studio',
	});
	const u = new URL(raw);
	assert.equal(u.origin, 'https://roblox.int.eli.gift');
	assert.equal(u.pathname, '/play-frame');
	assert.equal(u.searchParams.get('roomId'), 'room-abc');
	assert.equal(u.searchParams.get('ticket'), 'deadbeef1234');
	// Non-numeric place names normalize to 1818 so WebClient.wasm does not abort with "no startup place id".
	assert.equal(u.searchParams.get('placeId'), '1818');
	const numericUrl = new URL(
		buildRobloxPlayFrameUrl({
			baseUrl: 'https://roblox.int.eli.gift/',
			roomId: 'room-abc',
			ticket: 'deadbeef1234',
			placeId: 130115623709809,
		}),
	);
	assert.equal(numericUrl.searchParams.get('placeId'), '130115623709809');
	assert.equal(
		u.searchParams.get('wsRelayUrl'),
		'wss://roblox.int.eli.gift/rcc/rooms/room-abc/ws?ticket=deadbeef1234',
	);
	assert.equal(
		u.searchParams.get('wtRelayUrl'),
		'wss://roblox.int.eli.gift/wt-relay?room=room-abc&ticket=deadbeef1234',
	);
});

test('handoffStudioPlaceToWebClient reads guest VFS place, uploads to /rcc/places, creates/joins room, and tears down', async () => {
	const xmlBytes = new TextEncoder().encode(
		'<roblox version="4"><Item class="Workspace"><Properties><string name="Name">Workspace</string></Properties></Item></roblox>',
	);
	const vfs = new Map([['/c/robloxstudio/places/baseplate.rbxlx', xmlBytes]]);
	const ntKernel = {
		objectManager: {
			windowsToPosix(winPath) {
				return '/' + winPath.replace(/^([A-Za-z]):\\/, (_, d) => `${d.toLowerCase()}/`).replace(/\\/g, '/').toLowerCase();
			},
		},
		fs: {
			async readFileBytes(p) {
				const b = vfs.get(p);
				if (!b) throw new Error(`ENOENT ${p}`);
				return b;
			},
		},
	};

	const calls = [];
	const fetchImpl = async (input, init = {}) => {
		const url = String(input);
		const method = (init.method ?? 'GET').toUpperCase();
		calls.push({ method, url, bodyLen: init.body instanceof Uint8Array ? init.body.byteLength : String(init.body ?? '').length });
		if (method === 'POST' && url.includes('/rcc/places/')) {
			return new Response(
				JSON.stringify({
					name: 'studio_inst-42',
					file: 'studio_inst-42.rbxlx',
					size: xmlBytes.byteLength,
					classes: 1,
					instances: 1,
				}),
				{ status: 201, headers: { 'content-type': 'application/json' } },
			);
		}
		if (method === 'POST' && url.endsWith('/rcc/rooms')) {
			return new Response(
				JSON.stringify({
					id: 'rm-777',
					place: 'studio_inst-42',
					title: 'Studio StartServer (studio_inst-42)',
					state: 'open',
					players: 0,
					maxPlayers: 12,
					join: '/rcc/rooms/rm-777/join',
					ws: '/rcc/rooms/rm-777/ws',
				}),
				{ status: 201, headers: { 'content-type': 'application/json' } },
			);
		}
		if (method === 'POST' && url.endsWith('/rcc/rooms/rm-777/join')) {
			return new Response(
				JSON.stringify({
					roomId: 'rm-777',
					placeId: 'studio_inst-42',
					joinUrl: '/rcc/rooms/rm-777/ws?ticket=tok999',
					ws: '/rcc/rooms/rm-777/ws?ticket=tok999',
					ticket: 'tok999',
					isGuest: false,
					username: 'vida',
					players: 0,
					maxPlayers: 12,
					instanceCount: 1,
					servicePropCount: 14,
					replayEvents: 3,
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			);
		}
		if (method === 'DELETE' && url.endsWith('/rcc/rooms/rm-777')) {
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		}
		return new Response(JSON.stringify({ error: 'unexpected route' }), { status: 404 });
	};

	const result = await handoffStudioPlaceToWebClient(SAMPLE_EVENT, {
		ntKernel,
		fetchImpl,
	});

	assert.equal(result.ok, true);
	assert.equal(result.stage, 'ready');
	assert.equal(result.placeKind, 'rbxlx');
	assert.equal(result.placeBytesLength, xmlBytes.byteLength);
	assert.equal(result.uploadedPlace?.name, 'studio_inst-42');
	assert.equal(result.room?.id, 'rm-777');
	assert.equal(result.join?.ticket, 'tok999');
	assert.ok(result.playFrameUrl?.startsWith('https://roblox.int.eli.gift/play-frame?'));

	await result.stop();
	assert.deepEqual(
		calls.map((c) => `${c.method} ${new URL(c.url).pathname}`),
		[
			'POST /rcc/places/studio_inst-42.rbxlx',
			'POST /rcc/rooms',
			'POST /rcc/rooms/rm-777/join',
			'DELETE /rcc/rooms/rm-777',
		],
	);
});

test('handoffStudioPlaceToWebClient reports 403 claim_required honestly when upload requires signed-in account', async () => {
	const fetchImpl = async () =>
		new Response(
			JSON.stringify({
				error: 'claim_required',
				code: 'GUEST_ACCOUNT_UNCLAIMED',
				message: 'Claim your Guest account by signing up to create private servers or upload places.',
			}),
			{ status: 403, headers: { 'content-type': 'application/json' } },
		);

	const result = await handoffStudioPlaceToWebClient(SAMPLE_EVENT, {
		placeBytes: makeBinaryPlace(),
		fetchImpl,
	});

	assert.equal(result.ok, false);
	assert.equal(result.stage, 'upload_place');
	assert.equal(result.httpStatus, 403);
	assert.equal(result.errorCode, 'GUEST_ACCOUNT_UNCLAIMED');
	assert.match(result.error ?? '', /403/);
});
