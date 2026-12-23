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
const { defaultHeadlessWinNetStreamOpener, defaultWinNetStreamOpener } = await import('./wispStream.ts');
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
