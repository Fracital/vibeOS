import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
