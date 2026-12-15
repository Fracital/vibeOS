#!/usr/bin/env node
// Transparent Wisp v1/v2 forwarding + virtual-IP local-socket bridge for vibeOS dev.
//
// - Listens locally as a Wisp v1/v2 WebSocket server (default ws://127.0.0.1:6001/).
// - Maps virtual networked IPs (default 10.88.0.1 and 198.18.0.1 -> 127.0.0.1, plus
//   any --map <ip[:port]>=<host:port|unix:/path>) directly to local TCP, UDP, or
//   Unix domain sockets so vibeOS browser, vibeDOS guests, and Electron apps see
//   local services as real routed networked IPs.
// - Transparently forwards every other Wisp stream (internet hosts, public IPs,
//   transparent HTTP 0xE5, etc.) to the real upstream holyWisp server
//   (default wss://wisp.baby/, fallback wss://holywisp.fracit.al/).

import { createHash } from 'node:crypto';
import dgram from 'node:dgram';
import http from 'node:http';
import net from 'node:net';
import { pathToFileURL } from 'node:url';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const PKT_CONNECT = 0x01;
const PKT_DATA = 0x02;
const PKT_CONTINUE = 0x03;
const PKT_CLOSE = 0x04;
const PKT_INFO = 0x05;
const STREAM_TCP = 0x01;
const STREAM_UDP = 0x02;
const CLOSE_NORMAL = 0x02;
const CLOSE_NETWORK_ERR = 0x03;
const CLOSE_UNREACHABLE = 0x43;
const MAX_WS_FRAME_BYTES = 16 * 1024 * 1024;

export const DEFAULT_UPSTREAMS = ['wss://wisp.baby/', 'wss://holywisp.fracit.al/'];
export const DEFAULT_VIRTUAL_LOOPBACK_IPS = ['10.88.0.1', '198.18.0.1'];

function u32le(buf, offset) {
	return (
		(buf[offset] |
			(buf[offset + 1] << 8) |
			(buf[offset + 2] << 16) |
			(buf[offset + 3] << 24)) >>>
		0
	);
}

function writeU32le(buf, offset, value) {
	buf[offset] = value & 0xff;
	buf[offset + 1] = (value >>> 8) & 0xff;
	buf[offset + 2] = (value >>> 16) & 0xff;
	buf[offset + 3] = (value >>> 24) & 0xff;
}

function makeWispContinue(streamId, bufferRemaining = 128) {
	const out = Buffer.allocUnsafe(9);
	out[0] = PKT_CONTINUE;
	writeU32le(out, 1, streamId);
	writeU32le(out, 5, bufferRemaining);
	return out;
}

function makeWispData(streamId, payload) {
	const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
	const out = Buffer.allocUnsafe(5 + data.length);
	out[0] = PKT_DATA;
	writeU32le(out, 1, streamId);
	data.copy(out, 5);
	return out;
}

function makeWispClose(streamId, reason = CLOSE_NORMAL) {
	const out = Buffer.allocUnsafe(6);
	out[0] = PKT_CLOSE;
	writeU32le(out, 1, streamId);
	out[5] = reason & 0xff;
	return out;
}

// Parse `--map <virtualIp[:virtualPort]>=<host:port|host|unix:/path>`
export function parseVirtualMapping(spec) {
	const eq = spec.indexOf('=');
	if (eq <= 0) throw new Error(`Invalid --map spec "${spec}" (expected virtualIp[:port]=target)`);
	const left = spec.slice(0, eq).trim();
	const right = spec.slice(eq + 1).trim();
	if (!left || !right) throw new Error(`Invalid --map spec "${spec}"`);

	let virtualIp = left;
	let virtualPort = null;
	const colonLeft = left.lastIndexOf(':');
	if (colonLeft > 0 && !left.endsWith(']')) {
		virtualIp = left.slice(0, colonLeft);
		virtualPort = Number(left.slice(colonLeft + 1));
		if (!Number.isInteger(virtualPort) || virtualPort < 1 || virtualPort > 65535) {
			throw new Error(`Invalid virtual port in --map "${spec}"`);
		}
	}

	if (right.startsWith('unix:')) {
		const socketPath = right.slice(5);
		if (!socketPath) throw new Error(`Missing unix socket path in --map "${spec}"`);
		return { virtualIp: virtualIp.toLowerCase(), virtualPort, kind: 'unix', path: socketPath };
	}

	const colonRight = right.lastIndexOf(':');
	if (colonRight > 0 && !right.endsWith(']')) {
		const targetHost = right.slice(0, colonRight);
		const targetPort = Number(right.slice(colonRight + 1));
		if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
			throw new Error(`Invalid target port in --map "${spec}"`);
		}
		return { virtualIp: virtualIp.toLowerCase(), virtualPort, kind: 'inet', host: targetHost, port: targetPort };
	}

	return { virtualIp: virtualIp.toLowerCase(), virtualPort, kind: 'inet', host: right, port: null };
}

export function resolveLocalTarget(host, port, mappings) {
	const normalized = host.trim().toLowerCase();
	// Exact ip:port match first
	for (const m of mappings) {
		if (m.virtualIp === normalized && m.virtualPort === port) {
			return m.kind === 'unix'
				? { kind: 'unix', path: m.path }
				: { kind: 'inet', host: m.host, port: m.port ?? port };
		}
	}
	// Wildcard port match on virtual IP
	for (const m of mappings) {
		if (m.virtualIp === normalized && m.virtualPort === null) {
			return m.kind === 'unix'
				? { kind: 'unix', path: m.path }
				: { kind: 'inet', host: m.host, port: m.port ?? port };
		}
	}
	return null;
}

// Minimal RFC 6455 WebSocket frame codec over a raw net.Socket
function createWsPeer(socket) {
	let rx = Buffer.alloc(0);
	let closed = false;
	let onBinary = null;
	let onClose = null;

	function sendFrame(opcode, payload = Buffer.alloc(0)) {
		if (closed || socket.destroyed || socket.writableEnded) return;
		const len = payload.length;
		let header;
		if (len < 126) {
			header = Buffer.allocUnsafe(2);
			header[0] = 0x80 | (opcode & 0x0f);
			header[1] = len;
		} else if (len <= 0xffff) {
			header = Buffer.allocUnsafe(4);
			header[0] = 0x80 | (opcode & 0x0f);
			header[1] = 126;
			header.writeUInt16BE(len, 2);
		} else {
			header = Buffer.allocUnsafe(10);
			header[0] = 0x80 | (opcode & 0x0f);
			header[1] = 127;
			header.writeBigUInt64BE(BigInt(len), 2);
		}
		try {
			socket.write(Buffer.concat([header, payload]));
		} catch {
			finish();
		}
	}

	function finish() {
		if (closed) return;
		closed = true;
		rx = Buffer.alloc(0);
		fragChunks = [];
		fragOpcode = 0;
		onClose?.();
	}

	let fragOpcode = 0;
	let fragChunks = [];

	socket.on('data', (chunk) => {
		if (closed) return;
		rx = rx.length ? Buffer.concat([rx, chunk]) : chunk;
		while (!closed && rx.length >= 2) {
			const b0 = rx[0];
			const b1 = rx[1];
			const fin = (b0 & 0x80) !== 0;
			const opcode = b0 & 0x0f;
			const masked = (b1 & 0x80) !== 0;
			let payloadLen = b1 & 0x7f;
			let offset = 2;
			if (payloadLen === 126) {
				if (rx.length < 4) return;
				payloadLen = rx.readUInt16BE(2);
				offset = 4;
			} else if (payloadLen === 127) {
				if (rx.length < 10) return;
				const bigLen = rx.readBigUInt64BE(2);
				if (bigLen > BigInt(MAX_WS_FRAME_BYTES)) {
					sendFrame(0x08, Buffer.alloc(0));
					socket.destroy();
					finish();
					return;
				}
				payloadLen = Number(bigLen);
				offset = 10;
			}
			if (payloadLen > MAX_WS_FRAME_BYTES) {
				sendFrame(0x08, Buffer.alloc(0));
				socket.destroy();
				finish();
				return;
			}
			const maskLen = masked ? 4 : 0;
			if (rx.length < offset + maskLen + payloadLen) return;
			const payload = Buffer.allocUnsafe(payloadLen);
			if (masked) {
				const mask = rx.subarray(offset, offset + 4);
				const src = rx.subarray(offset + 4, offset + 4 + payloadLen);
				for (let i = 0; i < payloadLen; i++) {
					payload[i] = src[i] ^ mask[i & 3];
				}
			} else {
				rx.copy(payload, 0, offset, offset + payloadLen);
			}
			rx = rx.subarray(offset + maskLen + payloadLen);

			if (opcode === 0x08) {
				sendFrame(0x08, Buffer.alloc(0));
				socket.end();
				finish();
				return;
			}
			if (opcode === 0x09) {
				sendFrame(0x0a, payload);
				continue;
			}
			if (opcode === 0x0a) continue;

			if (opcode === 0x00) {
				fragChunks.push(payload);
				if (fin) {
					const full = Buffer.concat(fragChunks);
					fragChunks = [];
					const op = fragOpcode;
					fragOpcode = 0;
					if (op === 0x02) onBinary?.(full);
				}
			} else if (!fin) {
				fragOpcode = opcode;
				fragChunks = [payload];
			} else if (opcode === 0x02) {
				onBinary?.(payload);
			}
		}
	});

	socket.on('close', finish);
	socket.on('error', finish);

	return {
		sendBinary(buf) {
			sendFrame(0x02, Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
		},
		close() {
			if (!closed) {
				sendFrame(0x08, Buffer.alloc(0));
				socket.end();
				finish();
			}
		},
		onBinary(fn) {
			onBinary = fn;
		},
		onClose(fn) {
			onClose = fn;
		},
	};
}

function openUpstreamSocket(upstreams, protocols, timeoutMs = 4000, signal = null) {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error('Upstream connection aborted'));
			return;
		}
		let idx = 0;
		let activeWs = null;
		let activeTimer = null;
		let finished = false;

		const detachWs = (ws) => {
			if (!ws) return;
			ws.onopen = null;
			ws.onerror = null;
			ws.onclose = null;
			ws.onmessage = null;
		};

		const closeWsSafe = (ws) => {
			if (!ws) return;
			detachWs(ws);
			try {
				ws.close();
			} catch {
				// ignore
			}
		};

		const onAbort = () => {
			if (finished) return;
			finished = true;
			if (activeTimer) {
				clearTimeout(activeTimer);
				activeTimer = null;
			}
			closeWsSafe(activeWs);
			activeWs = null;
			reject(new Error('Upstream connection aborted'));
		};
		signal?.addEventListener('abort', onAbort, { once: true });

		const tryNext = () => {
			if (finished) return;
			if (signal?.aborted) {
				onAbort();
				return;
			}
			if (idx >= upstreams.length) {
				finished = true;
				signal?.removeEventListener('abort', onAbort);
				reject(new Error(`All upstream Wisp relays failed (${upstreams.join(', ')})`));
				return;
			}
			const url = upstreams[idx++];
			let ws;
			try {
				ws = protocols && protocols.length > 0 ? new WebSocket(url, protocols) : new WebSocket(url);
			} catch {
				tryNext();
				return;
			}
			activeWs = ws;
			ws.binaryType = 'arraybuffer';
			let settled = false;
			const earlyPackets = [];
			let messageHandler = null;
			ws.onmessage = (ev) => {
				const data = ev.data instanceof ArrayBuffer
					? Buffer.from(ev.data)
					: ArrayBuffer.isView(ev.data)
						? Buffer.from(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength)
						: null;
				if (!data) return;
				if (messageHandler) messageHandler(data);
				else earlyPackets.push(data);
			};
			const timer = setTimeout(() => {
				if (settled || finished) return;
				settled = true;
				activeTimer = null;
				if (activeWs === ws) activeWs = null;
				closeWsSafe(ws);
				tryNext();
			}, timeoutMs);
			activeTimer = timer;

			ws.onopen = () => {
				if (settled || finished) return;
				settled = true;
				finished = true;
				clearTimeout(timer);
				activeTimer = null;
				activeWs = null;
				signal?.removeEventListener('abort', onAbort);
				resolve({
					ws,
					url,
					setMessageHandler(fn) {
						messageHandler = fn;
						while (earlyPackets.length > 0) {
							fn(earlyPackets.shift());
						}
					},
				});
			};
			ws.onerror = () => {
				if (settled || finished) return;
				settled = true;
				clearTimeout(timer);
				activeTimer = null;
				if (activeWs === ws) activeWs = null;
				closeWsSafe(ws);
				tryNext();
			};
			ws.onclose = () => {
				if (settled || finished) return;
				settled = true;
				clearTimeout(timer);
				activeTimer = null;
				if (activeWs === ws) activeWs = null;
				detachWs(ws);
				tryNext();
			};
		};
		tryNext();
	});
}

export async function startHolyWispBridge(options = {}) {
	const host = options.host ?? '127.0.0.1';
	const port = options.port ?? 6001;
	const upstreams = options.upstreams && options.upstreams.length > 0 ? options.upstreams : DEFAULT_UPSTREAMS;
	const mappings = [
		...DEFAULT_VIRTUAL_LOOPBACK_IPS.map((ip) => ({
			virtualIp: ip,
			virtualPort: null,
			kind: 'inet',
			host: '127.0.0.1',
			port: null,
		})),
		...(options.mappings ?? []),
	];
	const log = options.quiet ? () => {} : (...args) => console.log('[holywisp-bridge]', ...args);

	const server = http.createServer((req, res) => {
		res.writeHead(200, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify({
			ok: true,
			role: 'vibeos-holywisp-bridge',
			upstreams,
			virtualMappings: mappings,
			activeClients: activeCleanups.size,
		}));
	});

	const upstreamTimeoutMs = options.upstreamTimeoutMs ?? 4000;
	const activeSockets = new Set();
	const activeCleanups = new Set();
	server.on('upgrade', (req, socket) => {
		activeSockets.add(socket);
		socket.once('close', () => activeSockets.delete(socket));
		const key = req.headers['sec-websocket-key'];
		if (!key) {
			socket.destroy();
			return;
		}
		const rawProto = req.headers['sec-websocket-protocol'];
		const requestedProtocols = typeof rawProto === 'string'
			? rawProto.split(',').map((s) => s.trim()).filter(Boolean)
			: [];
		const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
		const headers = [
			'HTTP/1.1 101 Switching Protocols',
			'Upgrade: websocket',
			'Connection: Upgrade',
			`Sec-WebSocket-Accept: ${accept}`,
		];
		if (requestedProtocols.length > 0) {
			headers.push(`Sec-WebSocket-Protocol: ${requestedProtocols[0]}`);
		}
		try {
			socket.write(`${headers.join('\r\n')}\r\n\r\n`);
			socket.setNoDelay(true);
		} catch {
			socket.destroy();
			return;
		}

		const client = createWsPeer(socket);
		const localStreams = new Map();
		const upstreamAbort = new AbortController();
		let upstreamWs = null;
		let upstreamReady = false;
		let upstreamFailed = false;
		const upstreamQueue = [];
		let clientClosed = false;

		const cleanup = () => {
			if (clientClosed) return;
			clientClosed = true;
			activeCleanups.delete(cleanup);
			upstreamAbort.abort();
			upstreamReady = false;
			upstreamQueue.length = 0;
			for (const [, entry] of localStreams) {
				try {
					entry.close();
				} catch {
					// ignore
				}
			}
			localStreams.clear();
			if (upstreamWs) {
				const ws = upstreamWs;
				upstreamWs = null;
				ws.onclose = null;
				ws.onerror = null;
				ws.onmessage = null;
				try {
					ws.close();
				} catch {
					// ignore
				}
			}
		};
		activeCleanups.add(cleanup);

		const openLocalStream = (streamId, streamType, target) => {
			if (clientClosed) return;
			const existing = localStreams.get(streamId);
			if (existing) {
				localStreams.delete(streamId);
				try {
					existing.close();
				} catch {
					// ignore
				}
			}

			if (streamType === STREAM_UDP) {
				if (target.kind !== 'inet') {
					client.sendBinary(makeWispClose(streamId, CLOSE_UNREACHABLE));
					return;
				}
				let udp;
				try {
					udp = dgram.createSocket(net.isIPv6(target.host) ? 'udp6' : 'udp4');
				} catch {
					client.sendBinary(makeWispClose(streamId, CLOSE_UNREACHABLE));
					return;
				}
				let closed = false;
				let bound = false;
				const pending = [];
				const sendDatagram = (data) => {
					if (closed) return;
					try {
						udp.send(data, target.port, target.host, (err) => {
							if (err) failStream(CLOSE_NETWORK_ERR);
						});
					} catch {
						failStream(CLOSE_NETWORK_ERR);
					}
				};
				const failStream = (reason) => {
					if (closed) return;
					if (localStreams.delete(streamId)) {
						client.sendBinary(makeWispClose(streamId, reason));
					}
					entry.close();
				};
				const entry = {
					write(data) {
						if (closed) return;
						if (bound) sendDatagram(data);
						else pending.push(Buffer.from(data));
					},
					close() {
						if (closed) return;
						closed = true;
						pending.length = 0;
						try {
							udp.close();
						} catch {
							// ignore
						}
					},
				};
				localStreams.set(streamId, entry);
				udp.on('message', (msg) => {
					if (!closed && !clientClosed) {
						client.sendBinary(makeWispData(streamId, msg));
					}
				});
				udp.on('error', () => {
					failStream(bound ? CLOSE_NETWORK_ERR : CLOSE_UNREACHABLE);
				});
				udp.bind(0, () => {
					if (closed || clientClosed || localStreams.get(streamId) !== entry) return;
					bound = true;
					client.sendBinary(makeWispContinue(streamId, 128));
					while (pending.length > 0 && !closed) {
						sendDatagram(pending.shift());
					}
				});
				return;
			}

			if (streamType !== STREAM_TCP) {
				client.sendBinary(makeWispClose(streamId, CLOSE_UNREACHABLE));
				return;
			}

			let sock;
			try {
				sock = target.kind === 'unix'
					? net.createConnection({ path: target.path })
					: net.createConnection({ host: target.host, port: target.port });
			} catch {
				client.sendBinary(makeWispClose(streamId, CLOSE_UNREACHABLE));
				return;
			}
			let connected = false;
			let closed = false;
			const pending = [];
			const entry = {
				write(data) {
					if (closed || sock.destroyed || sock.writableEnded) return;
					if (connected) sock.write(data);
					else pending.push(Buffer.from(data));
				},
				close() {
					if (closed) return;
					closed = true;
					pending.length = 0;
					sock.destroy();
				},
			};
			localStreams.set(streamId, entry);

			sock.on('connect', () => {
				if (closed || clientClosed || localStreams.get(streamId) !== entry) {
					entry.close();
					return;
				}
				connected = true;
				if (target.kind === 'inet') sock.setNoDelay(true);
				client.sendBinary(makeWispContinue(streamId, 128));
				for (const buf of pending) {
					if (closed || sock.destroyed || sock.writableEnded) break;
					sock.write(buf);
				}
				pending.length = 0;
			});
			sock.on('data', (chunk) => {
				if (!closed && !clientClosed) {
					client.sendBinary(makeWispData(streamId, chunk));
				}
			});
			sock.on('end', () => {
				if (localStreams.delete(streamId)) {
					client.sendBinary(makeWispClose(streamId, CLOSE_NORMAL));
				}
				closed = true;
			});
			sock.on('error', () => {
				if (localStreams.delete(streamId)) {
					client.sendBinary(makeWispClose(streamId, connected ? CLOSE_NETWORK_ERR : CLOSE_UNREACHABLE));
				}
				closed = true;
				pending.length = 0;
				sock.destroy();
			});
			sock.on('close', () => {
				if (localStreams.delete(streamId)) {
					client.sendBinary(makeWispClose(streamId, CLOSE_NORMAL));
				}
				closed = true;
				pending.length = 0;
			});
		};

		const failQueuedConnects = () => {
			while (upstreamQueue.length > 0) {
				const queued = upstreamQueue.shift();
				if (queued && queued.length >= 5 && queued[0] === PKT_CONNECT) {
					client.sendBinary(makeWispClose(u32le(queued, 1), CLOSE_UNREACHABLE));
				}
			}
		};

		const forwardToUpstream = (pkt) => {
			if (clientClosed) return;
			if (upstreamReady && upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
				try {
					upstreamWs.send(pkt);
				} catch {
					upstreamReady = false;
					if (!clientClosed) client.close();
				}
				return;
			}
			if (upstreamFailed) {
				if (pkt.length >= 5 && pkt[0] === PKT_CONNECT) {
					client.sendBinary(makeWispClose(u32le(pkt, 1), CLOSE_UNREACHABLE));
				}
				return;
			}
			upstreamQueue.push(pkt);
		};

		// Connect transparently to upstream holyWisp; if upstream is unavailable,
		// still complete a local Wisp v1 handshake so virtual local-IP sockets work offline.
		openUpstreamSocket(upstreams, requestedProtocols, upstreamTimeoutMs, upstreamAbort.signal)
			.then(({ ws, url, setMessageHandler }) => {
				if (clientClosed) {
					ws.onclose = null;
					ws.onerror = null;
					ws.onmessage = null;
					try {
						ws.close();
					} catch {
						// ignore
					}
					return;
				}
				upstreamWs = ws;
				upstreamReady = true;
				log(`upstream linked -> ${url}`);
				while (upstreamQueue.length > 0 && !clientClosed) {
					try {
						ws.send(upstreamQueue.shift());
					} catch {
						upstreamReady = false;
						client.close();
						return;
					}
				}
				setMessageHandler((data) => {
					if (!clientClosed) client.sendBinary(data);
				});
				ws.onclose = () => {
					upstreamWs = null;
					upstreamReady = false;
					if (!clientClosed) client.close();
				};
				ws.onerror = () => {
					upstreamWs = null;
					upstreamReady = false;
					if (!clientClosed) client.close();
				};
			})
			.catch((err) => {
				if (clientClosed) return;
				upstreamFailed = true;
				log(`upstream unavailable (${err.message}); local virtual-IP sockets remain active`);
				client.sendBinary(makeWispContinue(0, 128));
				failQueuedConnects();
			});

		client.onBinary((pkt) => {
			if (pkt.length < 5) return;
			const type = pkt[0];
			const streamId = u32le(pkt, 1);

			if (type === PKT_CONNECT && pkt.length >= 8) {
				const streamType = pkt[5];
				const destPort = pkt[6] | (pkt[7] << 8);
				const destHost = pkt.subarray(8).toString('utf8');
				const target = resolveLocalTarget(destHost, destPort, mappings);
				if (target) {
					log(`local route stream=${streamId} ${destHost}:${destPort} -> ${target.kind === 'unix' ? `unix:${target.path}` : `${target.host}:${target.port}`}`);
					openLocalStream(streamId, streamType, target);
					return;
				}
				forwardToUpstream(pkt);
				return;
			}

			if (type === PKT_DATA) {
				const local = localStreams.get(streamId);
				if (local) {
					local.write(pkt.subarray(5));
					return;
				}
				forwardToUpstream(pkt);
				return;
			}

			if (type === PKT_CLOSE) {
				const local = localStreams.get(streamId);
				if (local) {
					localStreams.delete(streamId);
					local.close();
					return;
				}
				forwardToUpstream(pkt);
				return;
			}

			if (type === PKT_INFO || type === PKT_CONTINUE || !localStreams.has(streamId)) {
				forwardToUpstream(pkt);
			}
		});

		client.onClose(cleanup);
	});

	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(port, host, () => {
			server.removeListener('error', reject);
			resolve();
		});
	});

	const addr = server.address();
	const actualPort = typeof addr === 'object' && addr ? addr.port : port;
	const url = `ws://${host}:${actualPort}/`;
	log(`listening on ${url} (upstreams: ${upstreams.join(', ')})`);

	return {
		server,
		url,
		port: actualPort,
		close: () =>
			new Promise((resolve) => {
				for (const fn of [...activeCleanups]) {
					try {
						fn();
					} catch {
						// ignore
					}
				}
				activeCleanups.clear();
				for (const s of activeSockets) s.destroy();
				activeSockets.clear();
				server.closeAllConnections?.();
				server.close(() => resolve());
			}),
	};
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
	const argv = process.argv.slice(2);
	const option = (name, fallback) => {
		const idx = argv.indexOf(name);
		return idx !== -1 && argv[idx + 1] != null ? argv[idx + 1] : fallback;
	};
	const multiOption = (name) => {
		const out = [];
		for (let i = 0; i < argv.length; i++) {
			if (argv[i] === name && argv[i + 1] != null) out.push(argv[++i]);
		}
		return out;
	};
	const host = option('--host', '127.0.0.1');
	const port = Number(option('--port', '6001'));
	const upstreams = multiOption('--upstream');
	const mappings = multiOption('--map').map(parseVirtualMapping);

	startHolyWispBridge({ host, port, upstreams, mappings }).catch((err) => {
		console.error('[holywisp-bridge] fatal:', err);
		process.exit(1);
	});
}
