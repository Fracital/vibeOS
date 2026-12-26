import assert from 'node:assert/strict';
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
const { HleImportRegistry } = await import('./peLoader.ts');
const {
	Win32AudioEngine,
	CLSID_MMDeviceEnumerator,
} = await import('./audio.ts');
const {
	Win32NetEngine,
	TLS_HANDSHAKE_SLOT_TIMEOUT_MS,
	rewriteWinNetHost,
	WINHTTP_QUERY_STATUS_CODE,
	WINHTTP_QUERY_CONTENT_LENGTH,
	WINHTTP_QUERY_RAW_HEADERS_CRLF,
	WINHTTP_QUERY_FLAG_NUMBER,
	CURLE_OK,
	CURLOPT_URL,
	CURLOPT_WRITEDATA,
	CURLOPT_WRITEFUNCTION,
	CURLOPT_HTTPHEADER,
	CURLOPT_POSTFIELDS,
	CURLOPT_USERAGENT,
	CURLINFO_RESPONSE_CODE,
} = await import('./winNet.ts');

function createHarness(transport) {
	const mem = new GuestMemory(16, 64);
	mem.initTebPeb(0x0040_0000);
	const cpu = new X86Cpu(mem);
	const net = new Win32NetEngine(transport);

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
		const handled = await net.dispatch(dll, fn, cpu, mem, readArg, returnStdcall);
		assert.equal(handled, true, `expected ${dll}!${fn} to be handled`);
		assert.equal(cpu.eip, fakeRet, `${dll}!${fn} did not return to caller`);
		assert.equal(cpu.esp, savedEsp, `${dll}!${fn} stack imbalance (stdcall)`);
		return cpu.eax;
	};

	const callCdecl = async (dll, fn, args = []) => {
		const savedEsp = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.push32(args[i] >>> 0);
		}
		const fakeRet = 0x0040_5678;
		cpu.push32(fakeRet);
		const handled = await net.dispatch(dll, fn, cpu, mem, readArg, returnStdcall);
		assert.equal(handled, true, `expected ${dll}!${fn} to be handled`);
		assert.equal(cpu.eip, fakeRet, `${dll}!${fn} did not return to caller`);
		// cdecl leaves args on stack for caller to clean
		cpu.esp = (cpu.esp + args.length * 4) >>> 0;
		assert.equal(cpu.esp, savedEsp, `${dll}!${fn} stack imbalance (cdecl)`);
		return cpu.eax;
	};

	return { mem, cpu, net, callStdcall, callCdecl };
}

test('WinHTTP full request lifecycle via mock WinNetTransport', async () => {
	const requests = [];
	const payload = new TextEncoder().encode('hello from wisp winhttp!');
	const { mem, callStdcall } = createHarness({
		async fetch(url, init) {
			requests.push({ url, init });
			return {
				status: 200,
				statusText: 'OK',
				headers: {
					'Content-Type': 'text/plain',
					'X-Vibe-Relay': 'wisp',
				},
				body: payload,
			};
		},
	});

	assert.equal(await callStdcall('winhttp.dll', 'WinHttpCheckPlatform', []), 1);

	const agentPtr = mem.allocStaticStringW('vibeOS-WinHTTP/1.0');
	const hSession = await callStdcall('winhttp.dll', 'WinHttpOpen', [agentPtr, 0, 0, 0, 0]);
	assert.notEqual(hSession, 0);

	assert.equal(await callStdcall('winhttp.dll', 'WinHttpSetTimeouts', [hSession, 5000, 5000, 5000, 5000]), 1);

	const hostPtr = mem.allocStaticStringW('api.example.test');
	const hConnect = await callStdcall('winhttp.dll', 'WinHttpConnect', [hSession, hostPtr, 443, 0]);
	assert.notEqual(hConnect, 0);

	const verbPtr = mem.allocStaticStringW('GET');
	const pathPtr = mem.allocStaticStringW('/v1/hello');
	const WINHTTP_FLAG_SECURE = 0x0080_0000;
	const hRequest = await callStdcall('winhttp.dll', 'WinHttpOpenRequest', [
		hConnect,
		verbPtr,
		pathPtr,
		0,
		0,
		0,
		WINHTTP_FLAG_SECURE,
	]);
	assert.notEqual(hRequest, 0);

	const hdrPtr = mem.allocStaticStringW('X-Client: vibeOS\r\n');
	assert.equal(
		await callStdcall('winhttp.dll', 'WinHttpAddRequestHeaders', [hRequest, hdrPtr, 0xffff_ffff, 0x2000_0000]),
		1,
	);

	assert.equal(await callStdcall('winhttp.dll', 'WinHttpSendRequest', [hRequest, 0, 0, 0, 0, 0, 0]), 1);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpReceiveResponse', [hRequest, 0]), 1);

	assert.equal(requests.length, 1);
	assert.equal(requests[0].url, 'https://api.example.test/v1/hello');
	assert.equal(requests[0].init.method, 'GET');
	assert.equal(requests[0].init.headers['User-Agent'], 'vibeOS-WinHTTP/1.0');
	assert.equal(requests[0].init.headers['X-Client'], 'vibeOS');

	// Query status code as DWORD
	const statusOut = mem.heapAlloc(4, true);
	const statusLen = mem.heapAlloc(4, true);
	mem.writeU32(statusLen, 4);
	assert.equal(
		await callStdcall('winhttp.dll', 'WinHttpQueryHeaders', [
			hRequest,
			WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
			0,
			statusOut,
			statusLen,
			0,
		]),
		1,
	);
	assert.equal(mem.readU32(statusOut), 200);

	// Query content length as DWORD
	const clOut = mem.heapAlloc(4, true);
	const clLen = mem.heapAlloc(4, true);
	mem.writeU32(clLen, 4);
	assert.equal(
		await callStdcall('winhttp.dll', 'WinHttpQueryHeaders', [
			hRequest,
			WINHTTP_QUERY_CONTENT_LENGTH | WINHTTP_QUERY_FLAG_NUMBER,
			0,
			clOut,
			clLen,
			0,
		]),
		1,
	);
	assert.equal(mem.readU32(clOut), payload.byteLength);

	// Query raw headers CRLF
	const rawBuf = mem.heapAlloc(512, true);
	const rawLen = mem.heapAlloc(4, true);
	mem.writeU32(rawLen, 512);
	assert.equal(
		await callStdcall('winhttp.dll', 'WinHttpQueryHeaders', [
			hRequest,
			WINHTTP_QUERY_RAW_HEADERS_CRLF,
			0,
			rawBuf,
			rawLen,
			0,
		]),
		1,
	);
	const rawText = mem.readWString(rawBuf);
	assert.ok(rawText.startsWith('HTTP/1.1 200 OK\r\n'));
	assert.ok(rawText.includes('X-Vibe-Relay: wisp\r\n'));

	// Query available data and read in two chunks
	const availPtr = mem.heapAlloc(4, true);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpQueryDataAvailable', [hRequest, availPtr]), 1);
	assert.equal(mem.readU32(availPtr), payload.byteLength);

	const readBuf = mem.heapAlloc(64, true);
	const readCount = mem.heapAlloc(4, true);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpReadData', [hRequest, readBuf, 10, readCount]), 1);
	assert.equal(mem.readU32(readCount), 10);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpReadData', [hRequest, readBuf + 10, 50, readCount]), 1);
	assert.equal(mem.readU32(readCount), payload.byteLength - 10);

	const receivedText = new TextDecoder().decode(mem.readBytes(readBuf, payload.byteLength));
	assert.equal(receivedText, 'hello from wisp winhttp!');

	// Close handles
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpCloseHandle', [hRequest]), 1);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpCloseHandle', [hConnect]), 1);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpCloseHandle', [hSession]), 1);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpCloseHandle', [hSession]), 0);
});

test('WinHTTP WinHttpCrackUrl parses scheme, host, port, and path', async () => {
	const { mem, callStdcall } = createHarness();
	const urlPtr = mem.allocStaticStringW('https://wisp.baby:8443/relay/status?v=2');
	const comp = mem.heapAlloc(60, true);
	const hostBuf = mem.heapAlloc(128, true);
	const pathBuf = mem.heapAlloc(128, true);
	mem.writeU32(comp + 0x00, 60);
	mem.writeU32(comp + 0x10, hostBuf);
	mem.writeU32(comp + 0x14, 64);
	mem.writeU32(comp + 0x2c, pathBuf);
	mem.writeU32(comp + 0x30, 64);

	assert.equal(await callStdcall('winhttp.dll', 'WinHttpCrackUrl', [urlPtr, 0, 0, comp]), 1);
	assert.equal(mem.readU32(comp + 0x0c), 2); // WINHTTP_SCHEME_HTTPS
	assert.equal(mem.readU32(comp + 0x18), 8443);
	assert.equal(mem.readWString(hostBuf), 'wisp.baby');
	assert.equal(mem.readWString(pathBuf), '/relay/status');
});

test('WinINet InternetOpenA -> InternetOpenUrlA -> InternetReadFile -> InternetCloseHandle', async () => {
	const bodyBytes = new TextEncoder().encode('wininet-body-ok');
	const { mem, callStdcall } = createHarness({
		async fetch(url) {
			assert.equal(url, 'http://example.org/file.txt');
			return {
				status: 200,
				statusText: 'OK',
				headers: { 'Content-Type': 'text/plain' },
				body: bodyBytes,
			};
		},
	});

	const flagsPtr = mem.heapAlloc(4, true);
	assert.equal(await callStdcall('wininet.dll', 'InternetGetConnectedState', [flagsPtr, 0]), 1);
	assert.equal(mem.readU32(flagsPtr), 0x02);

	const agentPtr = mem.allocStaticStringA('vibeOS-WinINet/1.0');
	const hInet = await callStdcall('wininet.dll', 'InternetOpenA', [agentPtr, 0, 0, 0, 0]);
	assert.notEqual(hInet, 0);

	const urlPtr = mem.allocStaticStringA('http://example.org/file.txt');
	const hUrl = await callStdcall('wininet.dll', 'InternetOpenUrlA', [hInet, urlPtr, 0, 0, 0, 0]);
	assert.notEqual(hUrl, 0);

	const availPtr = mem.heapAlloc(4, true);
	assert.equal(await callStdcall('wininet.dll', 'InternetQueryDataAvailable', [hUrl, availPtr, 0, 0]), 1);
	assert.equal(mem.readU32(availPtr), bodyBytes.byteLength);

	const outBuf = mem.heapAlloc(64, true);
	const outRead = mem.heapAlloc(4, true);
	assert.equal(await callStdcall('wininet.dll', 'InternetReadFile', [hUrl, outBuf, 64, outRead]), 1);
	assert.equal(mem.readU32(outRead), bodyBytes.byteLength);
	assert.equal(new TextDecoder().decode(mem.readBytes(outBuf, bodyBytes.byteLength)), 'wininet-body-ok');

	assert.equal(await callStdcall('wininet.dll', 'InternetCloseHandle', [hUrl]), 1);
	assert.equal(await callStdcall('wininet.dll', 'InternetCloseHandle', [hInet]), 1);
});

test('Winsock WSAStartup, byte-order helpers, inet_addr/inet_ntoa, gethostname, and HTTP socket bridge', async () => {
	const { mem, callStdcall } = createHarness({
		async fetch(url, init) {
			assert.equal(url, 'http://sock.example.test/ping');
			assert.equal(init.method, 'GET');
			return {
				status: 200,
				statusText: 'OK',
				headers: { 'Content-Type': 'text/plain' },
				body: new TextEncoder().encode('pong'),
			};
		},
	});

	const wsaData = mem.heapAlloc(400, true);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAStartup', [0x0202, wsaData]), 0);
	assert.equal(mem.readU16(wsaData), 0x0202);
	assert.equal(mem.readU16(wsaData + 2), 0x0202);

	assert.equal(await callStdcall('ws2_32.dll', 'htons', [80]), 0x5000);
	assert.equal(await callStdcall('ws2_32.dll', 'ntohs', [0x5000]), 80);
	assert.equal(await callStdcall('ws2_32.dll', 'htonl', [0x1234_5678]), 0x7856_3412);
	assert.equal(await callStdcall('ws2_32.dll', 'ntohl', [0x7856_3412]), 0x1234_5678);

	const ipStrPtr = mem.allocStaticStringA('192.168.1.42');
	const netIp = await callStdcall('ws2_32.dll', 'inet_addr', [ipStrPtr]);
	assert.equal(netIp, ((192 | (168 << 8) | (1 << 16) | (42 << 24)) >>> 0));

	const formattedPtr = await callStdcall('ws2_32.dll', 'inet_ntoa', [netIp]);
	assert.equal(mem.readCString(formattedPtr), '192.168.1.42');

	const hostBuf = mem.heapAlloc(64, true);
	assert.equal(await callStdcall('wsock32.dll', 'gethostname', [hostBuf, 64]), 0);
	assert.equal(mem.readCString(hostBuf), 'vibeos');

	// Resolve host via gethostbyname, connect, send HTTP GET, recv response
	const targetHostPtr = mem.allocStaticStringA('sock.example.test');
	const hostentPtr = await callStdcall('ws2_32.dll', 'gethostbyname', [targetHostPtr]);
	assert.notEqual(hostentPtr, 0);
	const addrListPtr = mem.readU32(hostentPtr + 12);
	const resolvedIp = mem.readU32(mem.readU32(addrListPtr));

	const sock = await callStdcall('ws2_32.dll', 'socket', [2, 1, 6]);
	assert.notEqual(sock, 0xffff_ffff);

	const sockaddr = mem.heapAlloc(16, true);
	mem.writeU16(sockaddr + 0, 2); // AF_INET
	mem.writeU16(sockaddr + 2, 0x5000); // port 80
	mem.writeU32(sockaddr + 4, resolvedIp);
	assert.equal(await callStdcall('ws2_32.dll', 'connect', [sock, sockaddr, 16]), 0);

	const reqText = 'GET /ping HTTP/1.1\r\nHost: sock.example.test\r\n\r\n';
	const reqBuf = mem.allocStaticStringA(reqText);
	assert.equal(await callStdcall('ws2_32.dll', 'send', [sock, reqBuf, reqText.length, 0]), reqText.length);

	const recvBuf = mem.heapAlloc(256, true);
	const n = await callStdcall('ws2_32.dll', 'recv', [sock, recvBuf, 256, 0]);
	assert.ok(n > 0);
	const rawResp = new TextDecoder().decode(mem.readBytes(recvBuf, n));
	assert.ok(rawResp.startsWith('HTTP/1.1 200 OK\r\n'));
	assert.ok(rawResp.endsWith('\r\n\r\npong'));

	assert.equal(await callStdcall('ws2_32.dll', 'closesocket', [sock]), 0);
	assert.equal(await callStdcall('ws2_32.dll', 'WSACleanup', []), 0);
});

test('libcurl.dll curl_easy_init -> curl_easy_setopt -> curl_easy_perform (with guest WRITEFUNCTION) -> curl_easy_getinfo -> curl_easy_cleanup', async () => {
	const seen = [];
	const responseBytes = new TextEncoder().encode('{"ok":true,"via":"wisp"}');
	const { mem, callCdecl } = createHarness({
		async fetch(url, init) {
			seen.push({ url, init });
			return {
				status: 201,
				statusText: 'Created',
				headers: { 'Content-Type': 'application/json' },
				body: responseBytes,
			};
		},
	});

	assert.equal(await callCdecl('libcurl.dll', 'curl_global_init', [3]), CURLE_OK);
	const verPtr = await callCdecl('libcurl.dll', 'curl_version', []);
	assert.ok(mem.readCString(verPtr).includes('libcurl/'));

	const easy = await callCdecl('libcurl-4.dll', 'curl_easy_init', []);
	assert.notEqual(easy, 0);

	// Build curl_slist with custom header
	const h1 = mem.allocStaticStringA('X-Test: curl-wisp');
	let slist = await callCdecl('libcurl.dll', 'curl_slist_append', [0, h1]);
	assert.notEqual(slist, 0);

	// Assemble a tiny x86-32 cdecl WRITEFUNCTION(ptr, size, nmemb, userdata)
	// that copies nmemb bytes from ptr to userdata and returns nmemb.
	const writeFnAddr = mem.virtualAlloc(0, 0x1000);
	const writeFnCode = new Uint8Array([
		0x56, // push esi
		0x57, // push edi
		0x8b, 0x74, 0x24, 0x0c, // mov esi, [esp+12] (ptr)
		0x8b, 0x4c, 0x24, 0x14, // mov ecx, [esp+20] (nmemb)
		0x8b, 0x7c, 0x24, 0x18, // mov edi, [esp+24] (userdata)
		0x89, 0xc8, // mov eax, ecx
		0xfc, // cld
		0xf3, 0xa4, // rep movsb
		0x5f, // pop edi
		0x5e, // pop esi
		0xc3, // ret
	]);
	mem.writeBytes(writeFnAddr, writeFnCode);

	const userBuf = mem.heapAlloc(128, true);
	const urlPtr = mem.allocStaticStringA('https://curl.example.test/submit');
	const uaPtr = mem.allocStaticStringA('vibeOS-curl/1.0');
	const postPtr = mem.allocStaticStringA('name=vida');

	assert.equal(await callCdecl('libcurl.dll', 'curl_easy_setopt', [easy, CURLOPT_URL, urlPtr]), CURLE_OK);
	assert.equal(await callCdecl('libcurl.dll', 'curl_easy_setopt', [easy, CURLOPT_USERAGENT, uaPtr]), CURLE_OK);
	assert.equal(await callCdecl('libcurl.dll', 'curl_easy_setopt', [easy, CURLOPT_HTTPHEADER, slist]), CURLE_OK);
	assert.equal(await callCdecl('libcurl.dll', 'curl_easy_setopt', [easy, CURLOPT_POSTFIELDS, postPtr]), CURLE_OK);
	assert.equal(await callCdecl('libcurl.dll', 'curl_easy_setopt', [easy, CURLOPT_WRITEFUNCTION, writeFnAddr]), CURLE_OK);
	assert.equal(await callCdecl('libcurl.dll', 'curl_easy_setopt', [easy, CURLOPT_WRITEDATA, userBuf]), CURLE_OK);

	assert.equal(await callCdecl('libcurl.dll', 'curl_easy_perform', [easy]), CURLE_OK);

	assert.equal(seen.length, 1);
	assert.equal(seen[0].url, 'https://curl.example.test/submit');
	assert.equal(seen[0].init.method, 'POST');
	assert.equal(seen[0].init.headers['X-Test'], 'curl-wisp');
	assert.equal(seen[0].init.headers['User-Agent'], 'vibeOS-curl/1.0');
	assert.equal(new TextDecoder().decode(seen[0].init.body), 'name=vida');

	// Verify guest WRITEFUNCTION copied response into userBuf
	const received = new TextDecoder().decode(mem.readBytes(userBuf, responseBytes.byteLength));
	assert.equal(received, '{"ok":true,"via":"wisp"}');

	// Verify curl_easy_getinfo(CURLINFO_RESPONSE_CODE)
	const codeOut = mem.heapAlloc(4, true);
	assert.equal(await callCdecl('libcurl.dll', 'curl_easy_getinfo', [easy, CURLINFO_RESPONSE_CODE, codeOut]), CURLE_OK);
	assert.equal(mem.readU32(codeOut), 201);

	await callCdecl('libcurl.dll', 'curl_slist_free_all', [slist]);
	await callCdecl('libcurl.dll', 'curl_easy_cleanup', [easy]);
	await callCdecl('libcurl.dll', 'curl_global_cleanup', []);
});

test('WinHTTP options, proxy config, and WinHttpCreateUrl', async () => {
	const { mem, callStdcall } = createHarness();
	const agentPtr = mem.allocStaticStringW('vibeOS/1.0');
	const hSession = await callStdcall('winhttp.dll', 'WinHttpOpen', [agentPtr, 0, 0, 0, 0]);
	assert.notEqual(hSession, 0);

	// Set and query option
	const optIn = mem.heapAlloc(4, true);
	mem.writeU32(optIn, 0x0000_0800);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpSetOption', [hSession, 84, optIn, 4]), 1);
	const optOut = mem.heapAlloc(4, true);
	const optLen = mem.heapAlloc(4, true);
	mem.writeU32(optLen, 4);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpQueryOption', [hSession, 84, optOut, optLen]), 1);
	assert.equal(mem.readU32(optOut), 0x0000_0800);

	// Proxy config helpers
	const ieCfg = mem.heapAlloc(16, true);
	mem.writeU32(ieCfg, 1);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpGetIEProxyConfigForCurrentUser', [ieCfg]), 1);
	assert.equal(mem.readU32(ieCfg), 0);

	const proxyInfo = mem.heapAlloc(12, true);
	const urlW = mem.allocStaticStringW('https://example.com/');
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpGetProxyForUrl', [hSession, urlW, 0, proxyInfo]), 1);
	assert.equal(mem.readU32(proxyInfo), 1); // WINHTTP_ACCESS_TYPE_NO_PROXY

	// WinHttpCreateUrl
	const comp = mem.heapAlloc(60, true);
	const hostW = mem.allocStaticStringW('wisp.baby');
	const pathW = mem.allocStaticStringW('/api/v2');
	const extraW = mem.allocStaticStringW('?ok=1');
	mem.writeU32(comp + 0x00, 60);
	mem.writeU32(comp + 0x0c, 2); // HTTPS
	mem.writeU32(comp + 0x10, hostW);
	mem.writeU32(comp + 0x14, 9);
	mem.writeU32(comp + 0x18, 8443);
	mem.writeU32(comp + 0x2c, pathW);
	mem.writeU32(comp + 0x30, 7);
	mem.writeU32(comp + 0x34, extraW);
	mem.writeU32(comp + 0x38, 5);

	const outUrl = mem.heapAlloc(256, true);
	const outLen = mem.heapAlloc(4, true);
	mem.writeU32(outLen, 128);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpCreateUrl', [comp, 0, outUrl, outLen]), 1);
	assert.equal(mem.readWString(outUrl), 'https://wisp.baby:8443/api/v2?ok=1');
});

test('WinINet options and InternetAttemptConnect', async () => {
	const { mem, callStdcall } = createHarness();
	assert.equal(await callStdcall('wininet.dll', 'InternetAttemptConnect', [0]), 0);

	const agentPtr = mem.allocStaticStringW('vibeOS-INet/1.0');
	const hInet = await callStdcall('wininet.dll', 'InternetOpenW', [agentPtr, 0, 0, 0, 0]);
	assert.notEqual(hInet, 0);

	const inBuf = mem.heapAlloc(4, true);
	mem.writeU32(inBuf, 15000);
	assert.equal(await callStdcall('wininet.dll', 'InternetSetOptionW', [hInet, 2, inBuf, 4]), 1);

	const outBuf = mem.heapAlloc(4, true);
	const outLen = mem.heapAlloc(4, true);
	mem.writeU32(outLen, 4);
	assert.equal(await callStdcall('wininet.dll', 'InternetQueryOptionW', [hInet, 2, outBuf, outLen]), 1);
	assert.equal(mem.readU32(outBuf), 15000);
	assert.equal(await callStdcall('wininet.dll', 'InternetCloseHandle', [hInet]), 1);
});

test('Winsock extended APIs: inet_pton/ntop, GetAddrInfoW, WSAPoll, WSA events, WSAIoctl, peer/sockname, string/addr, overlapped', async () => {
	const { mem, callStdcall } = createHarness({
		async fetch() {
			return { status: 200, statusText: 'OK', headers: {}, body: new Uint8Array(0) };
		},
	});
	const wsaData = mem.heapAlloc(400, true);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAStartup', [0x0202, wsaData]), 0);

	// inet_pton / inet_ntop IPv4 & IPv6
	const v4Bin = mem.heapAlloc(4, true);
	const v4Str = mem.allocStaticStringA('10.20.30.40');
	assert.equal(await callStdcall('ws2_32.dll', 'inet_pton', [2, v4Str, v4Bin]), 1);
	const v4Out = mem.heapAlloc(32, true);
	assert.equal(await callStdcall('ws2_32.dll', 'inet_ntop', [2, v4Bin, v4Out, 32]), v4Out);
	assert.equal(mem.readCString(v4Out), '10.20.30.40');

	const v6Bin = mem.heapAlloc(16, true);
	const v6StrW = mem.allocStaticStringW('2001:db8::1');
	assert.equal(await callStdcall('ws2_32.dll', 'InetPtonW', [23, v6StrW, v6Bin]), 1);
	const v6OutW = mem.heapAlloc(128, true);
	assert.equal(await callStdcall('ws2_32.dll', 'InetNtopW', [23, v6Bin, v6OutW, 64]), v6OutW);
	assert.equal(mem.readWString(v6OutW), '2001:db8::1');

	// WSAStringToAddressW & WSAAddressToStringW
	const saBuf = mem.heapAlloc(32, true);
	const saLen = mem.heapAlloc(4, true);
	mem.writeU32(saLen, 32);
	const addrInW = mem.allocStaticStringW('192.168.10.5:8080');
	assert.equal(await callStdcall('ws2_32.dll', 'WSAStringToAddressW', [addrInW, 2, 0, saBuf, saLen]), 0);
	assert.equal(mem.readU32(saLen), 16);

	const addrOutW = mem.heapAlloc(128, true);
	const addrOutLen = mem.heapAlloc(4, true);
	mem.writeU32(addrOutLen, 64);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAAddressToStringW', [saBuf, 16, 0, addrOutW, addrOutLen]), 0);
	assert.equal(mem.readWString(addrOutW), '192.168.10.5:8080');

	// GetAddrInfoW / FreeAddrInfoW
	const hostW = mem.allocStaticStringW('api.vibeos.test');
	const svcW = mem.allocStaticStringW('https');
	const resPtr = mem.heapAlloc(4, true);
	assert.equal(await callStdcall('ws2_32.dll', 'GetAddrInfoW', [hostW, svcW, 0, resPtr]), 0);
	const aiAddr = mem.readU32(resPtr);
	assert.notEqual(aiAddr, 0);
	assert.equal(mem.readU32(aiAddr + 4), 2); // AF_INET
	assert.equal(mem.readWString(mem.readU32(aiAddr + 0x14)), 'api.vibeos.test');
	assert.equal(await callStdcall('ws2_32.dll', 'FreeAddrInfoW', [aiAddr]), 0);

	// Socket + connect + getpeername + getsockname + WSAPoll + WSA events + WSAIoctl + WSAGetOverlappedResult + shutdown
	const sock = await callStdcall('ws2_32.dll', 'socket', [2, 1, 6]);
	assert.equal(await callStdcall('ws2_32.dll', 'connect', [sock, saBuf, 16]), 0);

	const peerBuf = mem.heapAlloc(16, true);
	const peerLen = mem.heapAlloc(4, true);
	mem.writeU32(peerLen, 16);
	assert.equal(await callStdcall('ws2_32.dll', 'getpeername', [sock, peerBuf, peerLen]), 0);
	assert.equal(mem.readU16(peerBuf), 2);
	assert.equal(mem.readU16(peerBuf + 2), mem.readU16(saBuf + 2));

	const localBuf = mem.heapAlloc(16, true);
	const localLen = mem.heapAlloc(4, true);
	mem.writeU32(localLen, 16);
	assert.equal(await callStdcall('ws2_32.dll', 'getsockname', [sock, localBuf, localLen]), 0);
	assert.equal(mem.readU16(localBuf), 2);

	// WSAPoll
	const pollFd = mem.heapAlloc(8, true);
	mem.writeU32(pollFd + 0, sock);
	mem.writeU16(pollFd + 4, 0x0010); // POLLWRNORM
	assert.equal(await callStdcall('ws2_32.dll', 'WSAPoll', [pollFd, 1, 0]), 1);
	assert.equal(mem.readU16(pollFd + 6) & 0x0010, 0x0010);

	// WSAEvent lifecycle
	const hEv = await callStdcall('ws2_32.dll', 'WSACreateEvent', []);
	assert.notEqual(hEv, 0);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAEventSelect', [sock, hEv, 0x13]), 0);
	const evArr = mem.heapAlloc(4, true);
	mem.writeU32(evArr, hEv);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAWaitForMultipleEvents', [1, evArr, 0, 0, 0]), 0);
	const netEvs = mem.heapAlloc(44, true);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAEnumNetworkEvents', [sock, hEv, netEvs]), 0);
	assert.notEqual(mem.readU32(netEvs) & 0x0002, 0); // FD_WRITE
	assert.equal(await callStdcall('ws2_32.dll', 'WSACloseEvent', [hEv]), 1);

	// WSAIoctl FIONREAD & WSAGetOverlappedResult & shutdown
	const outRead = mem.heapAlloc(4, true);
	const bytesRet = mem.heapAlloc(4, true);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAIoctl', [sock, 0x4004_667f, 0, 0, outRead, 4, bytesRet, 0, 0]), 0);
	assert.equal(mem.readU32(bytesRet), 4);

	const ov = mem.heapAlloc(20, true);
	mem.writeU32(ov + 4, 42);
	const xfer = mem.heapAlloc(4, true);
	const ovFlags = mem.heapAlloc(4, true);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAGetOverlappedResult', [sock, ov, xfer, 0, ovFlags]), 1);
	assert.equal(mem.readU32(xfer), 42);

	assert.equal(await callStdcall('ws2_32.dll', 'shutdown', [sock, 2]), 0);
	assert.equal(await callStdcall('ws2_32.dll', 'closesocket', [sock]), 0);
	assert.equal(await callStdcall('ws2_32.dll', 'WSACleanup', []), 0);
});

test('dnsapi.dll DnsQuery_A/W/UTF8, DnsRecordListFree, DnsFree, and DnsValidateName_W', async () => {
	const { mem, callStdcall } = createHarness();
	const goodW = mem.allocStaticStringW('sub.example.com');
	const badW = mem.allocStaticStringW('bad host name!');
	assert.equal(await callStdcall('dnsapi.dll', 'DnsValidateName_W', [goodW, 0]), 0);
	assert.notEqual(await callStdcall('dnsapi.dll', 'DnsValidateName_W', [badW, 0]), 0);

	// DnsQuery_A for DNS_TYPE_A (1)
	const hostA = mem.allocStaticStringA('dns.vibeos.test');
	const resPtr = mem.heapAlloc(4, true);
	assert.equal(await callStdcall('dnsapi.dll', 'DnsQuery_A', [hostA, 1, 0, 0, resPtr, 0]), 0);
	const recA = mem.readU32(resPtr);
	assert.notEqual(recA, 0);
	assert.equal(mem.readU16(recA + 8), 1);
	assert.equal(mem.readCString(mem.readU32(recA + 4)), 'dns.vibeos.test');
	assert.equal(await callStdcall('dnsapi.dll', 'DnsRecordListFree', [recA, 1]), 0);

	// DnsQuery_W for DNS_TYPE_AAAA (28)
	const hostW = mem.allocStaticStringW('localhost');
	assert.equal(await callStdcall('dnsapi.dll', 'DnsQuery_W', [hostW, 28, 0, 0, resPtr, 0]), 0);
	const recW = mem.readU32(resPtr);
	assert.notEqual(recW, 0);
	assert.equal(mem.readU16(recW + 8), 28);
	assert.equal(mem.readU8(recW + 0x18 + 15), 1); // ::1
	assert.equal(await callStdcall('dnsapi.dll', 'DnsFree', [recW, 1]), 0);

	// DnsQuery_UTF8
	const hostU8 = mem.allocStaticStringA('utf8.vibeos.test');
	assert.equal(await callStdcall('dnsapi.dll', 'DnsQuery_UTF8', [hostU8, 1, 0, 0, resPtr, 0]), 0);
	const recU8 = mem.readU32(resPtr);
	assert.notEqual(recU8, 0);
	assert.equal(await callStdcall('dnsapi.dll', 'DnsRecordListFree', [recU8, 1]), 0);
});

test('iphlpapi.dll adapter, routing, TCP/UDP table, notify, and LUID conversion APIs', async () => {
	const { mem, callStdcall } = createHarness();

	// GetAdaptersAddresses two-step sizing
	const sizePtr = mem.heapAlloc(4, true);
	mem.writeU32(sizePtr, 0);
	assert.equal(await callStdcall('iphlpapi.dll', 'GetAdaptersAddresses', [0, 0, 0, 0, sizePtr]), 111); // ERROR_BUFFER_OVERFLOW
	const reqSize = mem.readU32(sizePtr);
	assert.ok(reqSize >= 376);
	const aaBuf = mem.heapAlloc(reqSize, true);
	assert.equal(await callStdcall('iphlpapi.dll', 'GetAdaptersAddresses', [0, 0, 0, aaBuf, sizePtr]), 0);
	assert.equal(mem.readU32(aaBuf + 4), 1); // IfIndex
	assert.equal(mem.readWString(mem.readU32(aaBuf + 0x28)), 'vibeOS Ethernet');

	// GetAdaptersInfo
	const aiSize = mem.heapAlloc(4, true);
	mem.writeU32(aiSize, 640);
	const aiBuf = mem.heapAlloc(640, true);
	assert.equal(await callStdcall('iphlpapi.dll', 'GetAdaptersInfo', [aiBuf, aiSize]), 0);
	assert.equal(mem.readCString(aiBuf + 0x1b0), '10.0.2.15');

	// GetBestRoute / GetBestInterface / GetBestInterfaceEx / GetIpForwardTable
	const routeRow = mem.heapAlloc(56, true);
	assert.equal(await callStdcall('iphlpapi.dll', 'GetBestRoute', [0x01010101, 0, routeRow]), 0);
	assert.equal(mem.readU32(routeRow + 0x10), 1);

	const bestIf = mem.heapAlloc(4, true);
	assert.equal(await callStdcall('iphlpapi.dll', 'GetBestInterface', [0x01010101, bestIf]), 0);
	assert.equal(mem.readU32(bestIf), 1);
	assert.equal(await callStdcall('iphlpapi.dll', 'GetBestInterfaceEx', [0, bestIf]), 0);
	assert.equal(mem.readU32(bestIf), 1);

	const fwdSize = mem.heapAlloc(4, true);
	mem.writeU32(fwdSize, 128);
	const fwdBuf = mem.heapAlloc(128, true);
	assert.equal(await callStdcall('iphlpapi.dll', 'GetIpForwardTable', [fwdBuf, fwdSize, 1]), 0);
	assert.equal(mem.readU32(fwdBuf), 1);

	// GetTcpTable & GetUdpTable
	const tblSize = mem.heapAlloc(4, true);
	mem.writeU32(tblSize, 256);
	const tblBuf = mem.heapAlloc(256, true);
	assert.equal(await callStdcall('iphlpapi.dll', 'GetTcpTable', [tblBuf, tblSize, 1]), 0);
	assert.equal(await callStdcall('iphlpapi.dll', 'GetUdpTable', [tblBuf, tblSize, 1]), 0);

	// NotifyAddrChange & CancelIPChangeNotify
	const hNotify = mem.heapAlloc(4, true);
	const ov = mem.heapAlloc(20, true);
	assert.equal(await callStdcall('iphlpapi.dll', 'NotifyAddrChange', [hNotify, ov]), 997); // ERROR_IO_PENDING
	assert.notEqual(mem.readU32(hNotify), 0);
	assert.equal(await callStdcall('iphlpapi.dll', 'CancelIPChangeNotify', [ov]), 1);

	// ConvertInterfaceNameToLuidW & ConvertInterfaceLuidToNameW
	const luidBuf = mem.heapAlloc(8, true);
	const nameInW = mem.allocStaticStringW('ethernet_3');
	assert.equal(await callStdcall('iphlpapi.dll', 'ConvertInterfaceNameToLuidW', [nameInW, luidBuf]), 0);
	const nameOutW = mem.heapAlloc(64, true);
	assert.equal(await callStdcall('iphlpapi.dll', 'ConvertInterfaceLuidToNameW', [luidBuf, nameOutW, 32]), 0);
	assert.equal(mem.readWString(nameOutW), 'ethernet_3');
});

test('Audio engine: avrt.dll, dsound.dll GetDeviceID/DS8, and WASAPI mmdevapi.dll COM chain', async () => {
	const mem = new GuestMemory(16, 64);
	mem.initTebPeb(0x0040_0000);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const played = [];
	const audio = new Win32AudioEngine(mem, imports, {
		onAudioPlay(pcm, sampleRate, channels) {
			played.push({ len: pcm.length, sampleRate, channels });
		},
	});

	const callAudio = (dll, fn, args = []) => {
		const savedEsp = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) cpu.push32(args[i] >>> 0);
		const fakeRet = 0x0040_9999;
		cpu.push32(fakeRet);
		let handled = false;
		if (dll === 'avrt.dll') handled = audio.dispatchAvrt(cpu, fn);
		else if (dll === 'dsound.dll') handled = audio.dispatchDsound(cpu, fn);
		else if (dll === 'mmdevapi.dll') handled = audio.dispatchMmdevapi(cpu, fn);
		assert.equal(handled, true, `expected ${dll}!${fn} handled`);
		assert.equal(cpu.eip, fakeRet);
		assert.equal(cpu.esp, savedEsp);
		return cpu.eax;
	};

	// avrt.dll
	const taskW = mem.allocStaticStringW('Pro Audio');
	const taskIdx = mem.heapAlloc(4, true);
	const hAvrt = callAudio('avrt.dll', 'AvSetMmThreadCharacteristicsW', [taskW, taskIdx]);
	assert.notEqual(hAvrt, 0);
	assert.equal(callAudio('avrt.dll', 'AvSetMmThreadPriority', [hAvrt, 2]), 1);
	assert.equal(callAudio('avrt.dll', 'AvRevertMmThreadCharacteristics', [hAvrt]), 1);

	// dsound.dll GetDeviceID
	const guidOut = mem.heapAlloc(16, true);
	assert.equal(callAudio('dsound.dll', 'GetDeviceID', [0, guidOut]), 0);
	assert.notEqual(mem.readU32(guidOut), 0);

	// WASAPI mmdevapi.dll COM pipeline
	assert.equal(CLSID_MMDeviceEnumerator, 'bcde0395-e52f-467c-8e3d-c4579291692e');
	const pEnum = audio.createMMDeviceEnumerator();
	const ppDev = mem.heapAlloc(4, true);
	assert.equal(callAudio('mmdevapi.dll', 'IMMDeviceEnumerator::GetDefaultAudioEndpoint', [pEnum, 0, 0, ppDev]), 0);
	const pDev = mem.readU32(ppDev);
	assert.notEqual(pDev, 0);

	const ppClient = mem.heapAlloc(4, true);
	assert.equal(callAudio('mmdevapi.dll', 'IMMDevice::Activate', [pDev, 0, 1, 0, ppClient]), 0);
	const pClient = mem.readU32(ppClient);
	assert.notEqual(pClient, 0);

	const ppMixFmt = mem.heapAlloc(4, true);
	assert.equal(callAudio('mmdevapi.dll', 'IAudioClient::GetMixFormat', [pClient, ppMixFmt]), 0);
	const pMixFmt = mem.readU32(ppMixFmt);
	assert.equal(mem.readU32(pMixFmt + 4), 48000);

	assert.equal(callAudio('mmdevapi.dll', 'IAudioClient::Initialize', [pClient, 0, 0, 100000, 0, 0, 0, pMixFmt, 0]), 0);
	assert.equal(callAudio('mmdevapi.dll', 'IAudioClient::Start', [pClient]), 0);

	const ppRender = mem.heapAlloc(4, true);
	assert.equal(callAudio('mmdevapi.dll', 'IAudioClient::GetService', [pClient, 0, ppRender]), 0);
	const pRender = mem.readU32(ppRender);
	assert.notEqual(pRender, 0);

	const ppData = mem.heapAlloc(4, true);
	assert.equal(callAudio('mmdevapi.dll', 'IAudioRenderClient::GetBuffer', [pRender, 4, ppData]), 0);
	assert.notEqual(mem.readU32(ppData), 0);
	assert.equal(callAudio('mmdevapi.dll', 'IAudioRenderClient::ReleaseBuffer', [pRender, 4, 0]), 0);
	assert.equal(played.length, 1);
	assert.equal(played[0].sampleRate, 48000);
	assert.equal(played[0].channels, 2);
	assert.equal(played[0].len, 8);
});

test('Winsock TCP and UDP sockets ride Wisp streams with the host name in CONNECT', async () => {
	const { WispMux } = await import('./wispStream.ts');
	const sent = [];
	let ws = null;
	const mux = new WispMux((url) => {
		ws = {
			url,
			binaryType: '',
			readyState: 1,
			onopen: null,
			onmessage: null,
			onclose: null,
			onerror: null,
			send(d) { sent.push(new Uint8Array(d)); },
			close() {},
		};
		return ws;
	}, 'wss://relay.test/');
	const reply = (type, id, payload) => {
		const p = new Uint8Array(5 + payload.length);
		p[0] = type;
		new DataView(p.buffer).setUint32(1, id, true);
		p.set(payload, 5);
		ws.onmessage({ data: p.buffer });
	};
	const { mem, callStdcall } = createHarness({
		async fetch() { throw new Error('the HTTP bridge must not run'); },
		openStream: (h, p, k) => mux.openStream(h, p, k),
	});

	const hostent = await callStdcall('ws2_32.dll', 'gethostbyname', [mem.allocStaticStringA('echo.example.test')]);
	const ip = mem.readU32(mem.readU32(mem.readU32(hostent + 12)));
	const sock = await callStdcall('ws2_32.dll', 'socket', [2, 1, 6]);
	const sa = mem.heapAlloc(16, true);
	mem.writeU16(sa, 2);
	mem.writeU16(sa + 2, 0x1e00); // port 30
	mem.writeU32(sa + 4, ip);
	assert.equal(await callStdcall('ws2_32.dll', 'connect', [sock, sa, 16]), 0);
	assert.equal(sent[0][0], 0x01);
	assert.equal(sent[0][5], 0x01);
	assert.equal(new DataView(sent[0].buffer).getUint16(6, true), 30);
	assert.equal(new TextDecoder().decode(sent[0].subarray(8)), 'echo.example.test');
	const id = new DataView(sent[0].buffer).getUint32(1, true);

	const msg = mem.allocStaticStringA('hello');
	assert.equal(await callStdcall('ws2_32.dll', 'send', [sock, msg, 5, 0]), 5);
	assert.equal(sent[1][0], 0x02);
	assert.equal(new TextDecoder().decode(sent[1].subarray(5)), 'hello');

	const buf = mem.heapAlloc(64, true);
	// a blocking recv waits for the relay
	const pending = callStdcall('ws2_32.dll', 'recv', [sock, buf, 64, 0]);
	setTimeout(() => reply(0x02, id, new TextEncoder().encode('world')), 5);
	assert.equal(await pending, 5);
	assert.equal(new TextDecoder().decode(mem.readBytes(buf, 5)), 'world');

	reply(0x04, id, new Uint8Array([0x02]));
	assert.equal(await callStdcall('ws2_32.dll', 'recv', [sock, buf, 64, 0]), 0);
	assert.equal(await callStdcall('ws2_32.dll', 'closesocket', [sock]), 0);

	// a refused CONNECT (Wisp close 0x44) is WSAECONNREFUSED on recv
	const sock2 = await callStdcall('ws2_32.dll', 'socket', [2, 1, 6]);
	await callStdcall('ws2_32.dll', 'connect', [sock2, sa, 16]);
	const id2 = new DataView(sent[sent.length - 1].buffer).getUint32(1, true);
	reply(0x04, id2, new Uint8Array([0x44]));
	assert.equal(await callStdcall('ws2_32.dll', 'recv', [sock2, buf, 64, 0]), 0xffff_ffff);
	assert.equal(await callStdcall('ws2_32.dll', 'WSAGetLastError', []), 10061);

	// UDP: sendto opens a Wisp UDP stream, recvfrom returns the datagram and its source
	const udp = await callStdcall('ws2_32.dll', 'socket', [2, 2, 17]);
	mem.writeU16(sa + 2, 0x3500); // port 53
	assert.equal(await callStdcall('ws2_32.dll', 'sendto', [udp, msg, 5, 0, sa, 16]), 5);
	const connectPkt = sent.find((p) => p[0] === 0x01 && p[5] === 0x02);
	assert.ok(connectPkt);
	const uid = new DataView(connectPkt.buffer).getUint32(1, true);
	reply(0x02, uid, new Uint8Array([1, 2, 3]));
	const from = mem.heapAlloc(16, true);
	const fromLen = mem.heapAlloc(4, true);
	mem.writeU32(fromLen, 16);
	assert.equal(await callStdcall('ws2_32.dll', 'recvfrom', [udp, buf, 64, 0, from, fromLen]), 3);
	assert.equal(mem.readU16(from + 2), 0x3500);
	assert.equal(mem.readU32(from + 4), ip);

	const stats = mux.stats();
	assert.equal(stats.streamsTotal, 3);
	assert.ok(stats.bytesIn >= 8 && stats.bytesOut >= 10);
});

test('WinHTTP async session reports each completion to the status callback with its context', async () => {
	const { mem, callStdcall } = createHarness({
		async fetch() {
			return { status: 200, statusText: 'OK', headers: { 'Content-Type': 'text/plain' }, body: new TextEncoder().encode('async body') };
		},
	});
	// callback(hInternet, context, status, info, infoLen): log[count++] = status; ctxSeen = context; ret 20
	const counter = mem.heapAlloc(4, true);
	const log = mem.heapAlloc(64, true);
	const ctxSeen = mem.heapAlloc(4, true);
	const code = mem.heapAlloc(64, true);
	const le = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24];
	mem.writeBytes(code, new Uint8Array([
		0xa1, ...le(counter), // mov eax, [counter]
		0x8b, 0x4c, 0x24, 0x0c, // mov ecx, [esp+12]
		0x89, 0x0c, 0x85, ...le(log), // mov [log+eax*4], ecx
		0x8b, 0x4c, 0x24, 0x08, // mov ecx, [esp+8]
		0x89, 0x0d, ...le(ctxSeen), // mov [ctxSeen], ecx
		0xff, 0x05, ...le(counter), // inc dword [counter]
		0xc2, 0x14, 0x00, // ret 20
	]));
	const WINHTTP_FLAG_ASYNC = 0x1000_0000;
	const hSession = await callStdcall('winhttp.dll', 'WinHttpOpen', [mem.allocStaticStringW('ua'), 0, 0, 0, WINHTTP_FLAG_ASYNC]);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpSetStatusCallback', [hSession, code, 0xffff_ffff, 0]), 0);
	const hConnect = await callStdcall('winhttp.dll', 'WinHttpConnect', [hSession, mem.allocStaticStringW('async.test'), 443, 0]);
	const hRequest = await callStdcall('winhttp.dll', 'WinHttpOpenRequest', [hConnect, mem.allocStaticStringW('GET'), mem.allocStaticStringW('/'), 0, 0, 0, 0x0080_0000]);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpSendRequest', [hRequest, 0, 0, 0, 0, 0, 0xc0ffee]), 1);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpReceiveResponse', [hRequest, 0]), 1);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpQueryDataAvailable', [hRequest, 0]), 1);
	const buf = mem.heapAlloc(64, true);
	const got = mem.heapAlloc(4, true);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpReadData', [hRequest, buf, 64, got]), 1);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpCloseHandle', [hRequest]), 1);
	const n = mem.readU32(counter);
	const statuses = [];
	for (let i = 0; i < n; i++) statuses.push(mem.readU32(log + i * 4));
	assert.deepEqual(statuses, [0x0040_0000, 0x0002_0000, 0x0004_0000, 0x0008_0000, 0x0000_0800]);
	assert.equal(mem.readU32(ctxSeen), 0xc0ffee);
	assert.equal(new TextDecoder().decode(mem.readBytes(buf, mem.readU32(got))), 'async body');
	// a synchronous session never calls back
	const sync = await callStdcall('winhttp.dll', 'WinHttpOpen', [mem.allocStaticStringW('ua'), 0, 0, 0, 0]);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpSetStatusCallback', [sync, code, 0xffff_ffff, 0]), 0);
	const c2 = await callStdcall('winhttp.dll', 'WinHttpConnect', [sync, mem.allocStaticStringW('async.test'), 80, 0]);
	const r2 = await callStdcall('winhttp.dll', 'WinHttpOpenRequest', [c2, mem.allocStaticStringW('GET'), mem.allocStaticStringW('/'), 0, 0, 0, 0]);
	assert.equal(await callStdcall('winhttp.dll', 'WinHttpSendRequest', [r2, 0, 0, 0, 0, 0, 0]), 1);
	assert.equal(mem.readU32(counter), n);
});

test('TLS handshake slot timeout matches edge 120 s handshake_timeout_ms', () => {
	assert.equal(TLS_HANDSHAKE_SLOT_TIMEOUT_MS, 120_000);
});

test('HTTP socket bridge strips stale framing headers and emits exact decoded Content-Length', async () => {
	const decoded = new TextEncoder().encode('{"data":[{"id":1818,"name":"Baseplate"}]}');
	const { mem, callStdcall } = createHarness({
		async fetch(url) {
			assert.equal(url, 'http://roblox.int.eli.gift/v1/gametemplates?limit=5');
			return {
				status: 200,
				statusText: 'OK',
				headers: {
					'Content-Type': 'application/json; charset=utf-8',
					'Transfer-Encoding': 'chunked',
					'Content-Encoding': 'gzip',
					'Content-Length': '12',
				},
				body: decoded,
			};
		},
	});
	assert.equal(rewriteWinNetHost('develop.roblox.int.eli.gift'), 'roblox.int.eli.gift');
	assert.equal(rewriteWinNetHost('thumbnails.roblox.int.eli.gift'), 'roblox.int.eli.gift');
	assert.equal(rewriteWinNetHost('develop.roblox.in.net'), 'roblox.int.eli.gift');
	assert.equal(rewriteWinNetHost('thumbnails.roblox.in.net'), 'roblox.int.eli.gift');

	const sock = await callStdcall('ws2_32.dll', 'socket', [2, 1, 6]);
	const sin = mem.heapAlloc(16, true);
	mem.writeU16(sin, 2);
	mem.writeU16(sin + 2, await callStdcall('ws2_32.dll', 'htons', [80]));
	const ip = await callStdcall('ws2_32.dll', 'inet_addr', [mem.allocStaticStringA('127.0.0.1')]);
	mem.writeU32(sin + 4, ip);
	assert.equal(await callStdcall('ws2_32.dll', 'connect', [sock, sin, 16]), 0);

	const reqText = 'GET /v1/gametemplates?limit=5 HTTP/1.1\r\nHost: develop.roblox.int.eli.gift\r\nConnection: close\r\n\r\n';
	const reqBytes = new TextEncoder().encode(reqText);
	const reqPtr = mem.heapAlloc(reqBytes.byteLength, true);
	mem.writeBytes(reqPtr, reqBytes);
	assert.equal(await callStdcall('ws2_32.dll', 'send', [sock, reqPtr, reqBytes.byteLength, 0]), reqBytes.byteLength);

	const rxPtr = mem.heapAlloc(1024, true);
	const got = await callStdcall('ws2_32.dll', 'recv', [sock, rxPtr, 1024, 0]);
	const rawResp = new TextDecoder().decode(mem.readBytes(rxPtr, got));
	assert.match(rawResp, /^HTTP\/1\.1 200 OK\r\n/);
	assert.doesNotMatch(rawResp, /transfer-encoding:/i);
	assert.doesNotMatch(rawResp, /content-encoding:/i);
	assert.match(rawResp, new RegExp(`Content-Length: ${decoded.byteLength}\\r\\n`));
	assert.ok(rawResp.endsWith(new TextDecoder().decode(decoded)));
	assert.equal(await callStdcall('ws2_32.dll', 'closesocket', [sock]), 0);
});
