import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	REMMINA_ICON_DATA_URI,
	REMMINA_PROTOCOL_ICONS,
	REMMINA_UI_ICONS,
	RFB_ENCODING_COPYRECT,
	RFB_ENCODING_DESKTOP_SIZE,
	RFB_ENCODING_RAW,
	RFB_RGBA32_PIXEL_FORMAT,
	RemminaProfileStore,
	RfbStreamParser,
	WISP_PACKET_CLOSE,
	WISP_PACKET_CONNECT,
	WISP_PACKET_DATA,
	buildRdpX224ConnectRequest,
	buildSpiceRedLinkMess,
	createDefaultProfile,
	decodeRawRectToRgba,
	decodeWispPacket,
	domKeyToX11Keysym,
	encodeClientCutText,
	encodeFramebufferUpdateRequest,
	encodeKeyEvent,
	encodePointerEvent,
	encodeSetEncodings,
	encodeSetPixelFormat,
	encodeWispClose,
	encodeWispConnect,
	encodeWispData,
	parseQuickConnect,
	parseRdpFile,
	parseRdpX224Response,
	parseRemminaIni,
	parseSpiceLinkReply,
	parseVvFile,
	serializeRemminaIni,
	vncDesEncryptChallenge,
} = await import('./remmina.ts');

// ============================================================================
// 1. .remmina INI / .rdp / .vv Parsing & Serialization
// ============================================================================

test('parseRemminaIni and serializeRemminaIni round-trip all fields', () => {
	const original = createDefaultProfile({
		id: 'prof-123',
		filename: 'prod_vnc_web01.remmina',
		name: 'Web 01 Console',
		group: 'Production',
		protocol: 'VNC',
		server: '10.0.0.15:5901',
		username: 'ops',
		password: 'secret',
		domain: 'CORP',
		labels: 'linux,prod',
		resolutionMode: 'custom',
		resolutionWidth: 1600,
		resolutionHeight: 900,
		colorDepth: 32,
		quality: 9,
		sound: 'local',
		security: 'tls',
		shareFolder: '/home/user/Public',
		disableClipboard: true,
		console: true,
		sshTunnelEnabled: true,
		sshTunnelLoopback: true,
		sshTunnelServer: 'bastion.example.com:2222',
		sshTunnelUsername: 'jump',
		sshTunnelAuth: 'identity',
		sshTunnelPrivateKey: '/home/user/.ssh/id_ed25519',
		viewOnly: true,
		scale: false,
		lastUsed: '2026-12-10T02:30:00.000Z',
	});

	const ini = serializeRemminaIni(original);
	assert.match(ini, /^\[remmina\]/m);
	assert.match(ini, /^protocol=VNC$/m);
	assert.match(ini, /^resolution_mode=1$/m);

	const parsed = parseRemminaIni(ini, original.filename);
	assert.deepEqual(parsed, original);
});

test('parseRdpFile parses standard Microsoft .rdp files', () => {
	const rdp = [
		'full address:s:winbox.corp.local:3390',
		'username:s:alice',
		'domain:s:CORP',
		'desktopwidth:i:1920',
		'desktopheight:i:1080',
		'session bpp:i:32',
		'administrative:i:1',
	].join('\r\n');

	const profile = parseRdpFile(rdp, 'WinBox.rdp');
	assert.equal(profile.name, 'WinBox');
	assert.equal(profile.protocol, 'RDP');
	assert.equal(profile.server, 'winbox.corp.local:3390');
	assert.equal(profile.username, 'alice');
	assert.equal(profile.domain, 'CORP');
	assert.equal(profile.resolutionMode, 'custom');
	assert.equal(profile.resolutionWidth, 1920);
	assert.equal(profile.resolutionHeight, 1080);
	assert.equal(profile.colorDepth, 32);
	assert.equal(profile.console, true);
});

test('parseVvFile parses virt-viewer SPICE files', () => {
	const vv = [
		'[virt-viewer]',
		'type=spice',
		'host=192.168.122.1',
		'port=5904',
		'password=vm-ticket',
		'title=Debian VM',
	].join('\n');

	const profile = parseVvFile(vv, 'debian.vv');
	assert.equal(profile.name, 'Debian VM');
	assert.equal(profile.protocol, 'SPICE');
	assert.equal(profile.server, '192.168.122.1:5904');
	assert.equal(profile.password, 'vm-ticket');
});

// ============================================================================
// 2. Quick Connect URL & Host[:Port] Parsing
// ============================================================================

test('parseQuickConnect handles schemes, credentials, VNC display numbers, IPv6, and WebSockets', () => {
	const vncUri = parseQuickConnect('vnc://alice:pw123@10.1.2.3:5902', 'RDP');
	assert.equal(vncUri.protocol, 'VNC');
	assert.equal(vncUri.host, '10.1.2.3');
	assert.equal(vncUri.port, 5902);
	assert.equal(vncUri.username, 'alice');
	assert.equal(vncUri.password, 'pw123');

	const vncDisplay = parseQuickConnect('desktop.lan:2', 'VNC');
	assert.equal(vncDisplay.protocol, 'VNC');
	assert.equal(vncDisplay.host, 'desktop.lan');
	assert.equal(vncDisplay.port, 5902);

	const vncDoubleColon = parseQuickConnect('desktop.lan::5910', 'VNC');
	assert.equal(vncDoubleColon.port, 5910);

	const rdpDomain = parseQuickConnect('rdp://ACME\\bob@rds.acme.test', 'VNC');
	assert.equal(rdpDomain.protocol, 'RDP');
	assert.equal(rdpDomain.domain, 'ACME');
	assert.equal(rdpDomain.username, 'bob');
	assert.equal(rdpDomain.host, 'rds.acme.test');
	assert.equal(rdpDomain.port, 3389);

	const sshTarget = parseQuickConnect('ssh://dev@192.168.1.50:2222', 'RDP');
	assert.equal(sshTarget.protocol, 'SSH');
	assert.equal(sshTarget.username, 'dev');
	assert.equal(sshTarget.host, '192.168.1.50');
	assert.equal(sshTarget.port, 2222);

	const ipv6 = parseQuickConnect('[::1]:5905', 'VNC');
	assert.equal(ipv6.host, '::1');
	assert.equal(ipv6.port, 5905);

	const wsVnc = parseQuickConnect('wss://vnc.example.com/websockify', 'RDP');
	assert.equal(wsVnc.protocol, 'VNC');
	assert.equal(wsVnc.wsUrl, 'wss://vnc.example.com/websockify');
	assert.equal(wsVnc.host, 'vnc.example.com');
	assert.equal(wsVnc.port, 443);

	const web = parseQuickConnect('https://portal.example.org/admin', 'RDP');
	assert.equal(web.protocol, 'WWW');
	assert.equal(web.rawUrl, 'https://portal.example.org/admin');
});

// ============================================================================
// 3. Profile Store CRUD & Persistence Adapter
// ============================================================================

test('RemminaProfileStore performs CRUD, duplicate, filter, and import/export', async () => {
	const backing = new Map();
	const adapter = {
		async loadAll() {
			return Array.from(backing.values());
		},
		async saveProfile(p) {
			backing.set(p.filename, { ...p });
		},
		async deleteProfile(p) {
			backing.delete(p.filename);
		},
	};

	const store = new RemminaProfileStore(adapter);
	await store.load(false);
	assert.equal(store.list().length, 0);

	const created = await store.create({
		name: 'Lab VNC',
		group: 'Lab',
		protocol: 'VNC',
		server: '10.20.0.5:5900',
	});
	assert.equal(store.list().length, 1);
	assert.equal(backing.size, 1);

	const updated = await store.update(created.id, { group: 'Staging', username: 'labuser' });
	assert.equal(updated?.group, 'Staging');
	assert.equal(store.get(created.id)?.username, 'labuser');

	const copy = await store.duplicate(created.id);
	assert.ok(copy);
	assert.notEqual(copy.id, created.id);
	assert.notEqual(copy.filename, created.filename);
	assert.equal(copy.name, 'Lab VNC (copy)');
	assert.equal(store.list().length, 2);

	await store.touchLastUsed(created.id, '2026-12-10T03:00:00.000Z');
	assert.equal(store.get(created.id)?.lastUsed, '2026-12-10T03:00:00.000Z');

	const filtered = store.filter('copy');
	assert.equal(filtered.length, 1);
	assert.equal(filtered[0].id, copy.id);

	const imported = await store.importText('[remmina]\nname=Imported SSH\nprotocol=SSH\nserver=10.0.0.1:22\n');
	assert.equal(imported.protocol, 'SSH');
	assert.equal(store.list().length, 3);

	const exported = store.exportAllIni();
	assert.match(exported, /name=Imported SSH/);

	const removed = await store.remove(copy.id);
	assert.equal(removed, true);
	assert.equal(store.list().length, 2);
	assert.equal(backing.size, 2);
});

// ============================================================================
// 4. Wisp Binary Packet Encoding & Decoding
// ============================================================================

test('Wisp CONNECT, DATA, and CLOSE packets encode and decode accurately', () => {
	const connectPkt = encodeWispConnect(7, 'vnc.local', 5900);
	const decConnect = decodeWispPacket(connectPkt);
	assert.ok(decConnect);
	assert.equal(decConnect.type, WISP_PACKET_CONNECT);
	assert.equal(decConnect.streamId, 7);
	assert.equal(decConnect.payload[0], 0x01); // TCP
	const portView = new DataView(decConnect.payload.buffer, decConnect.payload.byteOffset, decConnect.payload.byteLength);
	assert.equal(portView.getUint16(1, true), 5900);
	assert.equal(new TextDecoder().decode(decConnect.payload.subarray(3)), 'vnc.local');

	const dataPkt = encodeWispData(7, new Uint8Array([1, 2, 3, 4]));
	const decData = decodeWispPacket(dataPkt);
	assert.ok(decData);
	assert.equal(decData.type, WISP_PACKET_DATA);
	assert.deepEqual(Array.from(decData.payload), [1, 2, 3, 4]);

	const closePkt = encodeWispClose(7, 0x44);
	const decClose = decodeWispPacket(closePkt);
	assert.ok(decClose);
	assert.equal(decClose.type, WISP_PACKET_CLOSE);
	assert.equal(decClose.payload[0], 0x44);
});

// ============================================================================
// 5. RFB 3.8 Handshake, DES VNC Auth, and Framebuffer Decoding
// ============================================================================

test('vncDesEncryptChallenge produces deterministic 16-byte DES-ECB response', () => {
	const challenge = new Uint8Array([
		0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
		0xfe, 0xdc, 0xba, 0x98, 0x76, 0x54, 0x32, 0x10,
	]);
	const resp1 = vncDesEncryptChallenge(challenge, 'secret12');
	const resp2 = vncDesEncryptChallenge(challenge, 'secret12');
	const respDiff = vncDesEncryptChallenge(challenge, 'otherpwd');
	assert.equal(resp1.byteLength, 16);
	assert.deepEqual(resp1, resp2);
	assert.notDeepEqual(resp1, respDiff);
	// Different halves of the challenge produce different ciphertexts
	assert.notDeepEqual(resp1.subarray(0, 8), resp1.subarray(8, 16));
});

test('RfbStreamParser handles fragmented RFB 3.8 handshake, VNC Auth, ServerInit, and FramebufferUpdate', () => {
	const parser = new RfbStreamParser();

	// 1. Version banner delivered in two fragments
	const banner = new TextEncoder().encode('RFB 003.008\n');
	assert.deepEqual(parser.feed(banner.subarray(0, 5)), []);
	const vEvents = parser.feed(banner.subarray(5));
	assert.equal(vEvents.length, 1);
	assert.equal(vEvents[0].type, 'version');
	assert.equal(vEvents[0].major, 3);
	assert.equal(vEvents[0].minor, 8);

	// 2. Security types: [1 (None), 2 (VNC Auth)]
	const secEvents = parser.feed(new Uint8Array([2, 1, 2]));
	assert.equal(secEvents.length, 1);
	assert.deepEqual(secEvents[0], { type: 'security-types', types: [1, 2] });

	// 3. Switch to VNC Auth challenge (16 bytes)
	parser.expectVncChallenge();
	const challenge = new Uint8Array(16).fill(0xaa);
	const chEvents = parser.feed(challenge);
	assert.equal(chEvents.length, 1);
	assert.equal(chEvents[0].type, 'vnc-challenge');
	assert.deepEqual(chEvents[0].challenge, challenge);

	// 4. SecurityResult: 0 (OK)
	const okEvents = parser.feed(new Uint8Array([0, 0, 0, 0]));
	assert.deepEqual(okEvents, [{ type: 'security-result', ok: true }]);

	// 5. ServerInit: 640x480, 32bpp RGBA, desktop name "vibeOS"
	const nameBytes = new TextEncoder().encode('vibeOS');
	const serverInit = new Uint8Array(24 + nameBytes.length);
	const siView = new DataView(serverInit.buffer);
	siView.setUint16(0, 640, false);
	siView.setUint16(2, 480, false);
	serverInit[4] = 32; // bpp
	serverInit[5] = 24; // depth
	serverInit[6] = 0; // little-endian
	serverInit[7] = 1; // true-color
	siView.setUint16(8, 255, false);
	siView.setUint16(10, 255, false);
	siView.setUint16(12, 255, false);
	serverInit[14] = 0;
	serverInit[15] = 8;
	serverInit[16] = 16;
	siView.setUint32(20, nameBytes.length, false);
	serverInit.set(nameBytes, 24);

	const siEvents = parser.feed(serverInit);
	assert.equal(siEvents.length, 1);
	assert.equal(siEvents[0].type, 'server-init');
	assert.equal(siEvents[0].init.width, 640);
	assert.equal(siEvents[0].init.height, 480);
	assert.equal(siEvents[0].init.name, 'vibeOS');

	// 6. FramebufferUpdate with 3 rects: Raw (2x1), CopyRect, DesktopSize (-223)
	const fbUpdate = new Uint8Array(4 + (12 + 8) + (12 + 4) + 12);
	const fbView = new DataView(fbUpdate.buffer);
	fbUpdate[0] = 0; // FramebufferUpdate
	fbView.setUint16(2, 3, false); // 3 rects

	let off = 4;
	// Rect 1: Raw 2x1 at (10, 20)
	fbView.setUint16(off, 10, false);
	fbView.setUint16(off + 2, 20, false);
	fbView.setUint16(off + 4, 2, false);
	fbView.setUint16(off + 6, 1, false);
	fbView.setInt32(off + 8, RFB_ENCODING_RAW, false);
	off += 12;
	fbUpdate.set([255, 0, 128, 0, 10, 20, 30, 0], off);
	off += 8;

	// Rect 2: CopyRect 4x4 to (50, 60) from (5, 6)
	fbView.setUint16(off, 50, false);
	fbView.setUint16(off + 2, 60, false);
	fbView.setUint16(off + 4, 4, false);
	fbView.setUint16(off + 6, 4, false);
	fbView.setInt32(off + 8, RFB_ENCODING_COPYRECT, false);
	off += 12;
	fbView.setUint16(off, 5, false);
	fbView.setUint16(off + 2, 6, false);
	off += 4;

	// Rect 3: DesktopSize 800x600
	fbView.setUint16(off, 0, false);
	fbView.setUint16(off + 2, 0, false);
	fbView.setUint16(off + 4, 800, false);
	fbView.setUint16(off + 6, 600, false);
	fbView.setInt32(off + 8, RFB_ENCODING_DESKTOP_SIZE, false);

	// Feed byte-by-byte to verify incremental reassembly
	const collected = [];
	for (let i = 0; i < fbUpdate.length; i++) {
		collected.push(...parser.feed(fbUpdate.subarray(i, i + 1)));
	}
	assert.equal(collected.length, 1);
	assert.equal(collected[0].type, 'framebuffer-update');
	assert.equal(collected[0].rects.length, 3);

	const [rawRect, copyRect, sizeRect] = collected[0].rects;
	assert.equal(rawRect.encoding, 'raw');
	const rgba = decodeRawRectToRgba(rawRect.data, rawRect.width, rawRect.height, RFB_RGBA32_PIXEL_FORMAT);
	assert.deepEqual(Array.from(rgba), [255, 0, 128, 255, 10, 20, 30, 255]);

	assert.deepEqual(copyRect, {
		encoding: 'copyrect',
		x: 50,
		y: 60,
		width: 4,
		height: 4,
		srcX: 5,
		srcY: 6,
	});
	assert.deepEqual(sizeRect, {
		encoding: 'desktopsize',
		width: 800,
		height: 600,
	});

	// 7. Bell + ServerCutText coalesced in one chunk
	const cutText = new TextEncoder().encode('hello clipboard');
	const combined = new Uint8Array(1 + 8 + cutText.length);
	combined[0] = 2; // Bell
	combined[1] = 3; // ServerCutText
	new DataView(combined.buffer).setUint32(5, cutText.length, false);
	combined.set(cutText, 9);

	const miscEvents = parser.feed(combined);
	assert.deepEqual(miscEvents, [
		{ type: 'bell' },
		{ type: 'server-cut-text', text: 'hello clipboard' },
	]);
});

test('RFB client message encoders and X11 keysym mapper produce valid packets', () => {
	const spf = encodeSetPixelFormat(RFB_RGBA32_PIXEL_FORMAT);
	assert.equal(spf.byteLength, 20);
	assert.equal(spf[0], 0);
	assert.equal(spf[4], 32);

	const enc = encodeSetEncodings([RFB_ENCODING_RAW, RFB_ENCODING_COPYRECT, RFB_ENCODING_DESKTOP_SIZE]);
	assert.equal(enc.byteLength, 16);
	assert.equal(enc[0], 2);
	assert.equal(new DataView(enc.buffer).getInt32(12, false), -223);

	const fbur = encodeFramebufferUpdateRequest(true, 0, 0, 1280, 720);
	assert.equal(fbur.byteLength, 10);
	assert.equal(fbur[0], 3);
	assert.equal(fbur[1], 1);

	const keyEv = encodeKeyEvent(true, domKeyToX11Keysym('Enter', 'Enter'));
	assert.equal(keyEv.byteLength, 8);
	assert.equal(new DataView(keyEv.buffer).getUint32(4, false), 0xff0d);

	const ptrEv = encodePointerEvent(1, 320, 240);
	assert.equal(ptrEv.byteLength, 6);
	assert.equal(ptrEv[1], 1);
	assert.equal(new DataView(ptrEv.buffer).getUint16(2, false), 320);

	const cut = encodeClientCutText('abc');
	assert.equal(cut.byteLength, 11);
	assert.equal(cut[0], 6);
	assert.equal(new DataView(cut.buffer).getUint32(4, false), 3);

	assert.equal(domKeyToX11Keysym('a', 'KeyA'), 0x61);
	assert.equal(domKeyToX11Keysym('Escape', 'Escape'), 0xff1b);
	assert.equal(domKeyToX11Keysym('F12', 'F12'), 0xffc9);
});

// ============================================================================
// 6. RDP X.224 & SPICE REDQ Handshake Helpers
// ============================================================================

test('RDP X.224 and SPICE REDQ builders and response parsers work', () => {
	const rdpReq = buildRdpX224ConnectRequest(0x03);
	assert.equal(rdpReq.byteLength, 19);
	assert.equal(rdpReq[0], 0x03);
	assert.equal(rdpReq[5], 0xe0);

	// Mock X.224 Connection Confirm selecting CredSSP/NLA (0x02)
	const rdpResp = new Uint8Array(19);
	const rv = new DataView(rdpResp.buffer);
	rdpResp[0] = 0x03;
	rv.setUint16(2, 19, false);
	rdpResp[4] = 14;
	rdpResp[5] = 0xd0;
	rdpResp[11] = 0x02; // TYPE_RDP_NEG_RSP
	rv.setUint16(13, 8, true);
	rv.setUint32(15, 2, true); // PROTOCOL_HYBRID
	const parsedRdp = parseRdpX224Response(rdpResp);
	assert.equal(parsedRdp.ok, true);
	assert.match(parsedRdp.protocol ?? '', /CredSSP/);

	const spiceReq = buildSpiceRedLinkMess();
	assert.equal(spiceReq.byteLength, 36);
	assert.equal(String.fromCharCode(...spiceReq.subarray(0, 4)), 'REDQ');

	const spiceResp = new Uint8Array(20);
	spiceResp.set([0x52, 0x45, 0x44, 0x51], 0);
	const sv = new DataView(spiceResp.buffer);
	sv.setUint32(4, 2, true);
	sv.setUint32(8, 2, true);
	sv.setUint32(16, 0, true);
	const parsedSpice = parseSpiceLinkReply(spiceResp);
	assert.equal(parsedSpice.ok, true);
	assert.match(parsedSpice.detail, /SPICE v2\.2/);
});

// ============================================================================
// 7. Real Tango Icon References (No Invented SVGs)
// ============================================================================

test('all Remmina protocol and UI icons reference existing Tango PNG assets', () => {
	const tangoRoot = path.resolve(import.meta.dirname, '../../tango');
	assert.ok(!REMMINA_ICON_DATA_URI.startsWith('data:image/svg+xml'));
	assert.match(REMMINA_ICON_DATA_URI, /\/tango\/.+\.png$/);

	const allPaths = [
		...Object.values(REMMINA_PROTOCOL_ICONS),
		...Object.values(REMMINA_UI_ICONS),
	];
	assert.ok(allPaths.length >= 20);
	for (const rel of allPaths) {
		const full = path.join(tangoRoot, rel);
		assert.ok(fs.existsSync(full), `Missing Tango icon asset: ${rel}`);
	}
});
