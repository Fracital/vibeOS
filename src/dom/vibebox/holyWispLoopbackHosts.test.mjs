import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	DEFAULT_HOLYWISP_RUNTIME_FILE,
	discoverHolyWispRuntime,
	HolyWispControlClient,
	HostsTable,
	LoopbackRouter,
	sharedHostsTable,
	sharedLoopbackRouter,
} = await import('../holyWispClient.ts');

const { NtKernel } = await import('../../nt/ntoskrnl.ts');
const { GuestMemory, STACK_TOP } = await import('../../nt/x86hle/memory.ts');
const { X86Cpu } = await import('../../nt/x86hle/cpu.ts');
const { HleImportRegistry } = await import('../../nt/x86hle/peLoader.ts');
const { Win32HleSubsystem } = await import('../../nt/x86hle/win32Hle.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

test('discoverHolyWispRuntime reads runtime.json, HOLYWISP_RUNTIME_FILE, and HOLYWISP_URL overrides', async () => {
	const sampleRuntime = {
		v: 1,
		pid: 4242,
		version: '0.9.0',
		ws_url: 'ws://127.0.0.1:6001/',
		wt_url: 'https://127.0.0.1:6001/',
		http_url: 'http://127.0.0.1:6001',
		control_url: 'http://127.0.0.1:6001/_hw/',
		auth_token: 'deadbeefcafebabe',
		capabilities: ['wisp-v2', 'udp', '0xe6-vlan', 'hosts'],
	};

	const readPaths = [];
	const rt = await discoverHolyWispRuntime({
		env: {},
		readFile: async (p) => {
			readPaths.push(p);
			return JSON.stringify(sampleRuntime);
		},
	});
	assert.deepEqual(readPaths, [DEFAULT_HOLYWISP_RUNTIME_FILE]);
	assert.ok(rt);
	assert.equal(rt.v, 1);
	assert.equal(rt.pid, 4242);
	assert.equal(rt.ws_url, 'ws://127.0.0.1:6001/');
	assert.equal(rt.control_url, 'http://127.0.0.1:6001/_hw/');
	assert.equal(rt.auth_token, 'deadbeefcafebabe');
	assert.deepEqual(rt.capabilities, ['wisp-v2', 'udp', '0xe6-vlan', 'hosts']);

	// HOLYWISP_RUNTIME_FILE override
	const customPaths = [];
	const customRt = await discoverHolyWispRuntime({
		env: { HOLYWISP_RUNTIME_FILE: '/tmp/custom-hw.json' },
		readFile: async (p) => {
			customPaths.push(p);
			return JSON.stringify(sampleRuntime);
		},
	});
	assert.deepEqual(customPaths, ['/tmp/custom-hw.json']);
	assert.equal(customRt?.pid, 4242);

	// HOLYWISP_URL override bypasses file read
	let fileCalled = false;
	const urlRt = await discoverHolyWispRuntime({
		env: { HOLYWISP_URL: 'http://127.0.0.1:7777', HOLYWISP_AUTH_TOKEN: 'tok123' },
		readFile: async () => {
			fileCalled = true;
			return null;
		},
	});
	assert.equal(fileCalled, false);
	assert.equal(urlRt?.ws_url, 'ws://127.0.0.1:7777/');
	assert.equal(urlRt?.control_url, 'http://127.0.0.1:7777/_hw/');
	assert.equal(urlRt?.auth_token, 'tok123');
});

test('HolyWispControlClient sends Bearer auth for /_hw/info, /_hw/hosts (GET/POST/DELETE), and /_hw/listeners', async () => {
	const calls = [];
	const remoteHosts = new Map([
		['api.local', { hostname: 'api.local', ip: '127.0.0.1', source: 'holywisp' }],
	]);

	const mockFetch = async (url, init = {}) => {
		const method = (init.method || 'GET').toUpperCase();
		const headers = init.headers || {};
		calls.push({ url, method, auth: headers.Authorization });
		assert.equal(headers.Authorization, 'Bearer secret-token');

		if (url.endsWith('/_hw/info') && method === 'GET') {
			return new Response(JSON.stringify({ v: 1, version: '0.9.0', capabilities: ['hosts'] }), { status: 200 });
		}
		if (url.endsWith('/_hw/hosts') && method === 'GET') {
			return new Response(JSON.stringify({ hosts: [...remoteHosts.values()] }), { status: 200 });
		}
		if (url.endsWith('/_hw/hosts') && method === 'POST') {
			const body = JSON.parse(String(init.body));
			remoteHosts.set(body.hostname, body);
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		}
		if (url.includes('/_hw/hosts/') && method === 'DELETE') {
			const name = decodeURIComponent(url.split('/_hw/hosts/')[1]);
			remoteHosts.delete(name);
			return new Response(null, { status: 204 });
		}
		if (url.endsWith('/_hw/listeners') && method === 'GET') {
			return new Response(
				JSON.stringify({ listeners: [{ proto: 'tcp', address: '127.0.0.1', port: 8080, owner: 'vibeos' }] }),
				{ status: 200 },
			);
		}
		return new Response('not found', { status: 404 });
	};

	const client = new HolyWispControlClient({
		controlUrl: 'http://127.0.0.1:6001/_hw/',
		authToken: 'secret-token',
		fetchImpl: mockFetch,
	});

	const info = await client.getInfo();
	assert.equal(info.version, '0.9.0');

	await client.upsertHost({ hostname: 'web.local', ip: '127.0.0.1', source: 'vibeos' });
	const hostsAfterAdd = await client.getHosts();
	assert.equal(hostsAfterAdd.length, 2);
	assert.ok(hostsAfterAdd.some((h) => h.hostname === 'web.local' && h.ip === '127.0.0.1'));

	await client.deleteHost('web.local');
	const hostsAfterDel = await client.getHosts();
	assert.equal(hostsAfterDel.length, 1);

	const listeners = await client.getListeners();
	assert.deepEqual(listeners, [{ proto: 'tcp', address: '127.0.0.1', port: 8080, owner: 'vibeos' }]);
	assert.equal(calls.length, 6);
});

test('HostsTable enforces vibeos > holywisp > os precedence and parses /etc/hosts', () => {
	const table = new HostsTable();
	table.setEntry('svc.internal', '10.0.0.1', 'os');
	assert.equal(table.resolve('svc.internal'), '10.0.0.1');

	table.setEntry('svc.internal', '10.0.0.2', 'holywisp');
	assert.equal(table.resolve('svc.internal'), '10.0.0.2');

	table.setEntry('svc.internal', '127.0.0.1', 'vibeos');
	assert.equal(table.resolve('svc.internal'), '127.0.0.1');

	// Removing vibeos entry falls back cleanly to holywisp, then os
	table.removeEntry('svc.internal', 'vibeos');
	assert.equal(table.resolve('svc.internal'), '10.0.0.2');
	table.removeEntry('svc.internal', 'holywisp');
	assert.equal(table.resolve('svc.internal'), '10.0.0.1');

	// Parse standard /etc/hosts with comments and IPv6
	table.parseEtcHosts(
		`# vibeOS hosts\n127.0.0.1 app.local api.local # inline comment\n::1 v6.local\n`,
		'vibeos',
	);
	assert.equal(table.resolve('app.local', 'ipv4'), '127.0.0.1');
	assert.equal(table.resolve('api.local', 'ipv4'), '127.0.0.1');
	assert.equal(table.resolve('v6.local', 'ipv6'), '::1');

	const stompMap = table.toStompHostsMap();
	assert.equal(stompMap['app.local'], '127.0.0.1');
	assert.equal(stompMap['v6.local'], '::1');
	assert.equal(stompMap['svc.internal'], '10.0.0.1');
});

test('LoopbackRouter supports 127.0.0.1 and ::1 bind/listen/accept/connect and SO_REUSEADDR semantics', () => {
	const router = new LoopbackRouter();

	// 127.0.0.1 bind without SO_REUSEADDR blocks duplicate bind
	const b1 = router.bind({ address: '127.0.0.1', port: 9101 });
	assert.throws(() => router.bind({ address: '127.0.0.1', port: 9101 }), /EADDRINUSE/);

	// With SO_REUSEADDR, second bind succeeds
	const b2 = router.bind({ address: '127.0.0.1', port: 9101, reuseAddr: true });
	let acceptedOnB2 = null;
	b2.listen((conn) => {
		acceptedOnB2 = conn;
	});

	const c1 = router.connect({ address: '127.0.0.1', port: 9101 });
	assert.ok(c1);
	assert.ok(acceptedOnB2);
	c1.send(enc.encode('hello-v4'));
	assert.equal(dec.decode(acceptedOnB2.read(64)), 'hello-v4');
	acceptedOnB2.send(enc.encode('reply-v4'));
	assert.equal(dec.decode(c1.read(64)), 'reply-v4');
	c1.close();
	b1.unbind();
	b2.unbind();

	// SO_EXCLUSIVEADDRUSE blocks even SO_REUSEADDR
	const excl = router.bind({ address: '127.0.0.1', port: 9102, exclusiveAddrUse: true });
	assert.throws(() => router.bind({ address: '127.0.0.1', port: 9102, reuseAddr: true }), /EADDRINUSE/);
	excl.unbind();

	// ::1 IPv6 loopback bind/listen/connect/accept
	const b6 = router.bind({ address: '::1', port: 9103 });
	let acceptedV6 = null;
	b6.listen((conn) => {
		acceptedV6 = conn;
	});
	const c6 = router.connect({ address: '::1', port: 9103 });
	assert.ok(c6);
	assert.ok(acceptedV6);
	c6.send(enc.encode('hello-v6'));
	assert.equal(dec.decode(acceptedV6.read(64)), 'hello-v6');
	c6.close();
	b6.unbind();
});

test('STomp loopbackHandler routes mapped hostnames to vibeOS listener and preserves original Host header', async () => {
	const table = new HostsTable();
	table.setEntry('myapp.local', '127.0.0.1', 'vibeos');
	const router = new LoopbackRouter();

	let receivedRawRequest = '';
	const binding = router.bind({ address: '127.0.0.1', port: 8123, reuseAddr: true });
	binding.listen((serverConn) => {
		serverConn.onReadable = () => {
			const chunk = serverConn.read(8192);
			if (!chunk) return;
			receivedRawRequest += dec.decode(chunk);
			if (receivedRawRequest.includes('\r\n\r\n')) {
				const body = 'pong-from-vibeos';
				serverConn.send(
					enc.encode(
						`HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`,
					),
				);
				serverConn.close();
			}
		};
	});

	const handler = router.createStompLoopbackHandler(table);
	const res = await handler({
		url: 'http://myapp.local:8123/health?ok=1',
		method: 'GET',
		headers: { 'X-From': 'stomp-tab' },
	});
	binding.unbind();

	assert.ok(res);
	assert.equal(res.status, 200);
	assert.equal(dec.decode(res.body), 'pong-from-vibeos');
	assert.ok(
		receivedRawRequest.includes('Host: myapp.local:8123\r\n'),
		`Expected preserved Host header, got:\n${receivedRawRequest}`,
	);
	assert.ok(receivedRawRequest.includes('X-From: stomp-tab\r\n'));
	assert.ok(!receivedRawRequest.includes('Host: 127.0.0.1'));
});

test('Win32 ws2_32 bind+listen on 127.0.0.1 and ::1 integrates with sharedLoopbackRouter and STomp loopbackHandler', async () => {
	const kernel = new NtKernel();
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const hle = new Win32HleSubsystem(kernel, mem, imports);

	async function callApi(dll, fn, args = []) {
		const entry = imports.register(dll, fn);
		cpu.esp = (STACK_TOP - 0x400) >>> 0;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.push32(args[i] >>> 0);
		}
		cpu.push32(0x0040_9999);
		await hle.dispatch(cpu, entry.thunkAddr);
		return cpu.eax >>> 0;
	}

	const port = 18945;
	sharedHostsTable.setEntry('win32app.local', '127.0.0.1', 'vibeos');

	try {
		// Create IPv4 TCP socket, set SO_REUSEADDR, bind 127.0.0.1:port, listen
		const srvSock = await callApi('ws2_32.dll', 'socket', [2 /* AF_INET */, 1 /* SOCK_STREAM */, 6 /* IPPROTO_TCP */]);
		assert.notEqual(srvSock, 0xffff_ffff);

		const optValPtr = mem.heapAlloc(4, true);
		mem.writeU32(optValPtr, 1);
		assert.equal(await callApi('ws2_32.dll', 'setsockopt', [srvSock, 0xffff /* SOL_SOCKET */, 0x0004 /* SO_REUSEADDR */, optValPtr, 4]), 0);

		const addrPtr = mem.heapAlloc(16, true);
		mem.writeU16(addrPtr + 0, 2); // AF_INET
		mem.writeU16(addrPtr + 2, ((port & 0xff) << 8) | ((port >>> 8) & 0xff));
		mem.writeU8(addrPtr + 4, 127);
		mem.writeU8(addrPtr + 5, 0);
		mem.writeU8(addrPtr + 6, 0);
		mem.writeU8(addrPtr + 7, 1);
		assert.equal(await callApi('ws2_32.dll', 'bind', [srvSock, addrPtr, 16]), 0);
		assert.equal(await callApi('ws2_32.dll', 'listen', [srvSock, 8]), 0);

		// Kick off STomp tab request to http://win32app.local:18945/hello
		const handler = sharedLoopbackRouter.createStompLoopbackHandler(sharedHostsTable);
		const stompPromise = handler({ url: `http://win32app.local:${port}/hello`, method: 'GET' });

		// Win32 server accepts the STomp tab connection
		const acceptedSock = await callApi('ws2_32.dll', 'accept', [srvSock, 0, 0]);
		assert.notEqual(acceptedSock, 0xffff_ffff);

		const rxBuf = mem.heapAlloc(1024, true);
		const rxLen = await callApi('ws2_32.dll', 'recv', [acceptedSock, rxBuf, 1024, 0]);
		assert.ok(rxLen > 0);
		const rawReq = dec.decode(mem.readBytes(rxBuf, rxLen));
		assert.ok(rawReq.includes(`Host: win32app.local:${port}\r\n`));

		const httpResp = 'HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nwin32ok';
		const txBytes = enc.encode(httpResp);
		const txBuf = mem.heapAlloc(txBytes.byteLength, true);
		mem.writeBytes(txBuf, txBytes);
		assert.equal(await callApi('ws2_32.dll', 'send', [acceptedSock, txBuf, txBytes.byteLength, 0]), txBytes.byteLength);
		assert.equal(await callApi('ws2_32.dll', 'closesocket', [acceptedSock]), 0);

		const stompRes = await stompPromise;
		assert.ok(stompRes);
		assert.equal(stompRes.status, 200);
		assert.equal(dec.decode(stompRes.body), 'win32ok');

		// Verify ::1 STomp loopback request also reaches the Win32 listener via cross-loopback routing
		const stompV6Promise = handler({ url: `http://[::1]:${port}/v6check`, method: 'GET' });
		const acceptedV6 = await callApi('ws2_32.dll', 'accept', [srvSock, 0, 0]);
		assert.notEqual(acceptedV6, 0xffff_ffff);
		const v6RxBuf = mem.heapAlloc(1024, true);
		const v6RxLen = await callApi('ws2_32.dll', 'recv', [acceptedV6, v6RxBuf, 1024, 0]);
		const v6Req = dec.decode(mem.readBytes(v6RxBuf, v6RxLen));
		assert.ok(v6Req.includes(`Host: [::1]:${port}\r\n`));
		const v6Resp = enc.encode('HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nv6ok');
		const v6TxBuf = mem.heapAlloc(v6Resp.byteLength, true);
		mem.writeBytes(v6TxBuf, v6Resp);
		await callApi('ws2_32.dll', 'send', [acceptedV6, v6TxBuf, v6Resp.byteLength, 0]);
		await callApi('ws2_32.dll', 'closesocket', [acceptedV6]);
		const stompV6Res = await stompV6Promise;
		assert.equal(stompV6Res?.status, 200);
		assert.equal(dec.decode(stompV6Res.body), 'v6ok');

		assert.equal(await callApi('ws2_32.dll', 'closesocket', [srvSock]), 0);
	} finally {
		sharedHostsTable.removeEntry('win32app.local', 'vibeos');
	}
});
