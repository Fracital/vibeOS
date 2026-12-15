import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import dgram from 'node:dgram';
import { unlinkSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HolyWispTransport, WispClient } from '../scripts/stomp/transport.mjs';
import { parseVirtualMapping, startHolyWispBridge } from './dev-holywisp-bridge.mjs';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function startMockUpstreamWisp() {
	return new Promise((resolve) => {
		const seenConnects = [];
		const sockets = new Set();
		const server = http.createServer();
		server.on('upgrade', (req, socket) => {
			sockets.add(socket);
			socket.once('close', () => sockets.delete(socket));
			const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + WS_GUID).digest('base64');
			const proto = req.headers['sec-websocket-protocol']?.split(',')[0]?.trim();
			const hdrs = [
				'HTTP/1.1 101 Switching Protocols',
				'Upgrade: websocket',
				'Connection: Upgrade',
				`Sec-WebSocket-Accept: ${accept}`,
			];
			if (proto) hdrs.push(`Sec-WebSocket-Protocol: ${proto}`);
			socket.write(`${hdrs.join('\r\n')}\r\n\r\n`);

			const sendBin = (buf) => {
				const hdr = Buffer.allocUnsafe(2);
				hdr[0] = 0x82;
				hdr[1] = buf.length;
				socket.write(Buffer.concat([hdr, buf]));
			};

			// Wisp v1 initial CONTINUE(stream 0, 128)
			const initCont = Buffer.allocUnsafe(9);
			initCont[0] = 3;
			initCont.writeUInt32LE(0, 1);
			initCont.writeUInt32LE(128, 5);
			sendBin(initCont);

			let rx = Buffer.alloc(0);
			socket.on('data', (chunk) => {
				rx = Buffer.concat([rx, chunk]);
				while (rx.length >= 2) {
					const masked = (rx[1] & 0x80) !== 0;
					let len = rx[1] & 0x7f;
					let off = 2;
					if (len === 126) {
						if (rx.length < 4) return;
						len = rx.readUInt16BE(2);
						off = 4;
					}
					const maskLen = masked ? 4 : 0;
					if (rx.length < off + maskLen + len) return;
					const payload = Buffer.allocUnsafe(len);
					if (masked) {
						const mask = rx.subarray(off, off + 4);
						const src = rx.subarray(off + 4, off + 4 + len);
						for (let i = 0; i < len; i++) payload[i] = src[i] ^ mask[i & 3];
					} else {
						rx.copy(payload, 0, off, off + len);
					}
					rx = rx.subarray(off + maskLen + len);
					if (payload.length < 5) continue;
					const type = payload[0];
					const sid = payload.readUInt32LE(1);
					if (type === 1 && payload.length >= 8) {
						const port = payload.readUInt16LE(6);
						const host = payload.subarray(8).toString('utf8');
						seenConnects.push({ sid, host, port });
						const cont = Buffer.allocUnsafe(9);
						cont[0] = 3;
						cont.writeUInt32LE(sid, 1);
						cont.writeUInt32LE(128, 5);
						sendBin(cont);
					} else if (type === 2) {
						const reply = Buffer.from(`UPSTREAM:${payload.subarray(5).toString('utf8')}`);
						const pkt = Buffer.allocUnsafe(5 + reply.length);
						pkt[0] = 2;
						pkt.writeUInt32LE(sid, 1);
						reply.copy(pkt, 5);
						sendBin(pkt);
					}
				}
			});
		});
		server.listen(0, '127.0.0.1', () => {
			const addr = server.address();
			resolve({
				url: `ws://127.0.0.1:${addr.port}/`,
				seenConnects,
				close: () =>
					new Promise((done) => {
						for (const s of sockets) s.destroy();
						sockets.clear();
						server.closeAllConnections?.();
						server.close(() => done());
					}),
			});
		});
	});
}

test('single vendored transport.mjs (WispClient + HolyWispTransport) routes local TCP/Unix sockets as virtual IPs and transparently forwards external traffic upstream', async () => {
	// 1. Local TCP echo server
	const tcpSockets = new Set();
	const tcpServer = net.createServer((sock) => {
		tcpSockets.add(sock);
		sock.once('close', () => tcpSockets.delete(sock));
		sock.on('data', (chunk) => {
			sock.write(Buffer.from(`LOCAL-TCP:${chunk.toString('utf8')}`));
		});
	});
	await new Promise((r) => tcpServer.listen(0, '127.0.0.1', r));
	const tcpPort = tcpServer.address().port;

	// 2. Local Unix domain socket server
	const sockPath = join(tmpdir(), `vibeos-wisp-test-${process.pid}-${Date.now()}.sock`);
	const unixSockets = new Set();
	const unixServer = net.createServer((sock) => {
		unixSockets.add(sock);
		sock.once('close', () => unixSockets.delete(sock));
		sock.on('data', (chunk) => {
			sock.write(Buffer.from(`LOCAL-UNIX:${chunk.toString('utf8')}`));
		});
	});
	await new Promise((r) => unixServer.listen(sockPath, r));

	// 3. Mock upstream Wisp server
	const upstream = await startMockUpstreamWisp();

	// 4. Transparent holyWisp bridge with virtual IP mappings
	const bridge = await startHolyWispBridge({
		host: '127.0.0.1',
		port: 0,
		quiet: true,
		upstreams: [upstream.url],
		mappings: [
			parseVirtualMapping(`198.18.0.10:8080=127.0.0.1:${tcpPort}`),
			parseVirtualMapping(`198.18.0.20:80=unix:${sockPath}`),
		],
	});

	const transport = new HolyWispTransport({ wisp: bridge.url, webTransport: false });
	try {
		await transport.init();
		const client = transport.getClient();
		assert.ok(client instanceof WispClient, 'HolyWispTransport.getClient() must return shared WispClient');

		const roundTrip = (host, port, msg) =>
			new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error(`Timeout talking to ${host}:${port}`)), 3000);
				let sid = 0;
				sid = transport.openTcpStream(host, port, {
					onData: (data) => {
						clearTimeout(timer);
						transport.closeStream(sid);
						resolve(new TextDecoder().decode(data));
					},
					onClose: (reason) => {
						clearTimeout(timer);
						reject(new Error(`Stream closed early (0x${reason.toString(16)})`));
					},
				});
				transport.sendStreamData(sid, new TextEncoder().encode(msg)).catch(reject);
			});

		// A. Mapped virtual IP -> local TCP socket
		assert.equal(await roundTrip('198.18.0.10', 8080, 'hello-tcp'), 'LOCAL-TCP:hello-tcp');

		// B. Mapped virtual IP -> local Unix socket
		assert.equal(await roundTrip('198.18.0.20', 80, 'hello-unix'), 'LOCAL-UNIX:hello-unix');

		// C. Default virtual loopback IP (10.88.0.1:<port>) -> local 127.0.0.1:<port>
		assert.equal(await roundTrip('10.88.0.1', tcpPort, 'hello-default-vip'), 'LOCAL-TCP:hello-default-vip');

		// D. External host -> transparently forwarded to upstream Wisp server
		assert.equal(await roundTrip('example.com', 80, 'hello-net'), 'UPSTREAM:hello-net');
		assert.equal(upstream.seenConnects.length, 1);
		assert.equal(upstream.seenConnects[0].host, 'example.com');
		assert.equal(upstream.seenConnects[0].port, 80);
	} finally {
		transport.close();
		await bridge.close();
		await upstream.close();
		await new Promise((r) => {
			for (const s of tcpSockets) s.destroy();
			tcpServer.close(() => r());
		});
		await new Promise((r) => {
			for (const s of unixSockets) s.destroy();
			unixServer.close(() => r());
		});
		try {
			unlinkSync(sockPath);
		} catch {
			// ignore
		}
	}
});

test('bridge routes local UDP virtual-IP sockets and propagates unreachable errors for closed TCP/Unix/UDP targets', async () => {
	// 1. Local UDP echo server
	const udpServer = dgram.createSocket('udp4');
	udpServer.on('message', (msg, rinfo) => {
		udpServer.send(Buffer.from(`LOCAL-UDP:${msg.toString('utf8')}`), rinfo.port, rinfo.address);
	});
	await new Promise((r) => udpServer.bind(0, '127.0.0.1', r));
	const udpPort = udpServer.address().port;

	// 2. Allocate an unused local TCP port (bind then close)
	const probeServer = net.createServer();
	await new Promise((r) => probeServer.listen(0, '127.0.0.1', r));
	const closedTcpPort = probeServer.address().port;
	await new Promise((r) => probeServer.close(r));

	const missingUnixPath = join(tmpdir(), `vibeos-wisp-missing-${process.pid}-${Date.now()}.sock`);
	const upstream = await startMockUpstreamWisp();
	const bridge = await startHolyWispBridge({
		host: '127.0.0.1',
		port: 0,
		quiet: true,
		upstreams: [upstream.url],
		mappings: [
			parseVirtualMapping(`198.18.0.30:9000=127.0.0.1:${udpPort}`),
			parseVirtualMapping(`198.18.0.31:9001=127.0.0.1:${closedTcpPort}`),
			parseVirtualMapping(`198.18.0.32:80=unix:${missingUnixPath}`),
		],
	});

	const transport = new HolyWispTransport({ wisp: bridge.url, webTransport: false });
	try {
		await transport.init();

		// A. UDP round trip over mapped virtual IP
		const udpReply = await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('UDP timeout')), 3000);
			let sid = 0;
			sid = transport.openUdpStream('198.18.0.30', 9000, {
				onData: (data) => {
					clearTimeout(timer);
					transport.closeStream(sid);
					resolve(new TextDecoder().decode(data));
				},
				onClose: (reason) => {
					clearTimeout(timer);
					reject(new Error(`UDP stream closed early (0x${reason.toString(16)})`));
				},
			});
			transport.sendStreamData(sid, new TextEncoder().encode('ping-udp')).catch(reject);
		});
		assert.equal(udpReply, 'LOCAL-UDP:ping-udp');

		// B. UDP to Unix mapping must cleanly close with CLOSE_UNREACHABLE (0x43)
		const udpUnixCloseReason = await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('UDP-to-unix close timeout')), 3000);
			transport.openUdpStream('198.18.0.32', 80, {
				onData: () => {},
				onClose: (reason) => {
					clearTimeout(timer);
					resolve(reason);
				},
			});
		});
		assert.equal(udpUnixCloseReason, 0x43);

		// C. TCP to closed local port must cleanly close with CLOSE_UNREACHABLE (0x43)
		const tcpErrReason = await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('TCP error close timeout')), 3000);
			transport.openTcpStream('198.18.0.31', 9001, {
				onData: () => {},
				onClose: (reason) => {
					clearTimeout(timer);
					resolve(reason);
				},
			});
		});
		assert.equal(tcpErrReason, 0x43);

		// D. TCP to missing Unix socket must cleanly close with CLOSE_UNREACHABLE (0x43)
		const unixErrReason = await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('Unix error close timeout')), 3000);
			transport.openTcpStream('198.18.0.32', 80, {
				onData: () => {},
				onClose: (reason) => {
					clearTimeout(timer);
					resolve(reason);
				},
			});
		});
		assert.equal(unixErrReason, 0x43);
	} finally {
		transport.close();
		await bridge.close();
		await upstream.close();
		await new Promise((r) => udpServer.close(() => r()));
	}
});

test('bridge offline mode keeps virtual-IP TCP working, rejects external streams with 0x43, and reports activeClients status', async () => {
	const tcpSockets = new Set();
	const tcpServer = net.createServer((sock) => {
		tcpSockets.add(sock);
		sock.once('close', () => tcpSockets.delete(sock));
		sock.on('data', (chunk) => {
			sock.write(Buffer.from(`OFFLINE-TCP:${chunk.toString('utf8')}`));
		});
	});
	await new Promise((r) => tcpServer.listen(0, '127.0.0.1', r));
	const tcpPort = tcpServer.address().port;

	// Unused port so upstream WebSocket connection fails immediately
	const deadUpstream = net.createServer();
	await new Promise((r) => deadUpstream.listen(0, '127.0.0.1', r));
	const deadPort = deadUpstream.address().port;
	await new Promise((r) => deadUpstream.close(r));

	const bridge = await startHolyWispBridge({
		host: '127.0.0.1',
		port: 0,
		quiet: true,
		upstreamTimeoutMs: 500,
		upstreams: [`ws://127.0.0.1:${deadPort}/`],
		mappings: [parseVirtualMapping(`198.18.0.40:8080=127.0.0.1:${tcpPort}`)],
	});

	const fetchStatus = async () => {
		const res = await fetch(`http://127.0.0.1:${bridge.port}/`);
		assert.equal(res.status, 200);
		return res.json();
	};

	const transport = new HolyWispTransport({ wisp: bridge.url, webTransport: false });
	try {
		const before = await fetchStatus();
		assert.equal(before.ok, true);
		assert.equal(before.activeClients, 0);

		await transport.init();
		const during = await fetchStatus();
		assert.equal(during.activeClients, 1);

		// Local virtual-IP TCP still works offline
		const reply = await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('Offline local TCP timeout')), 3000);
			let sid = 0;
			sid = transport.openTcpStream('198.18.0.40', 8080, {
				onData: (data) => {
					clearTimeout(timer);
					transport.closeStream(sid);
					resolve(new TextDecoder().decode(data));
				},
				onClose: (reason) => {
					clearTimeout(timer);
					reject(new Error(`Offline local TCP closed early (0x${reason.toString(16)})`));
				},
			});
			transport.sendStreamData(sid, new TextEncoder().encode('still-alive')).catch(reject);
		});
		assert.equal(reply, 'OFFLINE-TCP:still-alive');

		// External host must immediately fail with CLOSE_UNREACHABLE (0x43), never hang
		const extCloseReason = await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('External stream hung in offline mode')), 3000);
			transport.openTcpStream('example.com', 80, {
				onData: () => {},
				onClose: (reason) => {
					clearTimeout(timer);
					resolve(reason);
				},
			});
		});
		assert.equal(extCloseReason, 0x43);

		transport.close();
		await new Promise((r) => setTimeout(r, 30));
		const after = await fetchStatus();
		assert.equal(after.activeClients, 0);
	} finally {
		transport.close();
		await bridge.close();
		await new Promise((r) => {
			for (const s of tcpSockets) s.destroy();
			tcpServer.close(() => r());
		});
	}
});
