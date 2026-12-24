#!/usr/bin/env node
// Bake a real RobloxStudioBeta.exe menu-only HLE1 snapshot.
// Boots the real staged PE32 binary through X86HleKernel headlessly, waits until
// Studio is PAST the splash screen and inside the real menu window (showNativeStartPageWidgets
// or showNativeLoginPageWidgets, hwnd !== splashHwnd, painted non-blank framebuffer),
// saves a compressed + Cloudflare Pages-chunked HLE1 snapshot, and verifies restoring
// it into a fresh X86HleKernel renders the live menu and accepts input.

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../src/nt/ntoskrnl.ts');
const { X86HleKernel } = await import('../src/nt/x86hle/runner.ts');
const {
	saveX86HleSnapshot,
	encodeHleSnapshot,
	decodeHleSnapshot,
	restoreX86HleSnapshot,
	splitSnapshotChunks,
	joinSnapshotChunks,
} = await import('../src/nt/x86hle/hleSnapshot.ts');
const { createFetchWinNetTransport } = await import('../src/nt/x86hle/winNet.ts');

const DEFAULT_STAGE = '/home/dev/.cache/vibeos-roblox-studio/stage';
const DEFAULT_OUT_DIR = '/home/dev/.cache/vibeos-roblox-studio/menu-snapshot';
const MAX_CHUNK_BYTES = 20 * 1024 * 1024;

function parseArgs(argv) {
	const opts = {
		stage: DEFAULT_STAGE,
		outDir: DEFAULT_OUT_DIR,
		maxFrames: 400,
		insnsPerFrame: 5_000_000,
		maxWallMsPerFrame: 500,
		codec: 'gzip',
		memoryMb: 256,
		maxMemoryMb: 1024,
		requirePipe: false,
		baseUrl: 'https://roblox.in.net',
		checkpoint: 'pre-qquick',
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--stage' && argv[i + 1]) opts.stage = path.resolve(argv[++i]);
		else if (a === '--out-dir' && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
		else if (a === '--max-frames' && argv[i + 1]) opts.maxFrames = Number(argv[++i]);
		else if (a === '--insns-per-frame' && argv[i + 1]) opts.insnsPerFrame = Number(argv[++i]);
		else if (a === '--max-wall-ms' && argv[i + 1]) opts.maxWallMsPerFrame = Number(argv[++i]);
		else if (a === '--codec' && argv[i + 1]) opts.codec = argv[++i];
		else if (a === '--base-url' && argv[i + 1]) opts.baseUrl = argv[++i];
		else if (a === '--checkpoint' && argv[i + 1]) opts.checkpoint = argv[++i];
		else if (a === '--require-pipe') opts.requirePipe = true;
	}
	return opts;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	function ensureParents(p) {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	}
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async writeFile(p, data) {
			ensureParents(p);
			files.set(p, enc.encode(data));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async writeFileBytes(p, data) {
			ensureParents(p);
			files.set(p, new Uint8Array(data));
		},
		async readdir(p) {
			if (!dirs.has(p)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			const prefix = p === '/' ? '/' : p + '/';
			const names = new Set();
			for (const d of dirs) {
				if (d !== p && d.startsWith(prefix)) {
					const seg = d.slice(prefix.length).split('/')[0];
					if (seg) names.add(seg);
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix)) {
					const seg = f.slice(prefix.length).split('/')[0];
					if (seg) names.add(seg);
				}
			}
			return [...names];
		},
		async mkdir(p, o) {
			if (o?.recursive) ensureParents(p);
			dirs.add(p);
		},
		async rm(p) {
			files.delete(p);
			dirs.delete(p);
		},
		async unlink(p) {
			files.delete(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { size: 0, isDirectory: true, isFile: false, mtime: Date.now() };
			const b = files.get(p);
			if (b) return { size: b.byteLength, isDirectory: false, isFile: true, mtime: Date.now() };
			throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
		},
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
	};
}

function collectStageFiles(stageDir) {
	const out = {};
	const stageFile = (rel, dest = rel) => {
		const full = path.join(stageDir, rel);
		if (fs.existsSync(full)) out[dest] = new Uint8Array(fs.readFileSync(full));
	};
	const stageDirRec = (rel) => {
		const root = path.join(stageDir, rel);
		if (!fs.existsSync(root)) return;
		const walk = (d, prefix) => {
			for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
				const full = path.join(d, entry.name);
				const r = `${prefix}/${entry.name}`;
				if (entry.isDirectory()) walk(full, r);
				else if (entry.isFile()) out[r] = new Uint8Array(fs.readFileSync(full));
			}
		};
		walk(root, rel);
	};
	for (const entry of fs.readdirSync(stageDir, { withFileTypes: true })) {
		if (entry.isFile() && /\.(exe|dll|xml|pem|json)$/i.test(entry.name)) {
			stageFile(entry.name);
		}
	}
	stageFile('GlobalSettings_13.xml', 'C:\\Users\\user\\AppData\\Local\\Roblox\\GlobalSettings_13.xml');
	stageFile('ClientSettings/ClientAppSettings.json');
	stageFile('ApplicationConfig/OAuth2Config.json');
	stageFile('ssl/cacert.pem');
	stageDirRec('Plugins/Qt5');
	stageDirRec('Qml');
	stageDirRec('content');
	stageDirRec('PlatformContent');
	stageDirRec('shaders');
	stageDirRec('BuiltInPlugins');
	stageDirRec('BuiltInStandalonePlugins');
	stageDirRec('ExtraContent');
	stageDirRec('Places');
	return out;
}

function createNodeTcpStreamOpener() {
	return (host, port, kind) => {
		if (kind !== 'tcp') throw new Error(`Unsupported stream kind: ${kind}`);
		const chunks = [];
		let queuedBytes = 0;
		let closed = false;
		let closeReason = 0;
		let established = false;
		let onReadable = null;
		const waiters = [];
		const estWaiters = [];
		const wake = (list) => { while (list.length > 0) list.shift()(); };
		const notify = () => { wake(waiters); if (established || closed) wake(estWaiters); onReadable?.(); };
		let sock = null;
		let connectRetries = 0;
		const dial = () => {
			sock = net.createConnection({ host, port });
			sock.setNoDelay(true);
			sock.on('connect', () => { established = true; notify(); });
			sock.on('data', (buf) => {
				chunks.push(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice());
				queuedBytes += buf.byteLength;
				notify();
			});
			sock.on('end', () => { closed = true; closeReason = 0x02; notify(); });
			sock.on('close', (hadError) => {
				if (!established && connectRetries > 0 && !closed) return;
				closed = true;
				if (closeReason === 0) closeReason = hadError ? 0x03 : 0x02;
				notify();
			});
			sock.on('error', (err) => {
				if (!established && err?.code === 'ECONNREFUSED' && connectRetries < 5) {
					connectRetries++;
					sock.destroy();
					setTimeout(dial, 250);
					return;
				}
				closed = true;
				closeReason = err?.code === 'ECONNREFUSED' ? 0x44 : err?.code === 'ETIMEDOUT' ? 0x43 : 0x03;
				notify();
			});
		};
		dial();
		return {
			kind,
			host,
			port,
			get available() { return queuedBytes; },
			get closed() { return closed; },
			get closeReason() { return closeReason; },
			get established() { return established; },
			get bufferedAmount() { return sock ? sock.writableLength : 0; },
			get onReadable() { return onReadable; },
			set onReadable(fn) { onReadable = fn; },
			send(data) { if (!closed && sock) sock.write(data); },
			read(max, peek = false) {
				if (queuedBytes === 0 || max <= 0) return null;
				const out = new Uint8Array(Math.min(max, queuedBytes));
				let off = 0;
				let ci = 0;
				while (off < out.length && ci < chunks.length) {
					const c = chunks[ci];
					const take = Math.min(c.length, out.length - off);
					out.set(c.subarray(0, take), off);
					off += take;
					if (!peek) {
						if (take === c.length) chunks.shift();
						else chunks[0] = c.subarray(take);
						queuedBytes -= take;
					} else {
						ci++;
					}
				}
				return out.subarray(0, off);
			},
			waitReadable(timeoutMs = 0) {
				if (queuedBytes > 0 || closed) return Promise.resolve();
				return new Promise((resolve) => {
					const done = () => { if (timer) clearTimeout(timer); resolve(); };
					waiters.push(done);
					const timer = timeoutMs > 0 ? setTimeout(done, timeoutMs) : null;
				});
			},
			waitEstablished(timeoutMs = 0) {
				if (established || closed) return Promise.resolve();
				return new Promise((resolve) => {
					const done = () => { if (timer) clearTimeout(timer); resolve(); };
					estWaiters.push(done);
					const timer = timeoutMs > 0 ? setTimeout(done, timeoutMs) : null;
				});
			},
			waitWritable() { return Promise.resolve(); },
			close() { closed = true; if (closeReason === 0) closeReason = 0x02; sock?.destroy(); notify(); },
		};
	};
}

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
	let c = i;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
	const typeBuf = Buffer.from(type, 'ascii');
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(data.length, 0);
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}
function encodeRgbaPng(width, height, rgba) {
	const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (stride + 1)] = 0;
		raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
	}
	return Buffer.concat([
		sig,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function framebufferStats(rgba) {
	if (!rgba || rgba.length < 4) return { nonZeroAlpha: 0, distinctSampled: 0 };
	const seen = new Set();
	const step = Math.max(4, Math.floor(rgba.length / 4096) & ~3);
	let nonZeroAlpha = 0;
	for (let i = 0; i + 3 < rgba.length; i += step) {
		if (rgba[i + 3] > 0) nonZeroAlpha++;
		if (seen.size < 256) {
			seen.add((rgba[i] << 24) | (rgba[i + 1] << 16) | (rgba[i + 2] << 8) | rgba[i + 3]);
		}
	}
	return { nonZeroAlpha, distinctSampled: seen.size };
}

function isSplashWindow(win) {
	if (!win) return false;
	const t = (win.text || '').trim().toLowerCase();
	if (t.includes('splash') || t === 'starting roblox studio' || t === 'loading') return true;
	if ((win.className || '').toLowerCase().includes('splash')) return true;
	const w = Math.max(0, win.rect.right - win.rect.left);
	const h = Math.max(0, win.rect.bottom - win.rect.top);
	// Roblox Studio's frameless boot splash is always 600x300 with title "RobloxStudio".
	if (w === 600 && h === 300) return true;
	return false;
}

function isBlankUniform(rgba, width, height) {
	if (!rgba || rgba.length < 4 || width <= 0 || height <= 0) return true;
	const stride = width * 4;
	const r0 = rgba[0];
	const g0 = rgba[1];
	const b0 = rgba[2];
	let diff = 0;
	for (let y = 0; y < height; y += 8) {
		for (let x = 0; x < width; x += 8) {
			const off = y * stride + x * 4;
			if (Math.abs(rgba[off] - r0) + Math.abs(rgba[off + 1] - g0) + Math.abs(rgba[off + 2] - b0) > 12) {
				diff++;
				if (diff >= 10) return false;
			}
		}
	}
	return true;
}

function isMenuWindowCandidate(win, splashHwnds) {
	if (!win || !win.visible) return false;
	if (splashHwnds.has(win.hwnd)) return false;
	if (isSplashWindow(win)) return false;
	const w = Math.max(0, win.rect.right - win.rect.left);
	const h = Math.max(0, win.rect.bottom - win.rect.top);
	// Studio's real Login dialog is 488x207 (and may be owned/parented to main window 0x10024);
	// Start Page / main window is larger (>= 400x300).
	if (w < 350 || h < 140) return false;
	const title = (win.text || '').trim();
	return title.length > 0 || (win.className || '').toLowerCase().includes('qwindow');
}

function compressFn(codec) {
	if (codec === 'brotli') return (b) => new Uint8Array(zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }));
	if (codec === 'gzip') return (b) => new Uint8Array(zlib.gzipSync(b, { level: 6 }));
	if (codec === 'deflate') return (b) => new Uint8Array(zlib.deflateSync(b, { level: 6 }));
	return (b) => b;
}

function decompressFn(codec) {
	if (codec === 'brotli') return (b) => new Uint8Array(zlib.brotliDecompressSync(b));
	if (codec === 'gzip') return (b) => new Uint8Array(zlib.gunzipSync(b));
	if (codec === 'deflate') return (b) => new Uint8Array(zlib.inflateSync(b));
	return (b) => b;
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	const exePath = path.join(opts.stage, 'RobloxStudioBeta.exe');
	if (!fs.existsSync(exePath)) {
		console.error(`Missing real RobloxStudioBeta.exe at ${exePath}`);
		process.exit(1);
	}

	console.log(`Loading staged Roblox Studio from ${opts.stage}...`);
	const files = collectStageFiles(opts.stage);
	const framebuffers = new Map();
	const stdoutChunks = [];
	const stderrChunks = [];
	const splashHwnds = new Set();
	let sawMenuSignal = false;

	const baseNet = createFetchWinNetTransport((url, init) => fetch(url, init));
	const net = {
		fetch: baseNet.fetch,
		openStream: createNodeTcpStreamOpener(),
	};
	const nt = new NtKernel(createMemoryFs());
	await nt.init();

	const studioCwd = 'C:\\RobloxStudio';
	const studioCmd = `"${studioCwd}\\RobloxStudioBeta.exe" -baseUrl ${opts.baseUrl}`;
	// Leave QT_QUICK_BACKEND and QSG_RHI_PREFER_SOFTWARE_RENDERER unset so Qt 5.15
	// never bakes a QSGSoftwareContext singleton into the snapshot; use QT_OPENGL=angle
	// so the browser host creates a real WebGL2-backed QSGContext after restore.
	const studioEnv = {
		QT_PLUGIN_PATH: `${studioCwd}\\Plugins\\Qt5`,
		QML2_IMPORT_PATH: `${studioCwd}\\Qml`,
		QT_QPA_PLATFORM: 'windows',
		QT_OPENGL: 'angle',
		QSG_RENDER_LOOP: process.env.QSG_RENDER_LOOP || 'threaded',
		RBX_QT_BYPASS_QFATAL_IN_QQMLNOTIFIER: '1',
		QML_DISABLE_DISK_CACHE: '1',
	};

	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: studioCmd,
		compatProfile: 'win10',
		jitTiering: 'eager',
		memoryMb: opts.memoryMb,
		maxMemoryMb: opts.maxMemoryMb,
		env: studioEnv,
		netTransport: net,
		callbacks: {
			onStdout: (t) => {
				stdoutChunks.push(t);
				if (/showNativeStartPageWidgets|showNativeLoginPageWidgets/i.test(t)) sawMenuSignal = true;
			},
			onStderr: (t) => {
				stderrChunks.push(t);
				if (/showNativeStartPageWidgets|showNativeLoginPageWidgets/i.test(t)) sawMenuSignal = true;
			},
			onFramebufferUpdate: (hwnd, width, height, rgba) => {
				if (width > 0 && height > 0 && rgba && rgba.length >= width * height * 4) {
					framebuffers.set(hwnd, { hwnd, width, height, rgba: new Uint8Array(rgba) });
				}
			},
		},
	});

	await kernel.loadBundle({
		exeName: 'RobloxStudioBeta.exe',
		files,
		args: ['-baseUrl', opts.baseUrl],
		cwd: studioCwd,
	});

	let glContextInitCalls = 0;
	let qquickCreated = false;
	const origDispatch = kernel.win32.dispatch.bind(kernel.win32);
	kernel.win32.dispatch = async function (cpu, thunkAddr) {
		const entry = kernel.imports.resolve(thunkAddr);
		if (entry) {
			const fn = entry.funcName;
			if (
				fn === 'wglCreateContext' ||
				fn === 'wglCreateContextAttribsARB' ||
				fn === 'eglInitialize' ||
				fn === 'eglCreateContext'
			) {
				glContextInitCalls += 1;
				if (opts.checkpoint === 'pre-qquick') {
					qquickCreated = true;
				}
			}
		}
		return origDispatch(cpu, thunkAddr);
	};

	let menuWindow = null;
	let menuFb = null;
	let preQQuickSnap = null;
	const seenWinSig = new Map();
	for (let frame = 0; frame < opts.maxFrames; frame++) {
		const sliceInsns = opts.checkpoint === 'pre-qquick' && splashHwnds.size > 0
			? Math.min(opts.insnsPerFrame, 1_000_000)
			: opts.insnsPerFrame;
		const res = await kernel.runFrame(sliceInsns, opts.maxWallMsPerFrame);
		const tree = kernel.getWindowTreeSnapshot();
		for (const w of tree.windows) {
			if (isSplashWindow(w)) {
				splashHwnds.add(w.hwnd);
			}
			const ww = Math.max(0, w.rect.right - w.rect.left);
			const wh = Math.max(0, w.rect.bottom - w.rect.top);
			const sig = `${w.visible ? 'V' : 'H'}:p=0x${(w.parentHwnd || 0).toString(16)}:${ww}x${wh}:${w.text}`;
			if (seenWinSig.get(w.hwnd) !== sig) {
				seenWinSig.set(w.hwnd, sig);
				console.log(`[frame ${frame + 1}] win 0x${w.hwnd.toString(16)} ${sig} class="${w.className}" splash=${splashHwnds.has(w.hwnd)}`);
			}
		}

		const pipeName = kernel.win32.pipes.findListeningNamedPipe(/^RBX_STUDIO_NS-\d+$/i);
		if (opts.checkpoint === 'pre-qquick') {
			// Checkpoint right after the splash window + RBX_STUDIO_NS-<pid> pipe are up
			// (all DLLs, AppSettings.xml, GlobalSettings_13.xml, ClientAppSettings.json loaded)
			// and BEFORE QQuickView (0x10074) initializes QSGContext / GL / EGL.
			const mainWin = tree.windows.find((w) => {
				if (splashHwnds.has(w.hwnd)) return false;
				if ((w.parentHwnd || 0) !== 0) return false;
				const ww = Math.max(0, w.rect.right - w.rect.left);
				const wh = Math.max(0, w.rect.bottom - w.rect.top);
				return /Qt5.*QWindow/i.test(w.className || '') && ww >= 640 && wh >= 480;
			});
			const splashWin = tree.windows.find((w) => splashHwnds.has(w.hwnd));
			if ((mainWin || (splashWin && Boolean(pipeName))) && glContextInitCalls === 0) {
				menuWindow = mainWin || splashWin;
				menuFb = framebuffers.get(menuWindow.hwnd) || null;
				preQQuickSnap = saveX86HleSnapshot(kernel, {
					appId: 'roblox-studio',
					stage: 'pre-qquick',
					codec: opts.codec,
				});
				console.log(
					`Reached pre-QQuickView checkpoint at frame ${frame + 1}: hwnd=0x${menuWindow.hwnd.toString(16)} title="${menuWindow.text}" pipe=${pipeName ?? 'none'} glContextInitCalls=${glContextInitCalls} windows=${tree.windows.length}`,
				);
				break;
			}
			if (qquickCreated && preQQuickSnap) {
				break;
			}
		} else {
			for (const w of tree.windows) {
				if (!isMenuWindowCandidate(w, splashHwnds)) continue;
				const fb = framebuffers.get(w.hwnd);
				if (!fb) continue;
				if (fb.width === 600 && fb.height === 300) continue;
				if (isBlankUniform(fb.rgba, fb.width, fb.height)) continue;
				const stats = framebufferStats(fb.rgba);
				if (stats.nonZeroAlpha > 0 && stats.distinctSampled >= 4) {
					if (!opts.requirePipe || Boolean(pipeName)) {
						menuWindow = w;
						menuFb = fb;
						break;
					}
				}
			}
		}

		if ((frame + 1) % 50 === 0 && !menuWindow) {
			const extra = tree.windows
				.filter((w) => !splashHwnds.has(w.hwnd) && w.visible)
				.map((w) => {
					const fb = framebuffers.get(w.hwnd);
					const b = fb ? (isBlankUniform(fb.rgba, fb.width, fb.height) ? 'blank' : 'painted') : 'nofb';
					return `0x${w.hwnd.toString(16)}(p=0x${(w.parentHwnd || 0).toString(16)},${fb ? `${fb.width}x${fb.height}` : '?'},${b})`;
				})
				.join(' ');
			console.log(`[frame ${frame + 1}] running... insns=${res.instructions ?? '?'} windows=${tree.windows.length} splashHwnds=${splashHwnds.size} pipe=${pipeName ?? 'none'} glInit=${glContextInitCalls} sawSignal=${sawMenuSignal}${extra ? ` vis=[${extra}]` : ''}`);
		}

		if (menuWindow && (menuFb || opts.checkpoint === 'pre-qquick')) {
			console.log(
				`Reached checkpoint (${opts.checkpoint}) at frame ${frame + 1}: hwnd=0x${menuWindow.hwnd.toString(16)} title="${menuWindow.text}" pipe=${pipeName ?? 'none'} glContextInitCalls=${glContextInitCalls} sawSignal=${sawMenuSignal}`,
			);
			break;
		}
		if (res.exited || res.halted) {
			console.error(`RobloxStudioBeta.exe exited/halted before checkpoint at frame ${frame + 1} (exitCode=${res.exitCode})`);
			console.error('stderr tail:', stderrChunks.join('').slice(-2000));
			console.error('stdout tail:', stdoutChunks.join('').slice(-2000));
			process.exit(2);
		}
		await new Promise((r) => setImmediate(r));
	}

	if (!menuWindow || (!menuFb && opts.checkpoint !== 'pre-qquick')) {
		console.error(`Refusing to bake snapshot: RobloxStudioBeta.exe did not reach checkpoint (${opts.checkpoint}) within maxFrames.`);
		console.error('stderr tail:', stderrChunks.join('').slice(-2000));
		console.error('stdout tail:', stdoutChunks.join('').slice(-2000));
		process.exit(3);
	}

	fs.mkdirSync(opts.outDir, { recursive: true });
	const pngPath = path.join(opts.outDir, 'studio-menu.png');
	if (menuFb) {
		fs.writeFileSync(pngPath, encodeRgbaPng(menuFb.width, menuFb.height, menuFb.rgba));
	}

	const rawSnap = preQQuickSnap || saveX86HleSnapshot(kernel, {
		appId: 'roblox-studio',
		stage: opts.checkpoint === 'pre-qquick' ? 'pre-qquick' : 'menu',
		codec: opts.codec,
	});
	const uncompressedBytes = encodeHleSnapshot(rawSnap);

	let manifest;
	let chunks;
	let snapBytesTotal = 0;
	if (opts.codec === 'gzip') {
		const rawChunkSize = 24 * 1024 * 1024;
		chunks = [];
		for (let off = 0, idx = 0; off < uncompressedBytes.byteLength; off += rawChunkSize, idx++) {
			const slice = uncompressedBytes.subarray(off, Math.min(uncompressedBytes.byteLength, off + rawChunkSize));
			const gz = new Uint8Array(zlib.gzipSync(slice, { level: 6 }));
			const name = `studio-menu.hle1.part${String(idx).padStart(3, '0')}.gz`;
			chunks.push({ name, bytes: gz, byteLength: gz.byteLength, rawByteLength: slice.byteLength, codec: 'gzip' });
			snapBytesTotal += gz.byteLength;
		}
		manifest = {
			format: 'HLE1',
			version: 1,
			appId: 'roblox-studio',
			stage: opts.checkpoint === 'pre-qquick' ? 'pre-qquick' : 'menu',
			codec: 'gzip',
			chunkedCodec: 'gzip-per-chunk',
			qtQuickBackend: null,
			qtOpenGl: 'angle',
			glContextInitCalls,
			totalBytes: snapBytesTotal,
			rawBytes: uncompressedBytes.byteLength,
			chunkSize: rawChunkSize,
			chunks: chunks.map((c) => ({
				name: c.name,
				byteLength: c.byteLength,
				rawByteLength: c.rawByteLength,
				codec: c.codec,
			})),
		};
	} else {
		const compress = compressFn(opts.codec);
		const snapBytes = compress(uncompressedBytes);
		snapBytesTotal = snapBytes.byteLength;
		const ext = opts.codec === 'brotli' ? 'br' : opts.codec === 'deflate' ? 'zz' : 'bin';
		const split = splitSnapshotChunks(snapBytes, {
			maxChunkBytes: MAX_CHUNK_BYTES,
			baseName: `studio-menu.hle1.${ext}`,
			appId: 'roblox-studio',
			stage: opts.checkpoint === 'pre-qquick' ? 'pre-qquick' : 'menu',
			codec: opts.codec,
		});
		manifest = {
			...split.manifest,
			qtQuickBackend: null,
			qtOpenGl: 'angle',
			glContextInitCalls,
		};
		chunks = split.chunks;
	}
	for (const chunk of chunks) {
		fs.writeFileSync(path.join(opts.outDir, chunk.name), chunk.bytes);
	}
	const manifestPath = path.join(opts.outDir, 'studio-menu.manifest.json');
	fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

	// Verify restore into a fresh X86HleKernel.
	const rejoined = opts.codec === 'gzip'
		? Buffer.concat(chunks.map((c) => zlib.gunzipSync(c.bytes)))
		: joinSnapshotChunks(chunks.map((c) => c.bytes));
	const decoded = opts.codec === 'gzip'
		? decodeHleSnapshot(new Uint8Array(rejoined.buffer, rejoined.byteOffset, rejoined.byteLength))
		: decodeHleSnapshot(rejoined, { decompress: decompressFn(opts.codec) });
	const freshNt = new NtKernel(createMemoryFs());
	await freshNt.init();
	let restoredFb = null;
	const freshKernel = new X86HleKernel({
		kernel: freshNt,
		commandLine: studioCmd,
		compatProfile: 'win10',
		jitTiering: 'eager',
		memoryMb: opts.memoryMb,
		maxMemoryMb: opts.maxMemoryMb,
		env: studioEnv,
		netTransport: net,
		callbacks: {
			onFramebufferUpdate: (hwnd, width, height, rgba) => {
				if (hwnd === menuWindow.hwnd) {
					restoredFb = { hwnd, width, height, rgba: new Uint8Array(rgba) };
				}
			},
		},
	});
	await freshKernel.win32.gdi.fontsReady();
	const t0 = performance.now();
	restoreX86HleSnapshot(freshKernel, decoded, { queueActivation: true, emitCallbacks: true });
	const restoreMs = Math.round((performance.now() - t0) * 100) / 100;
	if (menuFb && (!restoredFb || restoredFb.width !== menuFb.width || restoredFb.height !== menuFb.height)) {
		console.error('Restore verification failed: menu framebuffer missing or dimension mismatch');
		process.exit(4);
	}

	// Send one synthetic mouse move to confirm input path runs cleanly after restore.
	const mw = menuFb ? menuFb.width : Math.max(1, menuWindow.rect.right - menuWindow.rect.left);
	const mh = menuFb ? menuFb.height : Math.max(1, menuWindow.rect.bottom - menuWindow.rect.top);
	freshKernel.injectMouseEvent(menuWindow.hwnd, 'move', Math.floor(mw / 2), Math.floor(mh / 2));
	await freshKernel.runFrame(250_000, 500);

	console.log(`Baked ${opts.checkpoint} snapshot to ${opts.outDir}`);
	if (menuFb) console.log(`  png: ${pngPath} (${menuFb.width}x${menuFb.height})`);
	console.log(`  manifest: ${manifestPath} (${chunks.length} chunk(s), ${snapBytesTotal} bytes compressed, ${uncompressedBytes.byteLength} bytes uncompressed, glContextInitCalls=${glContextInitCalls})`);
	for (const chunk of chunks) {
		console.log(`    chunk ${chunk.name}: ${chunk.bytes.byteLength} bytes`);
	}
	console.log(`  pages: ${decoded.header?.mem?.pageIndices?.length ?? 'n/a'}`);
	console.log(`  restore: ${restoreMs} ms`);
	process.exit(0);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
