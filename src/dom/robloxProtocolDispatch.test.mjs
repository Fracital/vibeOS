import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		const clean = specifier.split('?')[0];
		if (clean.endsWith('.css') || specifier.includes('?raw') || specifier.includes('?inline')) {
			return { shortCircuit: true, url: 'data:text/javascript,export default "";' };
		}
		if (specifier === 'chrome-tabs' || specifier.startsWith('chrome-tabs/')) {
			return { shortCircuit: true, url: 'data:text/javascript,export default class {};' };
		}
		if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
			const dir = path.dirname(new URL(context.parentURL).pathname);
			if (clean.endsWith('.js')) {
				const jsPath = path.resolve(dir, clean);
				const tsPath = path.resolve(dir, clean.slice(0, -3) + '.ts');
				if (!fs.existsSync(jsPath) && fs.existsSync(tsPath)) {
					return next(clean.slice(0, -3) + '.ts', context);
				}
			}
			if (!/\.[a-z0-9]+$/i.test(clean)) {
				const base = path.resolve(dir, clean);
				if (fs.existsSync(base + '.ts')) {
					return next(clean + '.ts', context);
				}
				if (fs.existsSync(path.join(base, 'index.ts'))) {
					return next(clean + '/index.ts', context);
				}
			}
		}
		return next(specifier, context);
	},
});

const {
	matchWin32ProtocolApp,
	registerActiveWin32AppInstance,
	dispatchWin32ProtocolUri,
	isRobloxOAuthAuthorizeUrl,
	runRobloxOAuthAuthorizeFlow,
} = await import('./win32Runner.ts');
const {
	isWin32CustomSchemeUrl,
	tryForwardCustomSchemeNavigation,
} = await import('./browser.ts');
const { NtKernel } = await import('../nt/ntoskrnl.ts');
const { X86HleKernel } = await import('../nt/x86hle/runner.ts');
const { deliverRobloxStudioAuthCallback } = await import('../nt/x86hle/robloxAuthPipe.ts');
const {
	PIPE_ACCESS_DUPLEX,
	FILE_FLAG_OVERLAPPED,
	PIPE_TYPE_BYTE,
	PIPE_READMODE_BYTE,
	PIPE_WAIT,
} = await import('../nt/x86hle/winPipes.ts');

test('matchWin32ProtocolApp matches single-slash and double-slash Roblox Studio and Player schemes', () => {
	assert.deepEqual(
		matchWin32ProtocolApp('roblox-studio-auth:/?code=abc123&state=xyz789'),
		{ appId: 'roblox-studio', uri: 'roblox-studio-auth:/?code=abc123&state=xyz789' },
	);
	assert.deepEqual(
		matchWin32ProtocolApp('roblox-studio-auth://callback?code=abc123'),
		{ appId: 'roblox-studio', uri: 'roblox-studio-auth://callback?code=abc123' },
	);
	assert.deepEqual(
		matchWin32ProtocolApp('roblox-studio-auth-in:/?code=abc123&state=xyz789'),
		{ appId: 'roblox-studio', uri: 'roblox-studio-auth-in:/?code=abc123&state=xyz789' },
	);
	assert.deepEqual(
		matchWin32ProtocolApp('roblox-studio-auth-in://callback?code=abc123&state=xyz789'),
		{ appId: 'roblox-studio', uri: 'roblox-studio-auth-in://callback?code=abc123&state=xyz789' },
	);
	assert.deepEqual(
		matchWin32ProtocolApp('"ROBLOX-STUDIO:/launch?placeId=1"'),
		{ appId: 'roblox-studio', uri: 'ROBLOX-STUDIO:/launch?placeId=1' },
	);
	assert.deepEqual(
		matchWin32ProtocolApp('roblox-studio://launch?placeId=1'),
		{ appId: 'roblox-studio', uri: 'roblox-studio://launch?placeId=1' },
	);
	assert.deepEqual(
		matchWin32ProtocolApp('roblox-player:/launch'),
		{ appId: 'roblox-player', uri: 'roblox-player:/launch' },
	);
	assert.deepEqual(
		matchWin32ProtocolApp('roblox-player://launch'),
		{ appId: 'roblox-player', uri: 'roblox-player://launch' },
	);

	assert.equal(matchWin32ProtocolApp('https://roblox.int.eli.gift/oauth/v1/authorize'), null);
	assert.equal(matchWin32ProtocolApp('mailto:user@example.com'), null);
	assert.equal(matchWin32ProtocolApp('javascript:alert(1)'), null);
	assert.equal(matchWin32ProtocolApp('roblox-studio-auth:no-slash'), null);
});

test('dispatchWin32ProtocolUri delivers to a running instance without spawning a second process', () => {
	const spawned = [];
	const delivered = [];
	let focused = 0;

	const openApp = (appId, args) => {
		spawned.push({ appId, args: [...args] });
		return true;
	};

	const unregister = registerActiveWin32AppInstance({
		appId: 'roblox-studio',
		focus: () => {
			focused++;
		},
		deliverProtocolUri: (uri) => {
			delivered.push(uri);
			return true;
		},
	});

	try {
		const callbackUri = 'roblox-studio-auth:/?code=tok1&state=st1';
		const ok = dispatchWin32ProtocolUri(callbackUri, openApp);
		assert.equal(ok, true);
		assert.deepEqual(delivered, [callbackUri]);
		assert.equal(focused, 1);
		assert.equal(spawned.length, 0);
	} finally {
		unregister();
	}

	// After the running instance exits, a new launch is allowed.
	const okAfterExit = dispatchWin32ProtocolUri('roblox-studio-auth:/?code=tok2', openApp);
	assert.equal(okAfterExit, true);
	assert.deepEqual(spawned, [{ appId: 'roblox-studio', args: ['roblox-studio-auth:/?code=tok2'] }]);
});

test('dispatchWin32ProtocolUri does not spawn a duplicate process when running instance lacks IPC delivery', () => {
	const spawned = [];
	let focused = 0;
	const openApp = (appId, args) => {
		spawned.push({ appId, args: [...args] });
		return true;
	};

	const unregister = registerActiveWin32AppInstance({
		appId: 'roblox-studio',
		focus: () => {
			focused++;
		},
	});

	try {
		const ok = dispatchWin32ProtocolUri('roblox-studio-auth:/?code=tok3&state=st3', openApp);
		assert.equal(ok, false);
		assert.equal(focused, 1);
		assert.equal(spawned.length, 0);
	} finally {
		unregister();
	}
});

test('browser custom scheme forwarding routes roblox-studio schemes and ignores unsupported schemes', () => {
	const forwarded = [];
	const fakeApi = {};
	const launcher = (_api, url) => {
		forwarded.push(url);
		return true;
	};

	assert.equal(isWin32CustomSchemeUrl('roblox-studio-auth:/?code=1&state=2'), true);
	assert.equal(isWin32CustomSchemeUrl('roblox-studio-auth://?code=1'), true);
	assert.equal(isWin32CustomSchemeUrl('roblox-studio:/launch'), true);
	assert.equal(isWin32CustomSchemeUrl('roblox-studio://launch'), true);
	assert.equal(isWin32CustomSchemeUrl('https://roblox.int.eli.gift/'), false);
	assert.equal(isWin32CustomSchemeUrl('javascript:void(0)'), false);
	assert.equal(isWin32CustomSchemeUrl('ftp://example.com/file'), false);
	assert.equal(isWin32CustomSchemeUrl('mailto:dev@example.com'), false);

	assert.equal(
		tryForwardCustomSchemeNavigation(fakeApi, 'roblox-studio-auth:/?code=abc&state=def', launcher),
		true,
	);
	assert.equal(
		tryForwardCustomSchemeNavigation(fakeApi, 'roblox-studio://open', launcher),
		true,
	);
	assert.equal(
		tryForwardCustomSchemeNavigation(fakeApi, 'mailto:dev@example.com', launcher),
		false,
	);
	assert.equal(
		tryForwardCustomSchemeNavigation(fakeApi, 'javascript:alert(1)', launcher),
		false,
	);
	assert.equal(
		tryForwardCustomSchemeNavigation(fakeApi, 'https://roblox.int.eli.gift/oauth/v1/authorize', launcher),
		false,
	);

	assert.deepEqual(forwarded, [
		'roblox-studio-auth:/?code=abc&state=def',
		'roblox-studio://open',
	]);
});

test('dispatchWin32ProtocolUri delivers into a live X86HleKernel RBX_STUDIO_NS pipe without spawning a duplicate process', () => {
	const files = new Map();
	const dirs = new Set(['/']);
	const memFs = {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return new TextDecoder().decode(b);
		},
		async writeFile(p, d) { files.set(p, new TextEncoder().encode(d)); },
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) { files.set(p, new Uint8Array(d)); },
		async readdir() { return []; },
		async mkdir(p) { dirs.add(p); },
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 0 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 0 };
			throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
		},
		async exists(p) { return dirs.has(p) || files.has(p); },
		async unlink(p) { files.delete(p); },
	};

	const runner = new X86HleKernel({
		kernel: new NtKernel(memFs),
		commandLine: '"C:\\RobloxStudio\\RobloxStudioBeta.exe" -baseUrl https://roblox.int.eli.gift',
		pid: 1200,
		memoryMb: 64,
		maxMemoryMb: 128,
	});
	const spawned = [];
	let focused = 0;
	const openApp = (appId, args) => {
		spawned.push({ appId, args: [...args] });
		return true;
	};

	const unregister = registerActiveWin32AppInstance({
		appId: 'roblox-studio',
		focus: () => { focused++; },
		deliverProtocolUri: (uri) => deliverRobloxStudioAuthCallback(runner, uri).delivered,
	});

	try {
		// Before the guest opens its QLocalServer pipe, delivery returns false and does not spawn a duplicate process.
		const beforePipe = dispatchWin32ProtocolUri('roblox-studio-auth:/?code=early&state=st0', openApp);
		assert.equal(beforePipe, false);
		assert.equal(focused, 1);
		assert.equal(spawned.length, 0);

		// Once the guest creates \\.\pipe\RBX_STUDIO_NS-1200, delivery succeeds over the real pipe.
		const serverHandle = runner.win32.pipes.createNamedPipe(
			'\\\\.\\pipe\\RBX_STUDIO_NS-1200',
			PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED,
			PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
			8,
			4096,
			4096,
			0,
		);
		const ok = dispatchWin32ProtocolUri('roblox-studio-auth:/?code=live_code&state=live_state', openApp);
		assert.equal(ok, true);
		assert.equal(focused, 2);
		assert.equal(spawned.length, 0);

		const rd = runner.win32.pipes.readHandle(serverHandle, 4096);
		assert.equal(rd.ok, true);
		const env = JSON.parse(new TextDecoder().decode(rd.data));
		assert.equal(env.Event, 'ExternalLoginFlow');
		assert.equal(env.BuildIdentifier, 'https://roblox.int.eli.gift-Studio');
		assert.deepEqual(JSON.parse(env.Message), { code: 'live_code', state: 'live_state' });
	} finally {
		unregister();
		runner.dispose();
	}
});

test('isRobloxOAuthAuthorizeUrl and runRobloxOAuthAuthorizeFlow handle 302 callback and fallback', async () => {
	assert.equal(isRobloxOAuthAuthorizeUrl('https://roblox.int.eli.gift/oauth/v1/authorize?client_id=roblox-studio&state=abc'), true);
	assert.equal(isRobloxOAuthAuthorizeUrl('"https://roblox.int.eli.gift/oauth/v1/authorize?state=abc"'), true);
	assert.equal(isRobloxOAuthAuthorizeUrl('https://example.com/oauth/v1/authorize'), false);
	assert.equal(isRobloxOAuthAuthorizeUrl('https://roblox.int.eli.gift/home'), false);

	const delivered = [];
	const fallbacks = [];
	const res = await runRobloxOAuthAuthorizeFlow(
		'https://roblox.int.eli.gift/oauth/v1/authorize?client_id=roblox-studio&state=s1',
		{
			fetchNoRedirect: async () =>
				new Response(null, {
					status: 302,
					headers: { location: 'roblox-studio-auth-in:/?code=hw_code_test&state=s1' },
				}),
			dispatchProtocolUri: (uri) => {
				delivered.push(uri);
				return true;
			},
			onFallbackOpen: (url) => fallbacks.push(url),
		},
	);
	assert.equal(res.ok, true);
	assert.equal(res.status, 302);
	assert.deepEqual(delivered, ['roblox-studio-auth-in:/?code=hw_code_test&state=s1']);
	assert.deepEqual(fallbacks, []);

	const fallbackRes = await runRobloxOAuthAuthorizeFlow(
		'https://roblox.int.eli.gift/oauth/v1/authorize?client_id=roblox-studio&state=s2',
		{
			fetchNoRedirect: async () => new Response('login page', { status: 200 }),
			dispatchProtocolUri: () => true,
			onFallbackOpen: (url) => fallbacks.push(url),
		},
	);
	assert.equal(fallbackRes.ok, false);
	assert.equal(fallbackRes.status, 200);
	assert.equal(fallbacks.length, 1);
});
