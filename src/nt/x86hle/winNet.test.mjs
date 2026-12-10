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
const {
	Win32NetEngine,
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
