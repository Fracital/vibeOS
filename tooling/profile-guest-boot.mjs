#!/usr/bin/env -S node --experimental-transform-types
// Profiles a Windows guest boot or snapshot resume in Node and ranks the PE modules that
// spend guest instructions, host wall time and disk reads before the desktop settles.
// Uses src/dos/bootProfiler.ts (EIP/RIP sampling per Cpu16.run slice) and
// src/dos/ntfsExtentMap.ts (disk sectors charged to NTFS files).
//
//   node --experimental-transform-types tooling/profile-guest-boot.mjs --os tiny7 \
//     --resume /tmp/claude-1000/vibeos-bootprof/tiny7.vds.br --json out.json
//   node --experimental-transform-types tooling/profile-guest-boot.mjs --os tiny7 --cold \
//     --plan tooling/data/startup-rewrite-tiny7.json --save-state /tmp/claude-1000/x.vds.br
//
// Stop points: "desktop" is the first time the screen is a graphics mode at least the
// preset size and unchanged for --stable checks 2M guest instructions apart; "settled" is
// the first time after that when the guest was idle (HLT) for at least --idle of the
// instruction budget over the last --idle-window frames. The run ends at settled or at
// --max-insns / --time-limit.
//
// --plan FILE applies a startup rewrite plan (tooling/startup-rewrite.mjs) to the disk
// overlay before boot; repeat it to apply several plans in order. --verify-input clicks the
// Start button and presses keys after settling and checks the screen reacts, then saves PNGs
// next to --json.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { VibeDosMachine } = await import('../src/dos/vibeDos.ts');
const { WispNetworkStack } = await import('../src/dos/wispNet.ts');
const { BootProfiler, formatProfileTable } = await import('../src/dos/bootProfiler.ts');
const ntfs = await import('../src/dos/ntfsExtentMap.ts');
const { applyStartupPlan } = await import('./startup-rewrite.mjs');

export const PROFILE_PRESETS = {
	tiny7: { label: 'Windows 7 (Tiny 7 x86)', url: 'https://pages.eli.gift/vibedos/tiny7-x86.img', totalSize: 34_359_738_368, memoryMb: 1024, cpuCount: 1, minWidth: 800, minHeight: 600, minNonBlack: 0.25 },
	tiny81: { label: 'Windows 8.1 (Tiny 8.1 x86)', url: 'https://pages.eli.gift/vibedos/tiny81-x86.img', totalSize: 12_884_901_888, memoryMb: 1536, cpuCount: 4, minWidth: 800, minHeight: 600, minNonBlack: 0.2 },
	tiny10: { label: 'Windows 10 (Tiny 10 x86)', url: 'https://pages.eli.gift/vibedos/tiny10-x86.img', totalSize: 4_294_967_296, memoryMb: 1536, cpuCount: 1, minWidth: 800, minHeight: 600, minNonBlack: 0.15 },
	tiny11: { label: 'Windows 11 (Tiny 11 x64)', url: 'https://pages.eli.gift/vibedos/tiny11-x64.img', totalSize: 21_474_836_480, memoryMb: 2048, cpuCount: 4, minWidth: 800, minHeight: 600, minNonBlack: 0.15 },
	winxp: { label: 'Windows XP (SandboXP)', url: 'https://pages.eli.gift/vibedos/images/xp.img', totalSize: 2_684_215_296, memoryMb: 256, cpuCount: 2, minWidth: 800, minHeight: 600, minNonBlack: 0.25 },
	// i.copy.sh serves this image as one file per chunk named <start>-<end>.img (end exclusive)
	win2k: { label: 'Windows 2000', url: 'https://i.copy.sh/windows2k-v2/', parts: true, totalSize: 2_147_483_648, memoryMb: 256, cpuCount: 2, minWidth: 640, minHeight: 480, minNonBlack: 0.25 },
};

const CHUNK = 262_144;
const SECTOR = 512;

class CachedImageDisk {
	constructor(osKey, preset, cacheDir) {
		this.url = preset.url;
		this.parts = Boolean(preset.parts);
		this.sizeBytes = preset.totalSize;
		this.readOnly = false;
		this.dir = `${cacheDir}/${osKey}`;
		mkdirSync(this.dir, { recursive: true });
		this.mem = new Map();
		this.cow = new Map();
		this.fetched = 0;
	}

	chunk(i) {
		const hit = this.mem.get(i);
		if (hit) {
			this.mem.delete(i);
			this.mem.set(i, hit);
			return hit;
		}
		const file = `${this.dir}/chunk-${i}.bin`;
		let bytes = null;
		if (existsSync(file)) {
			const b = readFileSync(file);
			if (b.byteLength === CHUNK) bytes = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
		}
		if (!bytes) {
			const tmp = `${file}.${process.pid}.tmp`;
			const start = i * CHUNK;
			const end = Math.min(this.sizeBytes - 1, start + CHUNK - 1);
			const src = this.parts ? ['-o', tmp, `${this.url}${start}-${end + 1}.img`] : ['-r', `${start}-${end}`, '-o', tmp, this.url];
			execFileSync('curl', ['-fsSL', '--retry', '3', '--connect-timeout', '15', '--max-time', '60', ...src]);
			const got = readFileSync(tmp);
			bytes = new Uint8Array(CHUNK);
			bytes.set(got.subarray(0, CHUNK));
			writeFileSync(tmp, bytes);
			renameSync(tmp, file);
			this.fetched++;
		}
		this.mem.set(i, bytes);
		while (this.mem.size > 768) this.mem.delete(this.mem.keys().next().value);
		return bytes;
	}

	readSectors(lba, count) {
		const out = new Uint8Array(count * SECTOR);
		for (let s = 0; s < count; s++) {
			const cur = lba + s;
			const cow = this.cow.get(cur);
			if (cow) {
				out.set(cow, s * SECTOR);
				continue;
			}
			const byte = cur * SECTOR;
			if (byte >= this.sizeBytes) continue;
			const c = Math.floor(byte / CHUNK);
			const off = byte - c * CHUNK;
			out.set(this.chunk(c).subarray(off, off + SECTOR), s * SECTOR);
		}
		return out;
	}

	writeSectors(lba, src) {
		const n = Math.floor(src.byteLength / SECTOR);
		for (let i = 0; i < n; i++) this.cow.set(lba + i, src.slice(i * SECTOR, (i + 1) * SECTOR));
	}

	clearDirtySectors() {
		this.cow.clear();
	}

	exportDirtySectors() {
		return [...this.cow.entries()].sort((a, b) => a[0] - b[0]).map(([lba, data]) => ({ lba, data: new Uint8Array(data) }));
	}

	importDirtySectors(sectors) {
		this.cow.clear();
		for (const e of sectors) this.cow.set(e.lba, new Uint8Array(e.data));
	}
}

function parseCount(raw) {
	const m = String(raw).replace(/_/g, '').match(/^(\d+(?:\.\d+)?)([kmgb])?$/i);
	if (!m) return Number(raw);
	const k = { k: 1e3, m: 1e6, g: 1e9, b: 1e9 }[(m[2] || '').toLowerCase()] ?? 1;
	return Math.floor(Number(m[1]) * k);
}

function parseArgs(argv) {
	const o = {
		os: 'tiny7',
		resume: null,
		cold: false,
		cacheDir: '/tmp/vibedos-cache',
		json: null,
		plan: [],
		saveState: null,
		maxInsns: 60e9,
		timeLimit: 1800,
		frame: 50_000,
		stable: 20,
		idle: 0.85,
		idleWindow: 400,
		settleCap: 30e9,
		verifyInput: false,
		top: 40,
	};
	for (let i = 2; i < argv.length; i++) {
		const a = argv[i];
		const v = () => argv[++i];
		if (a === '--os') o.os = v();
		else if (a === '--resume') o.resume = v();
		else if (a === '--cold') o.cold = true;
		else if (a === '--cache-dir') o.cacheDir = v();
		else if (a === '--json') o.json = v();
		else if (a === '--plan') o.plan.push(v());
		else if (a === '--save-state') o.saveState = v();
		else if (a === '--max-insns') o.maxInsns = parseCount(v());
		else if (a === '--settle-cap') o.settleCap = parseCount(v());
		else if (a === '--time-limit') o.timeLimit = Number(v());
		else if (a === '--frame') o.frame = parseCount(v());
		else if (a === '--stable') o.stable = Number(v());
		else if (a === '--idle') o.idle = Number(v());
		else if (a === '--idle-window') o.idleWindow = Number(v());
		else if (a === '--verify-input') o.verifyInput = true;
		else if (a === '--top') o.top = Number(v());
	}
	if (!o.resume && !o.cold) throw new Error('pass --resume STATE or --cold');
	return o;
}

function frameHash(frame) {
	let h = 0x811c9dc5;
	let nonBlack = 0;
	const px = frame.rgba;
	for (let i = 0; i < px.length; i += 4) {
		if (px[i] | px[i + 1] | px[i + 2]) nonBlack++;
		if ((i & 63) === 0) {
			h = Math.imul(h ^ px[i], 0x01000193) >>> 0;
			h = Math.imul(h ^ px[i + 1], 0x01000193) >>> 0;
			h = Math.imul(h ^ px[i + 2], 0x01000193) >>> 0;
		}
	}
	return { hash: h, nonBlack: nonBlack / Math.max(1, frame.width * frame.height) };
}

function frameDiff(a, b) {
	if (a.width !== b.width || a.height !== b.height) return 1;
	let diff = 0;
	for (let i = 0; i < a.rgba.length; i += 4) {
		if (a.rgba[i] !== b.rgba[i] || a.rgba[i + 1] !== b.rgba[i + 1] || a.rgba[i + 2] !== b.rgba[i + 2]) diff++;
	}
	return diff / (a.width * a.height);
}

function encodePng(frame) {
	const crcTable = new Uint32Array(256).map((_, n) => {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c >>> 0;
	});
	const crc = (buf) => {
		let c = 0xffffffff;
		for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
		return (c ^ 0xffffffff) >>> 0;
	};
	const chunk = (type, data) => {
		const len = Buffer.alloc(4);
		len.writeUInt32BE(data.length);
		const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
		const c = Buffer.alloc(4);
		c.writeUInt32BE(crc(td));
		return Buffer.concat([len, td, c]);
	};
	const { width: w, height: h, rgba } = frame;
	const raw = Buffer.alloc(h * (1 + w * 3));
	for (let y = 0; y < h; y++) {
		raw[y * (1 + w * 3)] = 0;
		for (let x = 0; x < w; x++) {
			const s = (y * w + x) * 4;
			const d = y * (1 + w * 3) + 1 + x * 3;
			raw[d] = rgba[s];
			raw[d + 1] = rgba[s + 1];
			raw[d + 2] = rgba[s + 2];
		}
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(w, 0);
	ihdr.writeUInt32BE(h, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function runFor(vm, budget, frame) {
	let done = 0;
	while (done < budget) {
		const r = vm.stepFrame(frame);
		done += frame;
		if (r.terminated) break;
	}
}

// click the Start button, then Escape, then Ctrl+Esc; each must change the screen
function verifyInput(vm, frame, outPrefix) {
	const before = vm.renderFrame();
	const snap = (f) => ({ width: f.width, height: f.height, rgba: new Uint8Array(f.rgba) });
	const base = snap(before);
	const h = base.height;
	vm.homeAndSyncMouse(18, h - 14, 0);
	runFor(vm, 20e6, frame);
	vm.setMouseState(18, h - 14, 1);
	runFor(vm, 5e6, frame);
	vm.setMouseState(18, h - 14, 0);
	runFor(vm, 400e6, frame);
	const afterClick = snap(vm.renderFrame());
	const clickDiff = frameDiff(base, afterClick);
	// escape closes the start menu
	vm.injectHardwareScancode(0x01);
	vm.injectHardwareScancode(0x81);
	runFor(vm, 300e6, frame);
	const afterEsc = snap(vm.renderFrame());
	const escDiff = frameDiff(afterClick, afterEsc);
	// ctrl+esc opens it again from the keyboard
	for (const sc of [0x1d, 0x01, 0x81, 0x9d]) vm.injectHardwareScancode(sc);
	runFor(vm, 400e6, frame);
	const afterKey = snap(vm.renderFrame());
	const keyDiff = frameDiff(afterEsc, afterKey);
	for (const sc of [0x01, 0x81]) vm.injectHardwareScancode(sc);
	runFor(vm, 200e6, frame);
	if (outPrefix) {
		writeFileSync(`${outPrefix}-0-desktop.png`, encodePng(base));
		writeFileSync(`${outPrefix}-1-click-start.png`, encodePng(afterClick));
		writeFileSync(`${outPrefix}-2-esc.png`, encodePng(afterEsc));
		writeFileSync(`${outPrefix}-3-ctrl-esc.png`, encodePng(afterKey));
	}
	const ok = clickDiff > 0.01 && escDiff > 0.01 && keyDiff > 0.01;
	return { ok, clickDiff, escDiff, keyDiff };
}

function describeFiles(vol, read, names) {
	const byName = new Map();
	for (const f of vol.files.values()) {
		if (f.isDir) continue;
		const n = f.name.toLowerCase();
		if (!names.has(n)) continue;
		const p = ntfs.ntfsPath(vol, f.record).toLowerCase();
		// prefer the copy the loader maps: system32, then drivers, then anything outside winsxs
		const rank = p.includes('\\windows\\system32\\drivers\\') ? 1 : p.includes('\\windows\\system32\\') ? 0 : p.includes('\\winsxs\\') ? 3 : 2;
		const prev = byName.get(n);
		if (!prev || rank < prev.rank) byName.set(n, { rank, file: f, path: p });
	}
	const out = new Map();
	for (const [n, { file, path }] of byName) {
		let desc = '';
		try {
			const bytes = ntfs.ntfsReadFile(vol, read, file, 8 * 1024 * 1024);
			desc = bytes ? (ntfs.peFileDescription(bytes) ?? '') : '';
		} catch {
			desc = '';
		}
		out.set(n, { path, desc });
	}
	return out;
}

async function main() {
	const opts = parseArgs(process.argv);
	const preset = PROFILE_PRESETS[opts.os];
	if (!preset) throw new Error(`unknown --os ${opts.os}`);
	const disk = new CachedImageDisk(opts.os, preset, opts.cacheDir);
	const vm = new VibeDosMachine({ memoryMb: preset.memoryMb, cpuCount: preset.cpuCount });
	const net = new WispNetworkStack(vm.nic, {
		webSocketFactory: () => ({ binaryType: 'arraybuffer', readyState: 3, onopen: null, onmessage: null, onerror: null, onclose: null, send() {}, close() {} }),
	});
	if (!vm.bootDiskImage(disk, 0x80)) throw new Error('boot failed');
	const rawRead = disk.readSectors.bind(disk);

	let planResult = null;
	if (opts.resume) {
		const buf = readFileSync(opts.resume);
		const raw = opts.resume.endsWith('.br') ? new Uint8Array(zlib.brotliDecompressSync(buf)) : new Uint8Array(buf);
		vm.restoreState(raw);
		vm.cpu.halted = false;
		vm.cpu.x64.halted = false;
		vm.cpu.lastX64Fault = null;
	}
	if (opts.plan.length) {
		if (opts.resume) console.log('  note: --plan with --resume edits the disk only; the resumed RAM keeps the old registry');
		// plans apply in command line order (a startup rewrite plan, then a boot accelerator plan)
		planResult = opts.plan.flatMap((file) => applyStartupPlan(disk, JSON.parse(readFileSync(file, 'utf8')), { log: (m) => console.log(`  plan: ${m}`) }));
	}

	const profiler = new BootProfiler(vm.memory.ram, { recordDiskReads: true });
	profiler.attachCpu(vm.cpu);
	for (const ap of vm.apCpus) profiler.attachCpu(ap);
	profiler.attachDisk(disk);

	const t0 = performance.now();
	let budget = 0;
	let lastHash = -1;
	let stableCount = 0;
	let desktop = null;
	let settled = null;
	const window = [];
	let windowRetired = 0;
	let lastLog = t0;
	let stop = 'maxInsns';
	while (budget < opts.maxInsns) {
		const before = profiler.totalInsns;
		const r = vm.stepFrame(opts.frame);
		budget += opts.frame;
		const retired = profiler.totalInsns - before;
		window.push(retired);
		windowRetired += retired;
		if (window.length > opts.idleWindow) windowRetired -= window.shift();
		if (r.terminated) {
			stop = 'terminated';
			break;
		}
		const now = performance.now();
		if ((now - t0) / 1000 > opts.timeLimit) {
			stop = 'timeLimit';
			break;
		}
		if (!desktop && budget % 2_000_000 < opts.frame) {
			const size = vm.getScreenSize();
			if (size.width >= preset.minWidth && size.height >= preset.minHeight) {
				const st = frameHash(vm.renderFrame());
				if (st.nonBlack >= preset.minNonBlack && st.hash === lastHash) {
					if (++stableCount >= opts.stable) {
						desktop = { insns: profiler.totalInsns, budget, wallMs: now - t0 };
						console.log(`  desktop at ${(profiler.totalInsns / 1e9).toFixed(2)}G retired, ${((now - t0) / 1000).toFixed(1)}s`);
					}
				} else {
					lastHash = st.hash;
					stableCount = 0;
				}
			}
		}
		if (desktop && !settled && window.length >= opts.idleWindow) {
			const idle = 1 - windowRetired / (window.length * opts.frame);
			if (idle >= opts.idle) {
				settled = { insns: profiler.totalInsns, budget, wallMs: now - t0 };
				console.log(`  settled at ${(profiler.totalInsns / 1e9).toFixed(2)}G retired, ${((now - t0) / 1000).toFixed(1)}s (idle ${(idle * 100).toFixed(0)}%)`);
				stop = 'settled';
				break;
			}
			if (profiler.totalInsns - desktop.insns > opts.settleCap) {
				stop = 'settleCap';
				break;
			}
		}
		if (now - lastLog > 10000) {
			lastLog = now;
			const rep = profiler.report();
			const top = rep.rows.slice(0, 6).map((x) => `${x.module} ${x.insnPct.toFixed(0)}%`).join(', ');
			const procs = rep.processes.slice(0, 4).map((x) => `${x.process} ${x.insnPct.toFixed(0)}%`).join(', ');
			const idle = window.length ? 1 - windowRetired / (window.length * opts.frame) : 0;
			console.log(`  ${((now - t0) / 1000).toFixed(0)}s retired=${(profiler.totalInsns / 1e9).toFixed(2)}G idle=${(idle * 100).toFixed(0)}% disk=${(profiler.diskBytes / 1048576).toFixed(0)}MiB fetched=${disk.fetched} | ${top} | user: ${procs}`);
		}
	}
	const wallSec = (performance.now() - t0) / 1000;
	profiler.enabled = false;

	// charge disk reads to NTFS files, then fold files into module names
	const tMap = performance.now();
	const fileCharges = new Map();
	const volumes = [];
	for (const lba of ntfs.findNtfsPartitions(rawRead)) {
		try {
			const vol = ntfs.readNtfsVolume(rawRead, lba);
			volumes.push({ vol, index: new ntfs.NtfsExtentIndex(vol) });
		} catch (e) {
			console.log(`  ntfs at lba ${lba}: ${e.message}`);
		}
	}
	const perVolume = volumes.map(() => new Map());
	for (const d of profiler.diskReads) {
		let vi = volumes.findIndex(({ vol }, i) => d.lba >= vol.partitionLba && (i === volumes.length - 1 || d.lba < volumes[i + 1].vol.partitionLba));
		if (vi < 0) continue;
		volumes[vi].index.charge(d.lba, d.count, d.ms, perVolume[vi]);
	}
	const files = [];
	volumes.forEach(({ vol }, vi) => {
		for (const [rec, c] of perVolume[vi]) {
			const path = rec < 0 ? '(ntfs metadata / free space)' : ntfs.ntfsPath(vol, rec);
			files.push({ path, ...c });
		}
	});
	files.sort((a, b) => b.bytes - a.bytes);
	const diskByModule = new Map();
	for (const f of files) {
		const base = f.path.slice(f.path.lastIndexOf('\\') + 1).toLowerCase();
		if (!/\.(exe|dll|sys|drv|cpl|ocx|mui)$/.test(base)) continue;
		const key = base.endsWith('.mui') ? base.slice(0, -4) : base;
		const slot = diskByModule.get(key) ?? { bytes: 0, ms: 0 };
		slot.bytes += f.bytes;
		slot.ms += f.ms;
		diskByModule.set(key, slot);
	}
	const report = profiler.report(diskByModule);
	const names = new Set(report.rows.slice(0, opts.top).map((r) => r.module));
	const mainVol = volumes.find(({ vol }) => [...vol.files.values()].some((f) => f.name.toLowerCase() === 'ntoskrnl.exe'))?.vol ?? volumes[0]?.vol;
	const desc = mainVol ? describeFiles(mainVol, rawRead, names) : new Map();
	const mapSec = (performance.now() - tMap) / 1000;

	const head =
		`=== ${preset.label} ${opts.resume ? `resume ${opts.resume}` : 'cold boot'}${opts.plan.length ? ` + plan ${opts.plan.join(' + ')}` : ''} ===\n` +
		`stop=${stop} wall=${wallSec.toFixed(1)}s retired=${report.totalInsns.toLocaleString('en-US')} ` +
		`desktop=${desktop ? `${(desktop.insns / 1e9).toFixed(2)}G/${(desktop.wallMs / 1000).toFixed(1)}s` : 'no'} ` +
		`settled=${settled ? `${(settled.insns / 1e9).toFixed(2)}G/${(settled.wallMs / 1000).toFixed(1)}s` : 'no'} ` +
		`disk=${(report.diskBytes / 1048576).toFixed(1)}MiB in ${(report.diskMs / 1000).toFixed(2)}s samples=${report.samples} resolverProbes=${profiler.resolver.probes} (map ${mapSec.toFixed(1)}s)`;
	console.log(head);
	console.log(formatProfileTable(report, opts.top, (m) => desc.get(m)?.desc ?? ''));
	console.log('\nhot exports (nearest preceding export) in the top modules:');
	for (const r of report.rows.slice(0, 12)) {
		if (r.hot.length === 0) continue;
		console.log(`  ${r.module}: ${r.hot.slice(0, 6).map((h) => `${h.symbol} ${((100 * h.insns) / Math.max(1, r.insns)).toFixed(0)}%`).join(', ')}`);
	}
	console.log('\nprocesses (user mode):');
	for (const p of report.processes.slice(0, 15)) {
		console.log(`  ${p.process.padEnd(28)} ${p.insns.toLocaleString('en-US').padStart(15)} ${p.insnPct.toFixed(2).padStart(6)}%`);
	}
	console.log('\nfiles by disk bytes:');
	for (const f of files.slice(0, 25)) {
		console.log(`  ${(f.bytes / 1024).toFixed(0).padStart(8)} KiB ${String(f.reads).padStart(6)} reads ${f.ms.toFixed(0).padStart(6)} ms  ${f.path}`);
	}

	const writeJson = (verify) => {
		if (opts.json) {
			mkdirSync(dirname(resolve(opts.json)), { recursive: true });
			writeFileSync(
				opts.json,
				JSON.stringify(
					{
						os: opts.os,
						mode: opts.resume ? 'resume' : 'cold',
						source: opts.resume ?? preset.url,
						plan: opts.plan,
						planResult,
						stop,
						wallSec,
						desktop,
						settled,
						verify,
						totals: { insns: report.totalInsns, wallMs: report.totalWallMs, idleWallMs: report.idleWallMs, diskBytes: report.diskBytes, diskMs: report.diskMs, samples: report.samples },
						modules: report.rows.slice(0, 200).map((r) => ({ ...r, path: desc.get(r.module)?.path ?? null, what: desc.get(r.module)?.desc ?? null })),
						processes: report.processes.slice(0, 50),
						files: files.slice(0, 300),
					},
					null,
					'\t',
				),
			);
			console.log(`\njson: ${opts.json}`);
		}
	};
	writeJson(null);
	if (opts.json) writeFileSync(opts.json.replace(/\.json$/, '-final.png'), encodePng(vm.renderFrame()));

	// the input check runs after the report so a slow check never loses the table
	if (opts.verifyInput && (stop === 'settled' || desktop)) {
		const verify = verifyInput(vm, opts.frame, opts.json ? opts.json.replace(/\.json$/, '') : null);
		console.log(`input check: ${verify.ok ? 'OK' : 'FAILED'} click=${(verify.clickDiff * 100).toFixed(1)}% esc=${(verify.escDiff * 100).toFixed(1)}% ctrl+esc=${(verify.keyDiff * 100).toFixed(1)}%`);
		writeJson(verify);
	}

	if (opts.saveState) {
		const sparse = vm.saveState();
		const br = zlib.brotliCompressSync(sparse, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } });
		mkdirSync(dirname(resolve(opts.saveState)), { recursive: true });
		writeFileSync(opts.saveState, br);
		console.log(`state: ${opts.saveState} (${(br.byteLength / 1048576).toFixed(1)} MiB, ${disk.cow.size} dirty sectors)`);
	}
	net.close?.();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	await main();
}
