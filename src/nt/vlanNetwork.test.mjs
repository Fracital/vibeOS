// vLAN plumbing for the page: the HLE Wisp mux joins the relay's virtual LAN (holyWisp 0xE6),
// publishes the adapter to src/dom/networkState.ts, ipconfig shows it, and Node servers listen on it
// through the Dusk relay adapter. Run: node --experimental-transform-types --test src/nt/vlanNetwork.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
		return next(specifier, context);
	},
});

delete globalThis.BroadcastChannel;
const net = await import('../dom/networkState.ts');
const { WispMux } = await import('./x86hle/wispStream.ts');
const { createDuskVlanRelay } = await import('../dom/duskVlanRelay.ts');
const { CmdProcessor } = await import('./cmdProcessor.ts');

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const le32 = (n) => {
	const b = new Uint8Array(4);
	new DataView(b.buffer).setUint32(0, n >>> 0, true);
	return b;
};

// a v2 relay offering credit both ways and a vLAN on 10.66.0.0/16
function vlanRelay() {
	const r = { ws: null, joins: [], listens: [], leaves: 0, sentToStream: new Map(), vip: [10, 66, 4, 7] };
	const pkt = (type, id, payload = new Uint8Array(0)) => {
		const p = new Uint8Array(5 + payload.length);
		p[0] = type;
		new DataView(p.buffer).setUint32(1, id >>> 0, true);
		p.set(payload, 5);
		return p;
	};
	const vlan = (id, op, body = []) => pkt(0xe6, id, new Uint8Array([op, ...body]));
	r.send = (p) => setTimeout(() => r.ws.onmessage?.({ data: p.buffer.slice(p.byteOffset, p.byteOffset + p.byteLength) }), 0);
	r.pkt = pkt;
	r.vlan = vlan;
	r.factory = (url, protocols) => {
		const ws = {
			url,
			binaryType: '',
			readyState: 0,
			protocol: protocols?.includes('wisp-v2') ? 'wisp-v2' : '',
			onopen: null,
			onmessage: null,
			onclose: null,
			onerror: null,
			send(d) {
				r.onClient(new Uint8Array(d));
			},
			close() {
				this.readyState = 3;
				this.onclose?.();
			},
		};
		r.ws = ws;
		setTimeout(() => {
			ws.readyState = 1;
			ws.onopen?.();
			const exts = [
				[0x01, []],
				[0x05, []],
				[0xe2, []],
				[0xe4, [...le32(1 << 20)]],
				[0xe6, [1, 0, 10, 66, 0, 0, 16]],
			];
			const body = [];
			for (const [id, meta] of exts) body.push(id, ...le32(meta.length), ...meta);
			const info = new Uint8Array([0x05, 0, 0, 0, 0, 2, 1, ...body]);
			r.send(info);
		}, 0);
		return ws;
	};
	r.onClient = (p) => {
		const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
		const type = p[0];
		const id = v.getUint32(1, true);
		if (type === 0x05) {
			r.clientInfo = p;
			r.send(pkt(0x03, 0, le32(128)));
			return;
		}
		if (type === 0xe6) {
			const op = p[5];
			if (op === 0x01) {
				const roomLen = p[6];
				const room = new TextDecoder().decode(p.subarray(7, 7 + roomLen));
				const nameLen = p[7 + roomLen];
				const name = new TextDecoder().decode(p.subarray(8 + roomLen, 8 + roomLen + nameLen));
				r.joins.push({ room, name });
				const assign = [...r.vip, ...le32(42), 1, 2, 3, 4, 5, 6, 7, 8, 64, 0];
				r.send(vlan(0, 0x81, assign));
				r.send(vlan(0, 0x87, [0, ...le32(42)]));
				const peerName = new TextEncoder().encode('alice');
				r.send(vlan(0, 0x83, [1, ...le32(43), 10, 66, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, peerName.length, ...peerName]));
				r.send(vlan(0, 0x86));
			} else if (op === 0x02) r.leaves++;
			else if (op === 0x03) r.listens.push({ proto: p[6], port: v.getUint16(7, true) });
			return;
		}
		if (type === 0x02) {
			const list = r.sentToStream.get(id) ?? [];
			list.push(new TextDecoder().decode(p.subarray(5)));
			r.sentToStream.set(id, list);
		}
	};
	// another member connects to port on our vIP: ACCEPT on a server stream, then its bytes
	r.accept = (streamId, port, text) => {
		const body = [0x01, 10, 66, 9, 9, ...[0xc0, 0x00], ...r.vip, port & 0xff, port >>> 8];
		r.send(vlan(streamId, 0x85, body));
		r.send(pkt(0x03, streamId, le32(128)));
		r.send(pkt(0x02, streamId, new TextEncoder().encode(text)));
	};
	return r;
}

test('the mux joins the vLAN, publishes the adapter, and renews and releases on request', async () => {
	const relay = vlanRelay();
	const published = [];
	const mux = new WispMux(relay.factory, 'wss://relay.test/', undefined, {
		vlan: { room: 'lan-party', name: 'DESKTOP-VIBE', clientKey: new Uint8Array(16).fill(7) },
		onVlanState: (s) => {
			published.push(s);
			net.publishVlanState('host', s);
		},
	});
	mux.vlanEnsure();
	await tick(20);
	const s = net.getNetworkState().vlan;
	assert.equal(s.state, 'joined');
	assert.equal(net.ipToString(s.vip), '10.66.4.7');
	assert.equal(s.prefixLen, 16);
	assert.equal(s.memberId, 42);
	assert.equal(s.ownerMemberId, 42);
	assert.equal(s.playerId, '0102030405060708');
	assert.equal(s.room, 'lan-party');
	assert.equal(s.name, 'DESKTOP-VIBE');
	assert.equal(s.members.length, 1);
	assert.equal(s.members[0].name, 'alice');
	assert.deepEqual(relay.joins, [{ room: 'lan-party', name: 'DESKTOP-VIBE' }]);
	// the INFO named the vLAN back with version 1
	assert.ok(relay.clientInfo.includes(0xe6));

	mux.vlanRelease();
	await tick(5);
	assert.equal(net.getNetworkState().vlan.state, 'released');
	assert.equal(net.getNetworkState().vlan.vip, 0);
	assert.equal(relay.leaves, 1);

	mux.vlanRenew();
	await tick(20);
	assert.equal(net.getNetworkState().vlan.state, 'joined');
	assert.equal(relay.joins.length, 2);
});

test('a relay without the vLAN reports the adapter unsupported instead of hanging', async () => {
	const relay = vlanRelay();
	const orig = relay.factory;
	relay.factory = (url, protocols) => orig(url, []);
	let last = null;
	const mux = new WispMux(relay.factory, 'wss://relay.test/', undefined, { onVlanState: (s) => (last = s) });
	mux.vlanEnsure();
	await tick(20);
	assert.equal(last.state, 'unsupported');
	assert.match(last.lastError, /v1/);
});

test('Node net.listen through the Dusk relay: LISTEN after the join, ACCEPT becomes a socket both ways', async () => {
	const relay = vlanRelay();
	const mux = new WispMux(relay.factory, 'wss://relay.test/', undefined, { vlan: { clientKey: new Uint8Array(16) } });
	const dusk = createDuskVlanRelay((proto, port, onAccept) => mux.vlanListen(proto, port, onAccept));
	assert.equal(dusk.authorizeListen({ hostname: '0.0.0.0', port: 3000, pid: 5, tls: false }), true);
	const sockets = [];
	const dispose = dusk.registerListener('0.0.0.0', 3000, (sock) => sockets.push(sock));
	await tick(20);
	assert.deepEqual(relay.listens, [{ proto: 1, port: 3000 }]);
	assert.deepEqual(mux.vlanState().listeners, [{ proto: 'tcp', port: 3000 }]);

	relay.accept(0x8000_0001, 3000, 'GET / HTTP/1.1\r\n\r\n');
	await tick(10);
	assert.equal(sockets.length, 1);
	const got = [];
	let closed = false;
	sockets[0].onData((d) => got.push(new TextDecoder().decode(d)));
	sockets[0].onClose(() => (closed = true));
	await tick(5);
	assert.deepEqual(got, ['GET / HTTP/1.1\r\n\r\n']);
	sockets[0].send(new TextEncoder().encode('HTTP/1.1 200 OK\r\n\r\nhi'));
	await tick(5);
	assert.deepEqual(relay.sentToStream.get(0x8000_0001), ['HTTP/1.1 200 OK\r\n\r\nhi']);
	relay.send(relay.pkt(0x04, 0x8000_0001, new Uint8Array([0x02])));
	await tick(5);
	assert.equal(closed, true);
	assert.ok(mux.vlanState().rxBytes >= 18);

	// a renew re-opens the listener on the new membership
	mux.vlanRenew();
	await tick(20);
	assert.equal(relay.listens.length, 2);
	dispose();
	assert.deepEqual(mux.vlanState().listeners, []);
	// no handler: the accepted stream is closed at once
	relay.accept(0x8000_0002, 3000, 'x');
	await tick(10);
	assert.equal(sockets.length, 1);
});

test('ipconfig shows Ethernet0 and the vLAN adapter, /all adds member, room and id, colour only with vt', async () => {
	net.publishEthState({ ip: '10.0.2.15', mask: '255.255.255.0', gateway: '10.0.2.2', mac: '52:54:00:12:34:56' });
	net.publishVlanState('host', {
		...net.emptyVlanState('host'),
		state: 'joined',
		vip: ((10 << 24) | (66 << 16) | (4 << 8) | 7) >>> 0,
		prefix: ((10 << 24) | (66 << 16)) >>> 0,
		prefixLen: 16,
		memberId: 42,
		ownerMemberId: 42,
		playerId: '0102030405060708',
		membersMax: 64,
		room: 'lan-party',
		name: 'DESKTOP-VIBE',
		relayUrl: 'wss://wisp.baby/',
		members: [{ memberId: 43, vip: ((10 << 24) | (66 << 16) | (9 << 8) | 9) >>> 0, name: 'alice', playerId: '0909090909090909' }],
		listeners: [{ proto: 'tcp', port: 3000 }],
	});
	const cmd = new CmdProcessor();
	const plain = (await cmd.execute('ipconfig')).stdout;
	assert.ok(!plain.includes('\x1b'));
	assert.match(plain, /Ethernet adapter Ethernet0:/);
	assert.match(plain, /Ethernet adapter vLAN:/);
	assert.ok(plain.includes('   IPv4 Address. . . . . . . . . . . : 10.66.4.7'));
	assert.ok(plain.includes('   Subnet Mask . . . . . . . . . . . : 255.255.0.0'));
	assert.ok(plain.includes('   IPv4 Address. . . . . . . . . . . : 10.0.2.15'));
	// every value column starts at 39 like Windows
	for (const line of plain.split('\r\n').filter((l) => l.includes(' : '))) assert.equal(line.indexOf(' : '), 36, line);
	const all = (await cmd.execute('ipconfig /all')).stdout;
	assert.match(all, /Description . . . . . . . . . . . : vibeOS Virtual LAN Adapter/);
	assert.match(all, /Member Name . . . . . . . . . . . : DESKTOP-VIBE/);
	assert.match(all, /Room. . . . . . . . . . . . . . . : lan-party/);
	assert.match(all, /Member ID . . . . . . . . . . . . : 42/);
	assert.match(all, /Room Owner. . . . . . . . . . . . : Yes/);
	assert.match(all, /Peer. . . . . . . . . . . . . . . : 10\.66\.9\.9 alice/);
	assert.match(all, /Listening . . . . . . . . . . . . : TCP 3000/);
	assert.match(all, /Physical Address. . . . . . . . . : 02-76-01-02-03-04/);

	const vt = new CmdProcessor({ vt: true });
	const colored = (await vt.execute('ipconfig')).stdout;
	assert.ok(colored.includes('\x1b[97mEthernet adapter vLAN:\x1b[0m'));
	assert.ok(colored.includes('\x1b[96m10.66.4.7\x1b[0m'));
	const piped = (await vt.execute('ipconfig | findstr IPv4')).stdout;
	assert.ok(!piped.includes('\x1b') && piped.includes('10.66.4.7'));

	const bad = await cmd.execute('ipconfig /bogus');
	assert.equal(bad.exitCode, 1);
	assert.match(bad.stdout, /unrecognized or incomplete command line/);
	assert.match((await cmd.execute('ipconfig /flushdns')).stdout, /Successfully flushed the DNS Resolver Cache/);
});

test('ipconfig /release and /renew drive the vLAN controller; a down vLAN is Media disconnected', async () => {
	const ops = [];
	net.registerVlanController({
		ensure: () => ops.push('ensure'),
		release: () => {
			ops.push('release');
			net.publishVlanState('host', { ...net.getNetworkState().vlan, state: 'released', vip: 0, members: [] });
		},
		renew: () => {
			ops.push('renew');
			net.publishVlanState('host', { ...net.getNetworkState().vlan, state: 'joined', vip: ((10 << 24) | (66 << 16) | (4 << 8) | 8) >>> 0 });
		},
	});
	const cmd = new CmdProcessor();
	const rel = (await cmd.execute('ipconfig /release vLAN')).stdout;
	assert.deepEqual(ops, ['release']);
	assert.match(rel, /Media State . . . . . . . . . . . : Media disconnected/);
	const ren = (await cmd.execute('ipconfig /renew')).stdout;
	assert.deepEqual(ops, ['release', 'renew']);
	assert.ok(ren.includes(': 10.66.4.8'));
	// Ethernet0 only: the vLAN is left alone
	await cmd.execute('ipconfig /renew Ethernet0');
	assert.deepEqual(ops, ['release', 'renew']);
	const no = await cmd.execute('ipconfig /renew Wi-Fi');
	assert.equal(no.exitCode, 1);
});

test('hostname answers the registry computer name and rejects arguments like hostname.exe', async () => {
	const cmd = new CmdProcessor({ host: { computerName: 'LANBOX' } });
	assert.equal((await cmd.execute('hostname')).stdout, 'LANBOX\r\n');
	const r = await cmd.execute('hostname newname');
	assert.equal(r.exitCode, 1);
	assert.match(r.stderr, /sethostname: Use the Network Control Panel Applet/);
	assert.match((await cmd.execute('hostname -s')).stderr, /hostname -s is not supported/);
});
