#!/usr/bin/env node
// Headless Node X-ray tracer for Roblox Studio login flows (Login via Browser & Login via Studio).
// Usage: /home/dev/.local/opt/node/bin/node --experimental-transform-types tooling/studio-oauth-xray.mjs --mode=browser|studio

import fs from 'node:fs';
import zlib from 'node:zlib';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../src/nt/ntoskrnl.ts');
const { X86HleKernel } = await import('../src/nt/x86hle/runner.ts');
const { createDefaultWinNetTransport } = await import('../src/nt/x86hle/winNet.ts');
const { decodeHleSnapshot, restoreX86HleSnapshot } = await import('../src/nt/x86hle/hleSnapshot.ts');
const { deliverRobloxStudioAuthCallback } = await import('../src/nt/x86hle/robloxAuthPipe.ts');

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	const norm = (p) => {
		const s = String(p || '/').replace(/\\/g, '/').replace(/\/+/g, '/');
		return s.length > 1 && s.endsWith('/') ? s.slice(0, -1) : s || '/';
	};
	return {
		async exists(p) {
			const np = norm(p);
			return dirs.has(np) || files.has(np);
		},
		async isDirectory(p) {
			return dirs.has(norm(p));
		},
		async stat(p) {
			const np = norm(p);
			if (dirs.has(np)) return { type: 'dir', size: 0, mtime: 0 };
			const b = files.get(np);
			if (b) return { type: 'file', size: b.byteLength, mtime: 0 };
			throw Object.assign(new Error(`ENOENT: ${np}`), { code: 'ENOENT' });
		},
		async mkdir(p) {
			const parts = norm(p).split('/').filter(Boolean);
			let cur = '';
			for (const part of parts) {
				cur += '/' + part;
				dirs.add(cur);
			}
		},
		async readdir(p) {
			const np = norm(p);
			const prefix = np === '/' ? '/' : np + '/';
			const out = new Set();
			for (const d of dirs) {
				if (d.startsWith(prefix)) {
					const rest = d.slice(prefix.length);
					if (rest && !rest.includes('/')) out.add(rest);
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix)) {
					const rest = f.slice(prefix.length);
					if (rest && !rest.includes('/')) out.add(rest);
				}
			}
			return [...out];
		},
		async readFileBytes(p) {
			const b = files.get(norm(p));
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async readFile(p) {
			return new TextDecoder().decode(await this.readFileBytes(p));
		},
		async writeFileBytes(p, data) {
			const np = norm(p);
			const idx = np.lastIndexOf('/');
			if (idx > 0) await this.mkdir(np.slice(0, idx));
			files.set(np, new Uint8Array(data));
		},
		async writeFile(p, text) {
			await this.writeFileBytes(p, new TextEncoder().encode(String(text)));
		},
		async unlink(p) {
			files.delete(norm(p));
		},
		async rmdir(p) {
			dirs.delete(norm(p));
		},
		async rename(a, b) {
			const na = norm(a);
			const nb = norm(b);
			const data = files.get(na);
			if (data) {
				files.set(nb, data);
				files.delete(na);
			}
		},
	};
}

const mode = (process.argv.find((a) => a.startsWith('--mode=')) || '--mode=browser').slice(7);
const durationMs = Number((process.argv.find((a) => a.startsWith('--ms=')) || '--ms=12000').slice(5));

const dir = 'dist/app-bundles/roblox-studio/menu-snapshot';
const manifest = JSON.parse(fs.readFileSync(dir + '/studio-menu.manifest.json', 'utf8'));
const chunks = manifest.chunks.map((c) => zlib.gunzipSync(fs.readFileSync(dir + '/' + c.name)));
const raw = Buffer.concat(chunks);
const snap = decodeHleSnapshot(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));

const nt = new NtKernel(createMemoryFs());
const wv2Calls = [];
const wv2Adapter = {
	createSurface(id, hwnd, bounds, visible) {
		wv2Calls.push({ op: 'createSurface', id, hwnd, bounds, visible });
		console.log('[WV2] createSurface', { id, hwnd: '0x' + hwnd.toString(16), bounds, visible });
	},
	updateBounds(id, bounds, zoomFactor) {
		wv2Calls.push({ op: 'updateBounds', id, bounds, zoomFactor });
		console.log('[WV2] updateBounds', { id, bounds, zoomFactor });
	},
	setVisible(id, visible) {
		wv2Calls.push({ op: 'setVisible', id, visible });
		console.log('[WV2] setVisible', { id, visible });
	},
	navigate(id, url) {
		wv2Calls.push({ op: 'navigate', id, url });
		console.log('[WV2] navigate', { id, url });
	},
	navigateToString(id, html) {
		wv2Calls.push({ op: 'navigateToString', id, len: html.length });
		console.log('[WV2] navigateToString', { id, len: html.length });
	},
	reload() {},
	stop() {},
	executeScript() { return 'null'; },
	addDocumentCreatedScript() {},
	removeDocumentCreatedScript() {},
	postWebMessage() {},
	close(id) {
		console.log('[WV2] close', id);
	},
};

const k = new X86HleKernel({
	kernel: nt,
	jitTiering: 'interp-only',
	memoryMb: 256,
	maxMemoryMb: 1024,
	webView2HostAdapter: wv2Adapter,
	netTransport: createDefaultWinNetTransport(),
	callbacks: {
		onShellExecute(req) {
			console.log('[ShellExecute]', req);
			if (mode === 'browser' && /oauth\/v1\/authorize/i.test(req.file || '')) {
				const parsed = new URL(req.file);
				const authzUrl = `${parsed.origin}/oauth/v1/authorizations`;
				fetch(authzUrl, {
					method: 'POST',
					headers: { 'Content-Type': 'text/plain' },
					body: JSON.stringify(Object.fromEntries(parsed.searchParams)),
					redirect: 'manual',
				})
					.then(async (res) => {
						const loc = res.headers.get('location') || (await res.json().catch(() => null))?.location || '';
						console.log('[OAuth POST]', res.status, loc ? loc.slice(0, 90) : '<empty>');
						if (loc) {
							const d = deliverRobloxStudioAuthCallback(k, loc);
							console.log('[OAuth deliver]', d);
						}
					})
					.catch((e) => console.error('[OAuth err]', e));
			}
			return true;
		},
		onMessageBox(ev) {
			console.log('[MessageBox]', ev);
			return 1;
		},
	},
});

restoreX86HleSnapshot(k, snap, { queueActivation: true, emitCallbacks: false });

const origDispatch = k.win32.dispatch.bind(k.win32);
const interesting = /ConnectNamedPipe|GetOverlappedResult|ReadFile|PeekNamedPipe|WebView|CreateCoreWebView2|GetAvailableCoreWebView2|LoadLibrary|GetProcAddress|WinHttp|InternetOpen|HttpOpenRequest|HttpSendRequest|ShellExecute|socket|WSASocket|connect|WSAConnect|send|WSASend|recv|WSARecv|getaddrinfo|GetAddrInfo|CoCreateInstance|CreateWindow|OutputDebugString|RegOpenKey/i;
const counts = new Map();
let traceAll = false;
k.win32.dispatch = async function (cpu, thunkAddr) {
	const entry = k.imports.resolve(thunkAddr);
	if (entry && interesting.test(entry.funcName)) {
		const key = `${entry.dllName}!${entry.funcName}`;
		const c = (counts.get(key) || 0) + 1;
		counts.set(key, c);
		const a0 = k.mem.readU32(cpu.regs[4] + 4);
		const a1 = k.mem.readU32(cpu.regs[4] + 8);
		let detail = '';
		if (/LoadLibrary/i.test(entry.funcName) && a0) {
			detail = ' "' + (entry.funcName.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)) + '"';
		} else if (/OutputDebugString/i.test(entry.funcName) && a0) {
			detail = ' "' + (entry.funcName.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)).trim() + '"';
		} else if (/CreateWindowEx/i.test(entry.funcName)) {
			const a2 = k.mem.readU32(cpu.regs[4] + 12);
			const cls = a1 > 0xffff ? (entry.funcName.endsWith('W') ? k.mem.readWString(a1) : k.mem.readCString(a1)) : `#${a1}`;
			const title = a2 > 0xffff ? (entry.funcName.endsWith('W') ? k.mem.readWString(a2) : k.mem.readCString(a2)) : '';
			detail = ` cls="${cls}" title="${title}"`;
		} else if (/RegOpenKey/i.test(entry.funcName) && a1) {
			const sub = entry.funcName.endsWith('W') ? k.mem.readWString(a1) : k.mem.readCString(a1);
			if (!/EdgeUpdate|WebView|Browser/i.test(sub)) return origDispatch(cpu, thunkAddr);
			detail = ` "${sub}"`;
		} else if (/getaddrinfo/i.test(entry.funcName) && a0) {
			detail = ' "' + (entry.funcName.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)) + '"';
		} else if (entry.funcName === 'GetProcAddress' && a1 > 0xffff) {
			const fn = k.mem.readCString(a1);
			if (!/WebView|wine|CreateCore/i.test(fn)) return origDispatch(cpu, thunkAddr);
			detail = ` "${fn}"`;
		}
		if (c <= 15 || /WebView|wine|Pipe|Overlapped|WinHttp|Http|getaddrinfo|connect|WSAConnect|RegOpenKey|CreateWindow|OutputDebugString/i.test(entry.funcName)) {
			console.log(`  [tid=${k.threads.getCurrentTid()}] ${key}(0x${a0.toString(16)}, 0x${a1.toString(16)})${detail}`);
		}
	}
	return origDispatch(cpu, thunkAddr);
};

const loop = k.stepLoop({
	maxInstructionsPerFrame: 2_000_000,
	maxWallMs: 250,
	frameIntervalMs: 1,
	onError: (e) => console.error('[LOOP ERR]', e),
	onExit: (r) => console.log('[LOOP EXIT]', r.exitCode, r.reason),
});

await new Promise((r) => setTimeout(r, 800));
// Click button on popup 0x10078:
// Login via Browser = (183, 121), Login via Studio = (346, 121)
const clickX = mode === 'browser' ? 183 : 346;
const clickY = 121;
console.log(`Mode=${mode}: clicking popup 0x10078 at (${clickX}, ${clickY})`);
k.injectMouseEvent(0x10078, 'move', clickX, clickY, 0);
k.injectMouseEvent(0x10078, 'ldown', clickX, clickY, 1);
await new Promise((r) => setTimeout(r, 120));
k.injectMouseEvent(0x10078, 'lup', clickX, clickY, 0);

await new Promise((r) => setTimeout(r, durationMs));
loop.stop();

const tree = k.getWindowTreeSnapshot();
console.log(
	'Final visible windows:',
	tree.windows
		.filter((w) => w.visible)
		.map((w) => ({ hwnd: '0x' + w.hwnd.toString(16), cls: w.className, text: w.text, parent: '0x' + w.parentHwnd.toString(16), rect: w.rect })),
);
console.log('WV2 calls:', wv2Calls.length);
console.log('Pipe state:', k.win32.pipes.namedPipes.get('rbx_studio_ns-1200')?.[0]?.state, 'avail:', k.win32.pipes.namedPipes.get('rbx_studio_ns-1200')?.[0]?.clientToServer?.totalBytesAvailable);
console.log('Total instructions:', k.cpu.instructionCount);
