import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
			const clean = specifier.split('?')[0];
			const dir = path.dirname(new URL(context.parentURL).pathname);
			if (!/\.[a-z0-9]+$/i.test(clean)) {
				const base = path.resolve(dir, clean);
				if (fs.existsSync(base + '.ts')) return next(clean + '.ts', context);
				if (fs.existsSync(path.join(base, 'index.ts'))) return next(clean + '/index.ts', context);
			}
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../ntoskrnl.ts');
const { X86HleKernel } = await import('./runner.ts');
const {
	Win32PipeManager,
	PIPE_ACCESS_DUPLEX,
	FILE_FLAG_OVERLAPPED,
	PIPE_TYPE_BYTE,
	PIPE_READMODE_BYTE,
	PIPE_WAIT,
	ERROR_FILE_NOT_FOUND,
	ERROR_BROKEN_PIPE,
	ERROR_PIPE_CONNECTED,
} = await import('./winPipes.ts');
const {
	parseRobloxStudioAuthUri,
	buildRobloxStudioNotificationEnvelope,
	readRobloxStudioBuildIdentifier,
	inferBuildIdentifierFromCommandLine,
	deliverRobloxStudioAuthCallback,
	parseRobloxStudioTestModeArgs,
	onRobloxTestModeLaunch,
	RBX_PROCESSES_SERVER_PIPE,
	RBX_RESPONSE_SUCCESS,
	ROBLOX_STUDIO_AUTH_EVENT,
	ROBLOX_STUDIO_SCHEMA_VERSION,
	ROBLOX_STUDIO_PROCESS_CONTEXT_EXTERNAL,
} = await import('./robloxAuthPipe.ts');

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const ensureParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async writeFile(p, d) {
			ensureParents(p);
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			ensureParents(p);
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			if (!dirs.has(p)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return [];
		},
		async mkdir(p, opts) {
			if (opts?.recursive) ensureParents(p + '/_');
			dirs.add(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 0 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 0 };
			throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
		},
		async exists(p) {
			return dirs.has(p) || files.has(p);
		},
		async unlink(p) {
			files.delete(p);
		},
	};
}

function writeMsvcStdString32(mem, addr, text) {
	const bytes = new TextEncoder().encode(text);
	mem.writeU32(addr + 16, bytes.length);
	if (bytes.length < 16) {
		mem.writeBytes(addr, bytes);
		mem.writeU8(addr + bytes.length, 0);
		mem.writeU32(addr + 20, 15);
	} else {
		const buf = mem.heapAlloc(bytes.length + 1);
		mem.writeBytes(buf, bytes);
		mem.writeU8(buf + bytes.length, 0);
		mem.writeU32(addr, buf);
		mem.writeU32(addr + 20, bytes.length);
	}
}

test('Win32PipeManager writeToNamedPipeAsClient connects, signals overlapped ConnectNamedPipe event, and delivers bytes', () => {
	const signaled = [];
	const pipes = new Win32PipeManager({
		onSignalEvent: (h) => signaled.push(h),
	});

	const serverHandle = pipes.createNamedPipe(
		'\\\\.\\pipe\\RBX_STUDIO_NS-4242',
		PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED,
		PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
		8,
		4096,
		4096,
		0,
	);
	assert.deepEqual(pipes.listListeningNamedPipes(), ['rbx_studio_ns-4242']);
	assert.equal(pipes.findListeningNamedPipe(/^rbx_studio_ns-\d+$/i), 'rbx_studio_ns-4242');

	// Simulate overlapped ConnectNamedPipe via dispatch
	const fakeMemBuf = new Map();
	const fakeMem = {
		lastError: 0,
		setLastError(e) { this.lastError = e; },
		writeU32(addr, val) { fakeMemBuf.set(addr >>> 0, val >>> 0); },
		readU32(addr) { return fakeMemBuf.get(addr >>> 0) ?? 0; },
	};
	const ovPtr = 0x20000;
	const eventHandle = 0x70055;
	fakeMem.writeU32(ovPtr + 16, eventHandle);

	const args = [serverHandle, ovPtr];
	let retVal = -1;
	const handled = pipes.dispatch(
		'ConnectNamedPipe',
		{},
		fakeMem,
		(_cpu, i) => args[i],
		(_cpu, rv) => { retVal = rv; },
	);
	assert.equal(handled, true);
	assert.equal(retVal, 0);
	assert.equal(fakeMem.lastError, 997); // ERROR_IO_PENDING
	assert.equal(fakeMem.readU32(ovPtr), 0x0000_0103); // STATUS_PENDING

	const payload = new TextEncoder().encode('{"Event":"ExternalLoginFlow"}');
	const wr = pipes.writeToNamedPipeAsClient('rbx_studio_ns-4242', payload, { closeAfterWrite: true });
	assert.equal(wr.ok, true);
	assert.equal(wr.bytesWritten, payload.length);
	assert.equal(fakeMem.readU32(ovPtr), 0); // STATUS_SUCCESS
	assert.deepEqual(signaled, [eventHandle]);

	const rd = pipes.readHandle(serverHandle, 4096);
	assert.equal(rd.ok, true);
	assert.equal(new TextDecoder().decode(rd.data), '{"Event":"ExternalLoginFlow"}');

	// Subsequent read after client closed returns ERROR_BROKEN_PIPE (clean EOF for QLocalSocket)
	const eof = pipes.readHandle(serverHandle, 4096);
	assert.equal(eof.ok, false);
	assert.equal(eof.error, ERROR_BROKEN_PIPE);

	// Missing pipe returns ERROR_FILE_NOT_FOUND
	const miss = pipes.writeToNamedPipeAsClient('rbx_studio_ns-9999', payload);
	assert.equal(miss.ok, false);
	assert.equal(miss.error, ERROR_FILE_NOT_FOUND);
});

test('Win32PipeManager handles client connect+write+close racing before ConnectNamedPipe', () => {
	const signaled = [];
	const pipes = new Win32PipeManager({
		onSignalEvent: (h) => signaled.push(h),
	});

	const serverHandle = pipes.createNamedPipe(
		'\\\\.\\pipe\\RBX_STUDIO_NS-5150',
		PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED,
		PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
		8,
		4096,
		4096,
		0,
	);

	// Host connects, writes, and closes BEFORE guest calls ConnectNamedPipe
	const payload = new TextEncoder().encode('{"Event":"ExternalLoginFlow","Message":"{\\"code\\":\\"c\\",\\"state\\":\\"s\\"}"}');
	const wr = pipes.writeToNamedPipeAsClient('rbx_studio_ns-5150', payload, { closeAfterWrite: true });
	assert.equal(wr.ok, true);
	assert.equal(wr.bytesWritten, payload.length);

	// Now guest calls overlapped ConnectNamedPipe -> must return FALSE + ERROR_PIPE_CONNECTED (535) and preserve buffered data
	const fakeMemBuf = new Map();
	const fakeMem = {
		lastError: 0,
		setLastError(e) { this.lastError = e; },
		writeU32(addr, val) { fakeMemBuf.set(addr >>> 0, val >>> 0); },
		readU32(addr) { return fakeMemBuf.get(addr >>> 0) ?? 0; },
	};
	const ovPtr = 0x24000;
	const eventHandle = 0x70099;
	fakeMem.writeU32(ovPtr + 16, eventHandle);

	const args = [serverHandle, ovPtr];
	let retVal = -1;
	pipes.dispatch(
		'ConnectNamedPipe',
		{},
		fakeMem,
		(_cpu, i) => args[i],
		(_cpu, rv) => { retVal = rv; },
	);
	assert.equal(retVal, 0);
	assert.equal(fakeMem.lastError, ERROR_PIPE_CONNECTED);
	assert.equal(fakeMem.readU32(ovPtr), 0); // STATUS_SUCCESS
	assert.deepEqual(signaled, [eventHandle]);

	const rd = pipes.readHandle(serverHandle, 4096);
	assert.equal(rd.ok, true);
	assert.equal(new TextDecoder().decode(rd.data), new TextDecoder().decode(payload));
});

test('parseRobloxStudioAuthUri and buildRobloxStudioNotificationEnvelope match RobloxStudioBeta.exe wire format', () => {
	assert.deepEqual(
		parseRobloxStudioAuthUri('roblox-studio-auth:/?code=abc123&state=xyz789'),
		{ code: 'abc123', state: 'xyz789' },
	);
	assert.deepEqual(
		parseRobloxStudioAuthUri('roblox-studio-auth://callback?code=c1&state=s1&userid=42'),
		{ code: 'c1', state: 's1' },
	);
	assert.equal(parseRobloxStudioAuthUri('roblox-studio-auth:/?code=only_code'), null);
	assert.equal(parseRobloxStudioAuthUri('roblox-studio-auth:/?state=only_state'), null);
	assert.deepEqual(
		parseRobloxStudioAuthUri('roblox-studio-auth:/?code=hw_code_1_1797991276&state=RbxState_9f8e7d6c%2B5b4a%2F3210%3D-_'),
		{ code: 'hw_code_1_1797991276', state: 'RbxState_9f8e7d6c+5b4a/3210=-_' },
	);
	assert.deepEqual(
		parseRobloxStudioAuthUri('roblox-studio-auth:/?code=c2&state=raw+plus/slash=eq'),
		{ code: 'c2', state: 'raw+plus/slash=eq' },
	);
	assert.equal(parseRobloxStudioAuthUri('roblox-studio:/launch?placeId=1'), null);
	assert.equal(parseRobloxStudioAuthUri('roblox-studio-auth:/?unrelated=1'), null);

	const json = buildRobloxStudioNotificationEnvelope({
		buildIdentifier: 'https://roblox.int.eli.gift-Studio',
		event: ROBLOX_STUDIO_AUTH_EVENT,
		message: JSON.stringify({ code: 'abc123', state: 'xyz789' }),
		processId: 1200,
	});
	const parsed = JSON.parse(json);
	assert.deepEqual(parsed, {
		SchemaVersion: ROBLOX_STUDIO_SCHEMA_VERSION,
		BuildIdentifier: 'https://roblox.int.eli.gift-Studio',
		Event: 'ExternalLoginFlow',
		Message: '{"code":"abc123","state":"xyz789"}',
		ProcessContext: ROBLOX_STUDIO_PROCESS_CONTEXT_EXTERNAL,
		Channel: 0,
		ProcessId: '1200',
	});

	assert.equal(
		inferBuildIdentifierFromCommandLine('"C:\\RobloxStudio\\RobloxStudioBeta.exe" -baseUrl https://roblox.int.eli.gift/'),
		'https://roblox.int.eli.gift-Studio',
	);
});

test('deliverRobloxStudioAuthCallback delivers end-to-end into X86HleKernel pipe server and signals guest event', async () => {
	const kernel = new NtKernel(createMemoryFs());
	const runner = new X86HleKernel({
		kernel,
		commandLine: '"C:\\RobloxStudio\\RobloxStudioBeta.exe" -baseUrl https://roblox.int.eli.gift',
		pid: 1200,
		memoryMb: 128,
		maxMemoryMb: 256,
	});

	// Stage a UIThreadNotifier-shaped object in guest heap (pid at +0x14, "RBX_STUDIO_NS" at +0x18, BuildIdentifier at +0x30)
	const notifierAddr = runner.mem.heapAlloc(0x60);
	runner.mem.writeU32(notifierAddr + 0x14, 1200);
	writeMsvcStdString32(runner.mem, notifierAddr + 0x18, 'RBX_STUDIO_NS');
	writeMsvcStdString32(runner.mem, notifierAddr + 0x30, 'https://custom.roblox.int.eli.gift-Studio');
	assert.equal(readRobloxStudioBuildIdentifier(runner.mem, 1200), 'https://custom.roblox.int.eli.gift-Studio');

	// Guest creates QLocalServer named pipe and starts overlapped ConnectNamedPipe with a real Win32 event
	const hEvent = runner.win32.threads.createEvent(true, false);
	assert.notEqual(hEvent, 0);
	const serverHandle = runner.win32.pipes.createNamedPipe(
		'\\\\.\\pipe\\RBX_STUDIO_NS-1200',
		PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED,
		PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
		8,
		4096,
		4096,
		0,
	);
	const ovPtr = runner.mem.heapAlloc(20);
	runner.mem.writeU32(ovPtr + 16, hEvent);
	const connectArgs = [serverHandle, ovPtr];
	runner.win32.pipes.dispatch(
		'ConnectNamedPipe',
		runner.cpu,
		runner.mem,
		(_cpu, i) => connectArgs[i],
		() => {},
	);
	assert.equal(runner.mem.readU32(ovPtr), 0x0000_0103); // STATUS_PENDING

	// Host delivers the OAuth callback URI
	const result = deliverRobloxStudioAuthCallback(
		runner,
		'roblox-studio-auth:/?code=oauth_code_99&state=pkce_state_77',
	);
	assert.equal(result.delivered, true);
	assert.equal(result.pipeName, 'rbx_studio_ns-1200');
	assert.equal(result.buildIdentifier, 'https://custom.roblox.int.eli.gift-Studio');
	assert.equal(runner.mem.readU32(ovPtr), 0); // STATUS_SUCCESS

	// Event is now signaled so Qt's QWinEventNotifier / MsgWaitForMultipleObjectsEx wakes immediately
	const waitRes = await runner.win32.threads.waitForSingleObject(hEvent, 0, runner.win32.threads.getCurrentTid());
	assert.equal(waitRes, 0); // WAIT_OBJECT_0

	// Guest reads the exact JSON envelope from the server pipe handle
	const rd = runner.win32.pipes.readHandle(serverHandle, 4096);
	assert.equal(rd.ok, true);
	const env = JSON.parse(new TextDecoder().decode(rd.data));
	assert.equal(env.SchemaVersion, 1);
	assert.equal(env.BuildIdentifier, 'https://custom.roblox.int.eli.gift-Studio');
	assert.equal(env.Event, 'ExternalLoginFlow');
	assert.equal(env.ProcessContext, 2);
	assert.equal(env.Channel, 0);
	assert.equal(env.ProcessId, '1200');
	assert.deepEqual(JSON.parse(env.Message), { code: 'oauth_code_99', state: 'pkce_state_77' });

	runner.dispose();
});

test('CreateProcessW intercepts Studio Test Mode spawns by -parentSessionGuid and -instanceId and wires rbxProcessesServer', async () => {
	assert.equal(parseRobloxStudioTestModeArgs('RobloxStudioBeta.exe', '-baseUrl https://roblox.int.eli.gift'), null);
	const parsed = parseRobloxStudioTestModeArgs(
		'C:\\AnyName\\CustomBinary.exe',
		'-parentPid 1200 -parentSessionGuid {1111-2222} -instanceId inst-42 -baseUrl https://roblox.int.eli.gift -channel production -task StartServer -port 53640',
	);
	assert.equal(parsed?.parentPid, 1200);
	assert.equal(parsed?.parentSessionGuid, '{1111-2222}');
	assert.equal(parsed?.instanceId, 'inst-42');
	assert.equal(parsed?.baseUrl, 'https://roblox.int.eli.gift');
	assert.equal(parsed?.channel, 'production');
	assert.equal(parsed?.task, 'StartServer');
	assert.equal(parsed?.port, 53640);

	const runner = new X86HleKernel({
		kernel: new NtKernel(createMemoryFs()),
		commandLine: '"C:\\RobloxStudio\\RobloxStudioBeta.exe"',
		pid: 1200,
		memoryMb: 64,
		maxMemoryMb: 128,
	});

	const events = [];
	const unsub = onRobloxTestModeLaunch((ev) => events.push(ev));

	try {
		const cmdLine =
			'"C:\\AnyPath\\Anything.exe" -parentPid 1200 -parentSessionGuid {aaaa-bbbb} -instanceId child-7 -baseUrl https://roblox.int.eli.gift -channel production';
		const cmdPtr = runner.mem.heapAlloc((cmdLine.length + 1) * 2);
		runner.mem.writeWString(cmdPtr, cmdLine);
		const piPtr = runner.mem.heapAlloc(16);

		// Dispatch kernel32.dll!CreateProcessW with 10 stdcall arguments on the guest stack
		const thunk = runner.imports.register('kernel32.dll', 'CreateProcessW').thunkAddr;
		const args = [0, cmdPtr, 0, 0, 0, 0, 0, 0, 0, piPtr];
		let esp = runner.cpu.regs[4] - 4 * (args.length + 1);
		runner.cpu.regs[4] = esp;
		runner.mem.writeU32(esp, 0x0040_1234); // return address
		for (let i = 0; i < args.length; i++) {
			runner.mem.writeU32(esp + 4 + i * 4, args[i]);
		}
		await runner.win32.dispatch(runner.cpu, thunk);

		assert.equal(runner.cpu.regs[0], 1); // TRUE
		const hProc = runner.mem.readU32(piPtr + 0);
		const hThread = runner.mem.readU32(piPtr + 4);
		const dwPid = runner.mem.readU32(piPtr + 8);
		const dwTid = runner.mem.readU32(piPtr + 12);
		assert.ok(hProc >= 0x5100);
		assert.ok(hThread >= 0x5104);
		assert.ok(dwPid >= 4300);
		assert.ok(dwTid >= 4304);

		assert.equal(events.length, 1);
		assert.equal(events[0].parentSessionGuid, '{aaaa-bbbb}');
		assert.equal(events[0].instanceId, 'child-7');
		assert.equal(events[0].baseUrl, 'https://roblox.int.eli.gift');
		assert.equal(events[0].channel, 'production');
		assert.equal(events[0].syntheticPid, dwPid);

		// Verify rbxProcessesServer pipe handler responds to child-process requests
		const srv = runner.win32.pipes.createNamedPipe(
			`\\\\.\\pipe\\${RBX_PROCESSES_SERVER_PIPE}`,
			PIPE_ACCESS_DUPLEX,
			PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
			4,
			4096,
			4096,
			0,
		);
		assert.notEqual(srv, 0xffff_ffff);
		const reply = runner.win32.pipes.callNamedPipe(
			RBX_PROCESSES_SERVER_PIPE,
			new TextEncoder().encode('rbxRequestStartPlayer_1'),
			256,
		);
		assert.equal(reply.ok, true);
		assert.equal(new TextDecoder().decode(reply.data), RBX_RESPONSE_SUCCESS);
	} finally {
		unsub();
		runner.dispose();
	}
});
