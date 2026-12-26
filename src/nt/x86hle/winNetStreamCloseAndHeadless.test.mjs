import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { Win32NetEngine, createDefaultWinNetTransport } = await import('./winNet.ts');
const { defaultHeadlessWinNetStreamOpener, defaultWinNetStreamOpener, WispMux } = await import('./wispStream.ts');
const { createNodeTcpStreamOpener } = await import('./nodeTcpStream.ts');

const AF_INET = 2;
const SOCK_STREAM = 1;
const IPPROTO_TCP = 6;
const SOCKET_ERROR = 0xffffffff;
const WSAECONNRESET = 10054;
const WSAESHUTDOWN = 10058;
const WSAENOTSOCK = 10038;

function createHarness(transport) {
	const mem = new GuestMemory(16, 64);
	mem.initTebPeb(0x0040_0000);
	const cpu = new X86Cpu(mem);
	const netEngine = new Win32NetEngine(transport);

	const readArg = (c, index) => mem.readU32((c.esp + 4 + index * 4) >>> 0);
	const returnStdcall = (c, retVal, argCount) => {
		const retAddr = mem.readU32(c.esp);
		c.esp = (c.esp + 4 + argCount * 4) >>> 0;
		c.eax = retVal >>> 0;
		c.eip = retAddr;
	};

	const callStdcall = async (dll, fn, args = []) => {
		const savedEsp = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.push32(args[i] >>> 0);
		}
		const fakeRet = 0x0040_1234;
		cpu.push32(fakeRet);
		const handled = await netEngine.dispatch(dll, fn, cpu, mem, readArg, returnStdcall);
		assert.equal(handled, true, `expected ${dll}!${fn} to be handled`);
		assert.equal(cpu.eip, fakeRet, `${dll}!${fn} did not return to caller`);
		assert.equal(cpu.esp, savedEsp, `${dll}!${fn} stack imbalance`);
		return cpu.eax;
	};

	return { mem, cpu, netEngine, callStdcall };
}

function writeSockaddrIn(mem, addr, ipBytes, port) {
	mem.writeU16(addr, AF_INET);
	mem.writeU16(addr + 2, ((port & 0xff) << 8) | ((port >>> 8) & 0xff));
	mem.writeU8(addr + 4, ipBytes[0]);
	mem.writeU8(addr + 5, ipBytes[1]);
	mem.writeU8(addr + 6, ipBytes[2]);
	mem.writeU8(addr + 7, ipBytes[3]);
	mem.writeU32(addr + 8, 0);
	mem.writeU32(addr + 12, 0);
}

function makeFakeStream() {
	const sent = [];
	const inbox = [];
	let closed = false;
	let closeReason = 0;
	let established = true;
	let onReadable = null;
	return {
		sent,
		kind: 'tcp',
		host: '127.0.0.1',
		port: 443,
		get available() {
			return inbox.reduce((sum, c) => sum + c.byteLength, 0);
		},
		get closed() {
			return closed;
		},
		get closeReason() {
			return closeReason;
		},
		get established() {
			return established;
		},
		get bufferedAmount() {
			return 0;
		},
		get onReadable() {
			return onReadable;
		},
		set onReadable(fn) {
			onReadable = fn;
		},
		pushIncoming(bytes) {
			inbox.push(bytes.slice());
			onReadable?.();
		},
		remoteClose(reason) {
			closed = true;
			closeReason = reason;
			onReadable?.();
		},
		send(data) {
			if (!closed) sent.push(data.slice());
		},
		read(max) {
			if (inbox.length === 0 || max <= 0) return null;
			const first = inbox.shift();
			if (first.byteLength <= max) return first;
			inbox.unshift(first.subarray(max));
			return first.subarray(0, max);
		},
		waitReadable() {
			return Promise.resolve();
		},
		waitEstablished() {
			return Promise.resolve();
		},
		waitWritable() {
			return Promise.resolve();
		},
		close() {
			closed = true;
			if (closeReason === 0) closeReason = 0x02;
		},
	};
}

test('send() fails with WSAECONNRESET after a clean remote FIN (closeReason 0x02) instead of dropping bytes', async () => {
	const stream = makeFakeStream();
	const { mem, callStdcall } = createHarness({
		async fetch() {
			throw new Error('fetch should not be called');
		},
		openStream: () => stream,
	});

	const wsaData = 0x0041_0000;
	assert.equal(await callStdcall('ws2_32.dll', 'WSAStartup', [0x0202, wsaData]), 0);
	const sock = await callStdcall('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	const addrPtr = 0x0041_1000;
	writeSockaddrIn(mem, addrPtr, [93, 184, 216, 34], 443);
	assert.equal(await callStdcall('ws2_32.dll', 'connect', [sock, addrPtr, 16]), 0);

	// Initial send while open succeeds.
	const payloadPtr = 0x0041_2000;
	const payload = new Uint8Array([0x16, 0x03, 0x01, 0x00, 0x04, 0xaa, 0xbb, 0xcc, 0xdd]);
	mem.writeBytes(payloadPtr, payload);
	assert.equal(await callStdcall('ws2_32.dll', 'send', [sock, payloadPtr, payload.byteLength, 0]), payload.byteLength);
	assert.equal(stream.sent.length, 1);

	// Remote closes cleanly with FIN (0x02).
	stream.remoteClose(0x02);

	// Subsequent send must fail with WSAECONNRESET and must not report bytes sent.
	assert.equal(await callStdcall('ws2_32.dll', 'send', [sock, payloadPtr, payload.byteLength, 0]), SOCKET_ERROR);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAGetLastError', []), WSAECONNRESET);
	assert.equal(stream.sent.length, 1);

	// recv() on a clean remote FIN still reports 0 (EOF).
	const recvPtr = 0x0041_3000;
	assert.equal(await callStdcall('ws2_32.dll', 'recv', [sock, recvPtr, 64, 0]), 0);
});

test('wire-level TCP: ws2_32!send(517) after real server idle FIN fails with WSAECONNRESET instead of reporting 517 bytes sent', async () => {
	let serverBytesReceived = 0;
	const server = net.createServer((socket) => {
		socket.on('data', (chunk) => {
			serverBytesReceived += chunk.byteLength;
		});
		// Simulate server idle timeout closing the connection with a clean TCP FIN before client sends.
		socket.end();
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address();

	try {
		const nodeOpener = createNodeTcpStreamOpener();
		let openedStream = null;
		const { mem, callStdcall } = createHarness({
			async fetch() {
				throw new Error('fetch should not be called');
			},
			openStream: (host, p, kind) => {
				openedStream = nodeOpener(host === '93.184.216.34' ? '127.0.0.1' : host, p, kind);
				return openedStream;
			},
		});

		assert.equal(await callStdcall('ws2_32.dll', 'WSAStartup', [0x0202, 0x0041_0000]), 0);
		const sock = await callStdcall('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
		const addrPtr = 0x0041_1000;
		writeSockaddrIn(mem, addrPtr, [93, 184, 216, 34], port);
		assert.equal(await callStdcall('ws2_32.dll', 'connect', [sock, addrPtr, 16]), 0);

		// Wait until the real TCP FIN arrives on the client socket (closeReason === 0x02, clean close).
		await openedStream.waitReadable(2000);
		assert.equal(openedStream.closed, true);
		assert.equal(openedStream.closeReason, 0x02);

		// Guest attempts ws2_32!send(517) (TLS ClientHello) after server FIN.
		const helloPtr = 0x0041_2000;
		const clientHello = new Uint8Array(517);
		clientHello[0] = 0x16;
		clientHello[1] = 0x03;
		clientHello[2] = 0x01;
		mem.writeBytes(helloPtr, clientHello);

		const sendRet = await callStdcall('ws2_32.dll', 'send', [sock, helloPtr, 517, 0]);
		const wsaErr = await callStdcall('ws2_32.dll', 'WSAGetLastError', []);
		assert.equal(sendRet, SOCKET_ERROR);
		assert.equal(wsaErr, WSAECONNRESET);
		assert.equal(serverBytesReceived, 0);
		assert.equal(await callStdcall('ws2_32.dll', 'closesocket', [sock]), 0);
	} finally {
		server.closeAllConnections?.();
		await new Promise((resolve) => server.close(resolve));
	}
});

test('send() fails with WSAECONNRESET on error close (0x03), WSAESHUTDOWN after local shutdown, and WSAENOTSOCK after closesocket', async () => {
	const stream = makeFakeStream();
	const { mem, callStdcall } = createHarness({
		async fetch() {
			throw new Error('fetch should not be called');
		},
		openStream: () => stream,
	});

	assert.equal(await callStdcall('ws2_32.dll', 'WSAStartup', [0x0202, 0x0041_0000]), 0);
	const addrPtr = 0x0041_1000;
	writeSockaddrIn(mem, addrPtr, [93, 184, 216, 34], 443);
	const bufPtr = 0x0041_2000;
	mem.writeBytes(bufPtr, new Uint8Array([1, 2, 3, 4]));

	// Socket 1: error remote close (0x03).
	const s1 = await callStdcall('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	assert.equal(await callStdcall('ws2_32.dll', 'connect', [s1, addrPtr, 16]), 0);
	stream.remoteClose(0x03);
	assert.equal(await callStdcall('ws2_32.dll', 'send', [s1, bufPtr, 4, 0]), SOCKET_ERROR);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAGetLastError', []), WSAECONNRESET);

	// Socket 2: guest intentional shutdown(SD_SEND) -> WSAESHUTDOWN, then closesocket -> WSAENOTSOCK.
	const stream2 = makeFakeStream();
	const { mem: mem2, callStdcall: call2 } = createHarness({
		async fetch() {
			throw new Error('fetch should not be called');
		},
		openStream: () => stream2,
	});
	assert.equal(await call2('ws2_32.dll', 'WSAStartup', [0x0202, 0x0041_0000]), 0);
	writeSockaddrIn(mem2, addrPtr, [93, 184, 216, 34], 443);
	mem2.writeBytes(bufPtr, new Uint8Array([5, 6, 7, 8]));
	const s2 = await call2('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	assert.equal(await call2('ws2_32.dll', 'connect', [s2, addrPtr, 16]), 0);
	assert.equal(await call2('ws2_32.dll', 'shutdown', [s2, 1]), 0);
	assert.equal(await call2('ws2_32.dll', 'send', [s2, bufPtr, 4, 0]), SOCKET_ERROR);
	assert.equal(await call2('ws2_32.dll', 'WSAGetLastError', []), WSAESHUTDOWN);
	assert.equal(await call2('ws2_32.dll', 'closesocket', [s2]), 0);
	assert.equal(await call2('ws2_32.dll', 'send', [s2, bufPtr, 4, 0]), SOCKET_ERROR);
	assert.equal(await call2('ws2_32.dll', 'WSAGetLastError', []), WSAENOTSOCK);
});

const WSAENETDOWN = 10050;
const WSAEWOULDBLOCK = 10035;
const SOL_SOCKET = 0xffff;
const SO_ERROR = 0x1007;
const FIONBIO = 0x8004667e;

test('connect() fails with WSAENETDOWN on port 443 and non-HTTP ports when no stream opener exists', async () => {
	const { mem, callStdcall } = createHarness({
		async fetch() {
			return { status: 200, statusText: 'OK', headers: {}, body: new Uint8Array(0) };
		},
	});
	assert.equal(await callStdcall('ws2_32.dll', 'WSAStartup', [0x0202, 0x0041_0000]), 0);
	const addrPtr = 0x0041_1000;

	// Blocking connect to port 443 fails immediately with WSAENETDOWN instead of faking connected.
	const s443 = await callStdcall('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	writeSockaddrIn(mem, addrPtr, [93, 184, 216, 34], 443);
	assert.equal(await callStdcall('ws2_32.dll', 'connect', [s443, addrPtr, 16]), SOCKET_ERROR);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAGetLastError', []), WSAENETDOWN);

	// Non-blocking connect to port 443 reports WSAEWOULDBLOCK then SO_ERROR = WSAENETDOWN.
	const sNb = await callStdcall('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	const argPtr = 0x0041_1100;
	mem.writeU32(argPtr, 1);
	assert.equal(await callStdcall('ws2_32.dll', 'ioctlsocket', [sNb, FIONBIO, argPtr]), 0);
	assert.equal(await callStdcall('ws2_32.dll', 'connect', [sNb, addrPtr, 16]), SOCKET_ERROR);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAGetLastError', []), WSAEWOULDBLOCK);
	const optVal = 0x0041_1200;
	const optLen = 0x0041_1208;
	mem.writeU32(optLen, 4);
	assert.equal(await callStdcall('ws2_32.dll', 'getsockopt', [sNb, SOL_SOCKET, SO_ERROR, optVal, optLen]), 0);
	assert.equal(mem.readU32(optVal), WSAENETDOWN);

	// Plaintext HTTP port 80 still works on the fetch-only bridge.
	const s80 = await callStdcall('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	writeSockaddrIn(mem, addrPtr, [93, 184, 216, 34], 80);
	assert.equal(await callStdcall('ws2_32.dll', 'connect', [s80, addrPtr, 16]), 0);

	// Sending raw TLS ClientHello bytes on a fetch-only port 80 socket fails with WSAENETDOWN.
	const tlsPtr = 0x0041_1300;
	mem.writeBytes(tlsPtr, new Uint8Array([0x16, 0x03, 0x01, 0x00, 0x05]));
	assert.equal(await callStdcall('ws2_32.dll', 'send', [s80, tlsPtr, 5, 0]), SOCKET_ERROR);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAGetLastError', []), WSAENETDOWN);
});

test('headless defaultHeadlessWinNetStreamOpener and Win32NetEngine use real node:net TCP for raw binary TLS bytes', async () => {
	assert.equal(defaultWinNetStreamOpener(), null);
	const opener = defaultHeadlessWinNetStreamOpener();
	assert.equal(typeof opener, 'function');
	const defaultTransport = createDefaultWinNetTransport();
	assert.equal(typeof defaultTransport.openStream, 'function');

	const tlsAlert = new Uint8Array([0x15, 0x03, 0x03, 0x00, 0x02, 0x02, 0x28]);
	const receivedOnServer = [];
	const server = net.createServer((socket) => {
		socket.once('data', (chunk) => {
			receivedOnServer.push(new Uint8Array(chunk));
			socket.write(tlsAlert);
			socket.end();
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address();

	try {
		// Verify defaultTransport.openStream directly over real node:net TCP.
		const st = defaultTransport.openStream('127.0.0.1', port, 'tcp');
		await st.waitEstablished(2000);
		assert.equal(st.established, true);
		st.send(new Uint8Array([0x16, 0x03, 0x01, 0x00, 0x01, 0x00]));
		await st.waitReadable(2000);
		const reply = st.read(64);
		assert.deepEqual(reply, tlsAlert);
		st.close();

		// Verify Win32NetEngine using createNodeTcpStreamOpener sends/receives raw non-HTTP TLS bytes
		// without falling back to tryBridgeHttpSocket().
		const nodeOpener = createNodeTcpStreamOpener();
		const { mem, callStdcall } = createHarness({
			async fetch() {
				throw new Error('HTTP bridge should not be called when openStream is present');
			},
			openStream: (host, p, kind) => nodeOpener(host === '93.184.216.34' ? '127.0.0.1' : host, p, kind),
		});
		assert.equal(await callStdcall('ws2_32.dll', 'WSAStartup', [0x0202, 0x0041_0000]), 0);
		const sock = await callStdcall('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
		const addrPtr = 0x0041_1000;
		writeSockaddrIn(mem, addrPtr, [93, 184, 216, 34], port);
		assert.equal(await callStdcall('ws2_32.dll', 'connect', [sock, addrPtr, 16]), 0);

		const sendPtr = 0x0041_2000;
		const clientHelloPrefix = new Uint8Array([0x16, 0x03, 0x01, 0x00, 0x05, 0x01, 0x02, 0x03, 0x04, 0x05]);
		mem.writeBytes(sendPtr, clientHelloPrefix);
		assert.equal(
			await callStdcall('ws2_32.dll', 'send', [sock, sendPtr, clientHelloPrefix.byteLength, 0]),
			clientHelloPrefix.byteLength,
		);

		const recvPtr = 0x0041_3000;
		const n = await callStdcall('ws2_32.dll', 'recv', [sock, recvPtr, 64, 0]);
		assert.equal(n, tlsAlert.byteLength);
		assert.deepEqual(mem.readBytes(recvPtr, n), tlsAlert);
		assert.equal(receivedOnServer.length, 2);
		assert.deepEqual(receivedOnServer[1], clientHelloPrefix);
		assert.equal(await callStdcall('ws2_32.dll', 'closesocket', [sock]), 0);
	} finally {
		server.closeAllConnections?.();
		await new Promise((resolve) => server.close(resolve));
	}
});

test('waitAnyActiveStream returns immediately for a connected-but-unwritten socket instead of sleeping the full timeout', async () => {
	const stream = makeFakeStream();
	let waitReadableCalls = 0;
	stream.waitReadable = (ms) => {
		waitReadableCalls++;
		return new Promise((resolve) => setTimeout(resolve, ms));
	};
	const { mem, netEngine, callStdcall } = createHarness({
		async fetch() {
			throw new Error('fetch should not be called');
		},
		openStream: () => stream,
	});

	assert.equal(await callStdcall('ws2_32.dll', 'WSAStartup', [0x0202, 0x0041_0000]), 0);
	const sock = await callStdcall('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	const addrPtr = 0x0041_1000;
	writeSockaddrIn(mem, addrPtr, [93, 184, 216, 34], 443);
	assert.equal(await callStdcall('ws2_32.dll', 'connect', [sock, addrPtr, 16]), 0);

	// First call wakes immediately via connectWakePending without calling waitReadable(150).
	const wokeFirst = await netEngine.waitAnyActiveStream(150);
	assert.equal(wokeFirst, true);
	assert.equal(waitReadableCalls, 0);

	// Second call before first send() uses a short clamped wait rather than busy-spinning or sleeping 150 ms.
	const t0 = performance.now();
	const wokeSecond = await netEngine.waitAnyActiveStream(150);
	const dt = performance.now() - t0;
	assert.equal(wokeSecond, false);
	assert.equal(waitReadableCalls, 1);
	assert.ok(dt < 100, `expected short clamp (<100ms), got ${dt.toFixed(1)}ms`);
});

test('waitAnyActiveStream awaits waitWritable when bufferedAmount >= sendLimit', async () => {
	let buffered = 512 * 1024;
	let waitWritableCalls = 0;
	let waitReadableCalls = 0;
	let resolveWritable = null;
	const stream = {
		...makeFakeStream(),
		get bufferedAmount() {
			return buffered;
		},
		waitReadable() {
			waitReadableCalls++;
			return new Promise(() => {});
		},
		waitWritable() {
			waitWritableCalls++;
			return new Promise((resolve) => {
				resolveWritable = resolve;
			});
		},
	};
	const { mem, netEngine, callStdcall } = createHarness({
		async fetch() {
			throw new Error('fetch should not be called');
		},
		openStream: () => stream,
	});

	assert.equal(await callStdcall('ws2_32.dll', 'WSAStartup', [0x0202, 0x0041_0000]), 0);
	const sock = await callStdcall('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	const addrPtr = 0x0041_1000;
	writeSockaddrIn(mem, addrPtr, [93, 184, 216, 34], 443);
	assert.equal(await callStdcall('ws2_32.dll', 'connect', [sock, addrPtr, 16]), 0);

	// Since bufferedAmount >= sendLimit, isWritable() is false so waitAnyActiveStream must use waitWritable().
	const waitPromise = netEngine.waitAnyActiveStream(150);
	assert.equal(waitWritableCalls, 1);
	assert.equal(waitReadableCalls, 0);
	buffered = 0;
	resolveWritable();
	assert.equal(await waitPromise, true);
});

test('notifySocket fires wakeParkedThread hook with parked threadId when socket settles connect and becomes writable', async () => {
	let established = false;
	let onReadable = null;
	const stream = {
		kind: 'tcp',
		host: '93.184.216.34',
		port: 443,
		get available() { return 0; },
		get closed() { return false; },
		get closeReason() { return 0; },
		get established() { return established; },
		get bufferedAmount() { return 0; },
		get onReadable() { return onReadable; },
		set onReadable(fn) { onReadable = fn; },
		send() {},
		read() { return null; },
		waitReadable() { return Promise.resolve(); },
		waitEstablished() { return Promise.resolve(); },
		waitWritable() { return Promise.resolve(); },
		close() {},
	};

	const woken = [];
	const { mem, cpu, netEngine, callStdcall } = createHarness({
		async fetch() {
			throw new Error('fetch should not be called');
		},
		openStream: () => stream,
	});
	netEngine.setHostHooks({
		threadId: () => 1216,
		yieldThread: () => true,
		wakeParkedThread: (tid, sockHandle) => woken.push({ tid, sockHandle }),
	});

	assert.equal(await callStdcall('ws2_32.dll', 'WSAStartup', [0x0202, 0x0041_0000]), 0);
	const sock = await callStdcall('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	const argPtr = 0x0041_1100;
	mem.writeU32(argPtr, 1);
	assert.equal(await callStdcall('ws2_32.dll', 'ioctlsocket', [sock, FIONBIO, argPtr]), 0);

	const addrPtr = 0x0041_1000;
	writeSockaddrIn(mem, addrPtr, [93, 184, 216, 34], 443);
	assert.equal(await callStdcall('ws2_32.dll', 'connect', [sock, addrPtr, 16]), SOCKET_ERROR);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAGetLastError', []), WSAEWOULDBLOCK);

	// Park tid=1216 in select() waiting for writability (timeout 500ms).
	const wfds = 0x0041_2000;
	mem.writeU32(wfds, 1);
	mem.writeU32(wfds + 4, sock);
	const tv = 0x0041_2100;
	mem.writeU32(tv, 0);
	mem.writeU32(tv + 4, 500_000);
	const savedEsp = cpu.esp;
	for (const a of [tv, 0, wfds, 0, 0]) cpu.push32(a);
	cpu.push32(0x0040_1234);
	const readArg = (c, idx) => mem.readU32((c.esp + 4 + idx * 4) >>> 0);
	const returnStdcall = (c, retVal, argc) => {
		const retAddr = mem.readU32(c.esp);
		c.esp = (c.esp + 4 + argc * 4) >>> 0;
		c.eax = retVal >>> 0;
		c.eip = retAddr;
	};
	const handled = await netEngine.dispatch('ws2_32.dll', 'select', cpu, mem, readArg, returnStdcall);
	assert.equal(handled, true);
	// Parked call leaves stack untouched for re-run on wake.
	assert.notEqual(cpu.esp, savedEsp);

	// Clear any initial connect broadcast and simulate TCP connect completing.
	woken.length = 0;
	established = true;
	onReadable?.();
	assert.deepEqual(woken, [{ tid: 1216, sockHandle: sock }]);
});

test('notifySocket wakes parked cooperative thread via wakeParkedThread when inbound data arrives without another select() call', async () => {
	const stream = makeFakeStream();
	const woken = [];
	const { mem, cpu, netEngine, callStdcall } = createHarness({
		async fetch() {
			throw new Error('fetch should not be called');
		},
		openStream: () => stream,
	});
	netEngine.setHostHooks({
		threadId: () => 1216,
		yieldThread: () => true,
		wakeParkedThread: (tid, sockHandle) => woken.push({ tid, sockHandle }),
	});

	assert.equal(await callStdcall('ws2_32.dll', 'WSAStartup', [0x0202, 0x0041_0000]), 0);
	const sock = await callStdcall('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	const addrPtr = 0x0041_1000;
	writeSockaddrIn(mem, addrPtr, [93, 184, 216, 34], 443);
	assert.equal(await callStdcall('ws2_32.dll', 'connect', [sock, addrPtr, 16]), 0);

	// Park tid=1216 in select() waiting for readability (no data available yet).
	const rfds = 0x0041_2000;
	mem.writeU32(rfds, 1);
	mem.writeU32(rfds + 4, sock);
	const tv = 0x0041_2100;
	mem.writeU32(tv, 0);
	mem.writeU32(tv + 4, 500_000);
	for (const a of [tv, 0, 0, rfds, 0]) cpu.push32(a);
	cpu.push32(0x0040_1234);
	const readArg = (c, idx) => mem.readU32((c.esp + 4 + idx * 4) >>> 0);
	const returnStdcall = (c, retVal, argc) => {
		const retAddr = mem.readU32(c.esp);
		c.esp = (c.esp + 4 + argc * 4) >>> 0;
		c.eax = retVal >>> 0;
		c.eip = retAddr;
	};
	const handled = await netEngine.dispatch('ws2_32.dll', 'select', cpu, mem, readArg, returnStdcall);
	assert.equal(handled, true);

	// Inbound data arrives on the stream -> wakeParkedThread fires immediately without another select() call.
	woken.length = 0;
	stream.pushIncoming(new Uint8Array([0x17, 0x03, 0x03, 0x00, 0x04, 1, 2, 3, 4]));
	assert.deepEqual(woken, [{ tid: 1216, sockHandle: sock }]);
});

test('WispMux handshakeTimeoutMs fails stalled relay handshakes with 0x43 (WSAETIMEDOUT) instead of hanging', async () => {
	let closed = false;
	const mux = new WispMux(
		() => ({
			binaryType: 'arraybuffer',
			readyState: 0,
			protocol: '',
			onopen: null,
			onmessage: null,
			onclose: null,
			onerror: null,
			send() {},
			close() {
				closed = true;
			},
		}),
		'wss://stalled.relay.test/',
		undefined,
		{ handshakeTimeoutMs: 40, vlan: false },
	);
	const stream = mux.openStream('roblox.int.eli.gift', 443, 'tcp');
	const t0 = Date.now();
	await stream.waitEstablished(2_000);
	const elapsed = Date.now() - t0;
	assert.equal(stream.closed, true, 'stream must close when relay handshake stalls');
	assert.equal(stream.established, false, 'stalled stream must not claim established');
	assert.equal(stream.closeReason, 0x43, 'stalled handshake should report WISP_CLOSE_TIMEOUT (0x43)');
	assert.equal(closed, true, 'stalled WebSocket should be closed');
	assert.ok(elapsed < 1_000, `handshake timeout should surface fast, took ${elapsed}ms`);
});

test('WispMux surfaces relay WISP_CLOSE 0x48 immediately as WSAEACCES on connect()', async () => {
	const WSAEACCES = 10013;
	let fakeWs = null;
	const mux = new WispMux(
		() => {
			const ws = {
				binaryType: 'arraybuffer',
				readyState: 1,
				protocol: 'wisp-v2',
				onopen: null,
				onmessage: null,
				onclose: null,
				onerror: null,
				send(pkt) {
					if (pkt[0] === 0x05) {
						// Server stream-0 CONTINUE finishes v2 handshake
						const cont = new Uint8Array(9);
						cont[0] = 0x03;
						new DataView(cont.buffer).setUint32(5, 128, true);
						queueMicrotask(() => ws.onmessage?.({ data: cont.buffer }));
					} else if (pkt[0] === 0x01) {
						// Server refuses CONNECT with WISP_CLOSE reason 0x48
						const id = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength).getUint32(1, true);
						const closePkt = new Uint8Array(6);
						closePkt[0] = 0x04;
						new DataView(closePkt.buffer).setUint32(1, id, true);
						closePkt[5] = 0x48;
						queueMicrotask(() => ws.onmessage?.({ data: closePkt.buffer }));
					}
				},
				close() {
					ws.readyState = 3;
				},
			};
			fakeWs = ws;
			// Server INFO with EXT_STREAM_CONFIRM (0x05)
			const info = new Uint8Array(12);
			info[0] = 0x05;
			info[5] = 2;
			info[6] = 0;
			info[7] = 0x05;
			queueMicrotask(() => ws.onmessage?.({ data: info.buffer }));
			return ws;
		},
		'wss://policy.relay.test/',
		undefined,
		{ handshakeTimeoutMs: 1_000, vlan: false },
	);

	const { mem, callStdcall } = createHarness({
		async fetch() {
			throw new Error('fetch should not be called');
		},
		openStream: (host, port, kind) => mux.openStream(host, port, kind),
	});

	assert.equal(await callStdcall('ws2_32.dll', 'WSAStartup', [0x0202, 0x0041_0000]), 0);
	const sock = await callStdcall('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	const addrPtr = 0x0041_1000;
	writeSockaddrIn(mem, addrPtr, [91, 199, 82, 174], 443);
	const rc = await callStdcall('ws2_32.dll', 'connect', [sock, addrPtr, 16]);
	assert.equal(rc, SOCKET_ERROR, 'connect() must fail when relay returns WISP_CLOSE 0x48');
	assert.equal(await callStdcall('ws2_32.dll', 'WSAGetLastError', []), WSAEACCES);
	fakeWs?.close();
});

test('rewriteWinNetUrl and createFetchWinNetTransport rewrite Roblox cloud hosts to roblox.int.eli.gift and strip stale Host header', async () => {
	const { rewriteWinNetUrl, createFetchWinNetTransport } = await import('./winNet.ts');
	assert.equal(
		rewriteWinNetUrl('https://apis.roblox.com/oauth/v1/token'),
		'https://roblox.int.eli.gift/oauth/v1/token',
	);
	assert.equal(
		rewriteWinNetUrl('https://games.roblox.com/v2/groups/1/games'),
		'https://roblox.int.eli.gift/v2/groups/1/games',
	);
	assert.equal(
		rewriteWinNetUrl('https://apis.roblox.com/user-settings/plugin-permissions?type=HttpService'),
		'https://roblox.int.eli.gift/user-settings/plugin-permissions?type=HttpService',
	);
	assert.equal(
		rewriteWinNetUrl('https://apis.roblox.int.eli.gift/oauth/v1/token'),
		'https://roblox.int.eli.gift/oauth/v1/token',
	);
	assert.equal(
		rewriteWinNetUrl('https://games.roblox.int.eli.gift/v2/groups/1/games'),
		'https://roblox.int.eli.gift/v2/groups/1/games',
	);
	assert.equal(
		rewriteWinNetUrl('https://apis.roblox.in.net/oauth/v1/token'),
		'https://roblox.int.eli.gift/oauth/v1/token',
	);
	assert.equal(
		rewriteWinNetUrl('https://games.roblox.in.net/v2/groups/1/games'),
		'https://roblox.int.eli.gift/v2/groups/1/games',
	);
	assert.equal(rewriteWinNetUrl('https://example.com/unchanged'), 'https://example.com/unchanged');

	const seen = [];
	const transport = createFetchWinNetTransport(async (u, init) => {
		seen.push({ u, headers: init?.headers });
		return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
	});
	const res = await transport.fetch('https://apis.roblox.com/oauth/v1/token', {
		method: 'POST',
		headers: { Host: 'apis.roblox.com', 'Content-Type': 'application/x-www-form-urlencoded' },
	});
	assert.equal(res.status, 200);
	assert.equal(seen[0].u, 'https://roblox.int.eli.gift/oauth/v1/token');
	assert.equal('Host' in (seen[0].headers ?? {}), false);
});

test('outbound TLS handshake pacing defers concurrent port-443 openStream calls until the active handshake finishes or closes', async () => {
	const WSAEWOULDBLOCK = 10035;
	const opened = [];
	const streams = [];
	const { netEngine, mem, callStdcall } = createHarness({
		fetch: async () => {
			throw new Error('fetch should not be called');
		},
		openStream: (host, port, kind) => {
			opened.push({ host, port, kind });
			const st = makeFakeStream();
			streams.push(st);
			return st;
		},
	});

	const wsaData = 0x0041_0000;
	assert.equal(await callStdcall('ws2_32.dll', 'WSAStartup', [0x0202, wsaData]), 0);

	// Open 3 concurrent non-blocking sockets to port 443.
	const FIONBIO = 0x8004_667e;
	const nonBlockPtr = 0x0041_0200;
	mem.writeU32(nonBlockPtr, 1);
	const addrPtr = 0x0041_0300;
	writeSockaddrIn(mem, addrPtr, [91, 199, 82, 174], 443);

	const socks = [];
	for (let i = 0; i < 3; i++) {
		const s = await callStdcall('ws2_32.dll', 'socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
		assert.equal(await callStdcall('ws2_32.dll', 'ioctlsocket', [s, FIONBIO, nonBlockPtr]), 0);
		assert.equal(await callStdcall('ws2_32.dll', 'connect', [s, addrPtr, 16]), SOCKET_ERROR);
		assert.equal(await callStdcall('ws2_32.dll', 'WSAGetLastError', []), WSAEWOULDBLOCK);
		socks.push(s);
	}

	// Only socket 0 should have opened a TCP/Wisp stream so sockets 1 and 2 do not start remote
	// 10-second TLS handshake timers while waiting for emulated OpenSSL on socket 0.
	assert.equal(opened.length, 1, 'only the first concurrent TLS socket may open a stream immediately');

	// Socket 0 sends TLS ClientHello (0x16) and receives ServerHello+Certificate bytes.
	const clientHelloPtr = 0x0041_0400;
	mem.writeBytes(clientHelloPtr, new Uint8Array([0x16, 0x03, 0x01, 0x00, 0x05, 0x01, 0x00, 0x00, 0x01, 0x00]));
	assert.equal(await callStdcall('ws2_32.dll', 'send', [socks[0], clientHelloPtr, 10, 0]), 10);
	streams[0].pushIncoming(new Uint8Array([0x16, 0x03, 0x03, 0x00, 0x04, 0x02, 0x00, 0x00, 0x00]));
	const recvPtr = 0x0041_0500;
	assert.equal(await callStdcall('ws2_32.dll', 'recv', [socks[0], recvPtr, 64, 0]), 9);
	assert.equal(opened.length, 1, 'socket 1 stays queued while socket 0 is still verifying certificate');

	// Socket 0 sends ChangeCipherSpec + Finished (0x14) -> handshake slot releases -> socket 1 opens!
	const ccsPtr = 0x0041_0600;
	mem.writeBytes(ccsPtr, new Uint8Array([0x14, 0x03, 0x03, 0x00, 0x01, 0x01]));
	assert.equal(await callStdcall('ws2_32.dll', 'send', [socks[0], ccsPtr, 6, 0]), 6);
	assert.equal(opened.length, 2, 'socket 1 must open immediately when socket 0 sends ChangeCipherSpec');

	// Closing socket 1 before it finishes its handshake must immediately release the slot to socket 2.
	assert.equal(await callStdcall('ws2_32.dll', 'closesocket', [socks[1]]), 0);
	assert.equal(opened.length, 3, 'socket 2 must open immediately when socket 1 closes');

	// Clean up remaining sockets.
	assert.equal(await callStdcall('ws2_32.dll', 'closesocket', [socks[0]]), 0);
	assert.equal(await callStdcall('ws2_32.dll', 'closesocket', [socks[2]]), 0);
	netEngine.reset();
});

test('WispMux transparently reconnects with bounded backoff on code 1001/1006 edge reload and replays TLS ClientHello', async () => {
	let attempt = 0;
	const sockets = [];
	const replayedPackets = [];
	const mux = new WispMux(
		() => {
			attempt++;
			const curAttempt = attempt;
			const ws = {
				binaryType: 'arraybuffer',
				readyState: 0,
				protocol: '',
				onopen: null,
				onmessage: null,
				onclose: null,
				onerror: null,
				send(pkt) {
					if (curAttempt === 3) {
						replayedPackets.push(new Uint8Array(pkt));
						// On WISP_DATA (0x02), reply with a simulated ServerHello payload.
						if (pkt[0] === 0x02) {
							const sid = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength).getUint32(1, true);
							const reply = new Uint8Array(5 + 4);
							reply[0] = 0x02;
							new DataView(reply.buffer).setUint32(1, sid, true);
							reply.set([0x16, 0x03, 0x03, 0x00], 5);
							queueMicrotask(() => ws.onmessage?.({ data: reply.buffer }));
						}
					}
				},
				close() {
					this.readyState = 3;
				},
			};
			sockets.push(ws);
			queueMicrotask(() => {
				if (curAttempt === 1) {
					ws.readyState = 1;
					ws.onopen?.();
					// v1 CONTINUE stream 0 to finish handshake
					const cont = new Uint8Array(9);
					cont[0] = 0x03;
					new DataView(cont.buffer).setUint32(5, 128, true);
					ws.onmessage?.({ data: cont.buffer });
				} else if (curAttempt === 2) {
					// Simulated reloading edge: reject reconnect with code 1006
					ws.readyState = 3;
					ws.onclose?.({ code: 1006 });
				} else {
					// Third attempt: edge is back up!
					ws.readyState = 1;
					ws.onopen?.();
					const cont = new Uint8Array(9);
					cont[0] = 0x03;
					new DataView(cont.buffer).setUint32(5, 128, true);
					ws.onmessage?.({ data: cont.buffer });
				}
			});
			return ws;
		},
		'wss://reload.test/',
		undefined,
		{ offerV2: false, reconnectDelaysMs: [15, 25] },
	);

	// Stream 1: sent ClientHello (0x16), 0 bytes received -> MUST recover transparently.
	const stRecover = mux.openStream('roblox.int.eli.gift', 443, 'tcp');
	await stRecover.waitEstablished(200);
	const clientHello = new Uint8Array([0x16, 0x03, 0x01, 0x00, 0x04, 0x01, 0x00, 0x00, 0x00]);
	stRecover.send(clientHello);

	// Stream 2: already received server bytes -> MUST NOT replay (closes cleanly on drop).
	const stMidSession = mux.openStream('roblox.int.eli.gift', 443, 'tcp');
	await stMidSession.waitEstablished(200);
	const midReply = new Uint8Array(5 + 3);
	midReply[0] = 0x02;
	new DataView(midReply.buffer).setUint32(1, 2, true);
	midReply.set([1, 2, 3], 5);
	sockets[0].onmessage?.({ data: midReply.buffer });
	assert.equal(stMidSession.read(3)?.byteLength, 3);

	// Edge reload drops live WebSocket with code 1001 (Going Away).
	sockets[0].readyState = 3;
	sockets[0].onclose?.({ code: 1001 });

	// Mid-session stream must close immediately (TLS-safe: never replay post-handshake).
	assert.equal(stMidSession.closed, true);
	// ClientHello-only stream must stay open while backoff reconnects!
	assert.equal(stRecover.closed, false);

	// Wait for attempt 2 (code 1006) + attempt 3 (success) + replayed ClientHello + ServerHello reply.
	await stRecover.waitReadable(500);
	assert.equal(attempt, 3, 'should back off through attempt 2 (1006) and succeed on attempt 3');
	assert.equal(stRecover.closed, false);
	const got = stRecover.read(16);
	assert.deepEqual(got, new Uint8Array([0x16, 0x03, 0x03, 0x00]));
	assert.equal(replayedPackets.some((p) => p[0] === 0x01), true, 're-sent WISP_CONNECT');
	assert.equal(replayedPackets.some((p) => p[0] === 0x02 && p[5] === 0x16), true, 'replayed ClientHello');

	stRecover.close();
});
