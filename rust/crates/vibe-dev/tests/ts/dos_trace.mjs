// Runs DOS kernel and extender scenarios against src/dos/dosKernel.ts and
// src/dos/dosExtenders.ts on a real DosMemory, a register file with Cpu16's real-mode
// semantics and a stub BIOS, and prints one record per op as JSON. tests/dos_parity.rs
// replays the same scenarios on vibe_dev::dos_kernel and vibe_dev::dos_extenders.
//
// usage: TZ=UTC node dos_trace.mjs <scenarios.json>
//
// A scenario is { name, clock, kernel, ext, extOptions, simulate, ops }. Every record has
// `cpu` (registers after the op) and `tty` (bytes the BIOS teletype got during the op).
// ops:
//   { op: 'regs', set: { ax, eax, cs, ip, flags, ... } }   applied in key order
//   { op: 'cb', id }                    invokes HLE callback `id` (0x40-0x43, 0x50-0x53)
//   { op: 'poke', addr, bytes }         raw RAM
//   { op: 'peek', addr, len }           RAM bytes (len <= 64) or their FNV-1a hash
//   { op: 'mw', addr, bytes } / { op: 'mr', addr, len }   DosMemory write8 / read8 (MMIO, ROM)
//   { op: 'clock', ms }                 the wall clock new Date() sees
//   { op: 'a20', on }
//   { op: 'fs', fn, drive, path, bytes, attr, to }   host side drive access
//   { op: 'load', path, args, child }   kernel.loadProgram
//   { op: 'host', name, code, text }    registers a host program
//   { op: 'kstate' } / { op: 'xstate' } kernel or extender state
//   { op: 'parse', bytes }              parseMzHeader and parseNeHeader

import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fnv } from './adapters/util.mjs';

process.env.TZ = 'UTC';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

// new Date() and Date.now() read the scenario clock so mtimes and INT 21h 2Ah/2Ch are fixed
let clockMs = 0;
const RealDate = Date;
class FakeDate extends RealDate {
	constructor(...a) {
		if (a.length === 0) super(clockMs);
		else super(...a);
	}
	static now() {
		return clockMs;
	}
}
globalThis.Date = FakeDate;

const here = path.dirname(fileURLToPath(import.meta.url));
// VIBEOS_ROOT: the crate may be built from a copy outside the repository
const repo = process.env.VIBEOS_ROOT ? path.resolve(process.env.VIBEOS_ROOT) : path.resolve(here, '../../../../..');
const { DosMemory } = await import(path.join(repo, 'src/dos/memory.ts'));
const K = await import(path.join(repo, 'src/dos/dosKernel.ts'));
const X = await import(path.join(repo, 'src/dos/dosExtenders.ts'));

const FLAGS_MASK_16 = 0x7FD5;
const EFLAGS_MASK = 0x00277FD5;

// Cpu16's register file and accessors in real mode
class FakeCpu {
	constructor(memory) {
		this.memory = memory;
		this.regs = new Uint32Array(8);
		this.sregs = new Uint16Array(6);
		this.eip = 0;
		this.eflags = 2;
		this.halted = false;
		this.terminated = false;
		this.exitCode = 0;
	}
	get ip() { return this.eip & 0xFFFF; }
	set ip(v) { this.eip = v & 0xFFFF; }
	get flags() { return this.eflags & 0xFFFF; }
	set flags(v) { this.eflags = ((this.eflags & 0xFFFF0000) | ((v & FLAGS_MASK_16) | 2)) >>> 0; }
	setFlag(mask, on) {
		if (on) this.eflags = (this.eflags | mask) >>> 0;
		else this.eflags = (this.eflags & ~mask) >>> 0;
		this.eflags = ((this.eflags & EFLAGS_MASK) | 2) >>> 0;
	}
	setStacked(mask, on) {
		this.setFlag(mask, on);
		const off = (this.sp + 4) & 0xFFFF;
		let f = this.memory.readSeg16(this.sregs[2], off);
		if (on) f |= mask;
		else f &= ~mask;
		this.memory.writeSeg16(this.sregs[2], off, f);
	}
	setInterruptCarry(cf) { this.setStacked(1, cf); }
	setInterruptZero(zf) { this.setStacked(0x40, zf); }
	push16(v) {
		const sp = (this.sp - 2) & 0xFFFF;
		this.memory.write16(((this.sregs[2] << 4) + sp) >>> 0, v & 0xFFFF);
		this.sp = sp;
	}
}
const R16 = { ax: 0, cx: 1, dx: 2, bx: 3, sp: 4, bp: 5, si: 6, di: 7 };
for (const [n, i] of Object.entries(R16)) {
	Object.defineProperty(FakeCpu.prototype, n, {
		get() { return this.regs[i] & 0xFFFF; },
		set(v) { this.regs[i] = (this.regs[i] & 0xFFFF0000) | (v & 0xFFFF); },
	});
	Object.defineProperty(FakeCpu.prototype, 'e' + n, {
		get() { return this.regs[i] >>> 0; },
		set(v) { this.regs[i] = v >>> 0; },
	});
}
for (const [n, i] of Object.entries({ a: 0, c: 1, d: 2, b: 3 })) {
	Object.defineProperty(FakeCpu.prototype, n + 'l', {
		get() { return this.regs[i] & 0xFF; },
		set(v) { this.regs[i] = (this.regs[i] & 0xFFFFFF00) | (v & 0xFF); },
	});
	Object.defineProperty(FakeCpu.prototype, n + 'h', {
		get() { return (this.regs[i] >>> 8) & 0xFF; },
		set(v) { this.regs[i] = (this.regs[i] & 0xFFFF00FF) | ((v & 0xFF) << 8); },
	});
}
for (const [n, i] of Object.entries({ es: 0, cs: 1, ss: 2, ds: 3, fs: 4, gs: 5 })) {
	Object.defineProperty(FakeCpu.prototype, n, {
		get() { return this.sregs[i]; },
		set(v) { this.sregs[i] = v & 0xFFFF; },
	});
}

// PcBios surface the kernel uses
function makeBios(memory) {
	return {
		tty: [],
		dosExtenders: null,
		teletypeChar(b) { this.tty.push(b & 0xFF); },
		peekBiosKey() {
			const head = memory.read16(0x41A);
			const tail = memory.read16(0x41C);
			if (head === tail) return null;
			return memory.read16(0x400 + head);
		},
		popBiosKey() {
			const start = memory.read16(0x480);
			const end = memory.read16(0x482);
			const head = memory.read16(0x41A);
			const tail = memory.read16(0x41C);
			if (head === tail) return null;
			const word = memory.read16(0x400 + head);
			let next = head + 2;
			if (next >= end) next = start;
			memory.write16(0x41A, next);
			return word;
		},
	};
}

const cpuState = (cpu) => ({
	regs: Array.from(cpu.regs),
	sregs: Array.from(cpu.sregs),
	ip: cpu.ip,
	eflags: cpu.eflags >>> 0,
	halted: cpu.halted,
	terminated: cpu.terminated,
	exitCode: cpu.exitCode,
});

function fsState(f) {
	if (!(f instanceof K.MemoryDosFs)) return null;
	const entries = f.entries;
	return [...entries.keys()].sort().map((k) => {
		const e = entries.get(k);
		return [k, e.name, e.isDir, e.attributes, e.data.length, fnv(e.data), e.mtime.getTime()];
	});
}

function kernelState(k, memory) {
	const mcb = [];
	let seg = K.MCB_FIRST_SEG;
	for (let g = 0; g < 1024; g++) {
		const a = seg << 4;
		const type = memory.read8(a);
		if (type !== 0x4D && type !== 0x5A) break;
		const size = memory.read16(a + 3);
		mcb.push([seg, type, memory.read16(a + 1), size]);
		if (type === 0x5A) break;
		seg = seg + 1 + size;
	}
	return {
		currentDrive: k.currentDrive,
		currentPsp: k.currentPsp,
		dtaSeg: k.dtaSeg,
		dtaOff: k.dtaOff,
		allocStrategy: k.allocStrategy,
		lastExitCode: k.lastExitCode,
		verifyFlag: k.verifyFlag,
		breakCheck: k.breakCheck,
		maxHandles: k.maxHandles,
		cwd: [...k.cwdByDrive].sort((a, b) => a[0] - b[0]),
		drives: [...k.drives].sort((a, b) => a[0] - b[0]).map(([d, f]) => [d, fsState(f)]),
		handles: [...k.handles].sort((a, b) => a[0] - b[0]).map(([h, e]) => [h, {
			kind: e.kind, drive: e.drive, relPath: e.relPath, mode: e.mode, pos: e.pos,
			size: e.data.length, fnv: fnv(e.data), dirty: e.dirty, mtime: e.mtime.getTime(),
		}]),
		processStack: k.processStack.map((p) => ({
			regs: Array.from(p.regs), sregs: Array.from(p.sregs), ip: p.ip, flags: p.flags, pspSeg: p.pspSeg,
			dtaSeg: p.dtaSeg, dtaOff: p.dtaOff, childPspSeg: p.childPspSeg, childEnvSeg: p.childEnvSeg,
		})),
		findState: k.findState ? { names: k.findState.results.map((r) => r.name), index: k.findState.index } : null,
		mcb,
	};
}

function extState(x, memory) {
	const xms = x.xms;
	const ems = x.ems;
	const dpmi = x.dpmi;
	const byKey = (m) => [...m].sort((a, b) => a[0] - b[0]);
	const pageHash = (pages) => {
		const all = new Uint8Array(pages.length * X.EMS_PAGE_SIZE);
		pages.forEach((p, i) => all.set(p, i * X.EMS_PAGE_SIZE));
		return fnv(all);
	};
	return {
		xms: {
			embs: byKey(xms.embs).map(([h, e]) => [h, e.basePhys, e.sizeBytes, e.lockCount]),
			nextHandle: xms.nextHandle,
			hmaAllocated: xms.hmaAllocated,
			globalA20: xms.globalA20,
			localA20Count: xms.localA20Count,
			umbs: [...xms.umbs.values()].sort((a, b) => a.seg - b.seg).map((u) => [u.seg, u.paragraphs]),
			entrySeg: xms.entrySeg,
			entryOff: xms.entryOff,
			a20: memory.a20Enabled,
		},
		ems: {
			handles: [...ems.handles.values()].map((h) => [h.handle, Array.from(h.name), h.pages.length, pageHash(h.pages)]),
			slots: ems.physSlots.map((s) => [s.handle, s.logicalPage]),
			savedMaps: byKey(ems.savedMaps).map(([id, m]) => [id, m.map((e) => [e.handle, e.logicalPage])]),
			nextHandle: ems.nextHandle,
		},
		dpmi: {
			descriptors: byKey(dpmi.descriptors).map(([, d]) => [d.selector, d.base, d.limit, d.access, d.extFlags]),
			dosBlocks: byKey(dpmi.dosBlocks).map(([s, b]) => [s, b.seg, b.paragraphs]),
			memBlocks: byKey(dpmi.memBlocks).map(([h, b]) => [h, b.base, b.size]),
			pmIntVectors: byKey(dpmi.pmIntVectors).map(([v, x]) => [v, x.sel, x.off]),
			excVectors: byKey(dpmi.excVectors).map(([v, x]) => [v, x.sel, x.off]),
			nextLdtIdx: dpmi.nextLdtIdx,
			nextMemHandle: dpmi.nextMemHandle,
			protectedModeActive: dpmi.protectedModeActive,
			entrySeg: dpmi.entrySeg,
			entryOff: dpmi.entryOff,
		},
	};
}

const jsonHeader = (h) => (h ? { ...h } : null);

function runScenario(sc) {
	clockMs = sc.clock ?? 0;
	const memory = new DosMemory({ memoryMb: 16 });
	memory.ram.fill(0);
	memory.a20Enabled = true;
	const cpu = new FakeCpu(memory);
	const bios = makeBios(memory);
	const kernel = sc.kernel === false ? null : new K.DosKernel(memory, bios);
	let ext = null;
	if (sc.ext) {
		const o = sc.extOptions ?? {};
		const dpmi = { ...(o.dpmi ?? {}) };
		if (sc.simulate) {
			dpmi.onSimulateRealModeInt = (n, r) => {
				r.eax = (r.eax + n) >>> 0;
				r.flags ^= 1;
				r.es = (r.es + 1) & 0xFFFF;
			};
		}
		ext = new X.DosExtenders(memory, { xms: o.xms, ems: o.ems, dpmi });
		ext.install();
		bios.dosExtenders = ext;
	}
	const out = [];
	for (const op of sc.ops) {
		const rec = { op: op.op };
		switch (op.op) {
			case 'regs':
				for (const [k, v] of Object.entries(op.set)) cpu[k] = v;
				break;
			case 'cb':
				if (!memory.invokeCallback(op.id, cpu)) throw new Error(`no callback ${op.id}`);
				break;
			case 'poke':
				memory.ram.set(op.bytes, op.addr);
				break;
			case 'peek': {
				const b = memory.ram.subarray(op.addr, op.addr + op.len);
				rec.value = op.len <= 64 ? Array.from(b) : fnv(b);
				break;
			}
			case 'mw':
				op.bytes.forEach((b, i) => memory.write8(op.addr + i, b));
				break;
			case 'mr': {
				const v = [];
				for (let i = 0; i < op.len; i++) v.push(memory.read8(op.addr + i));
				rec.value = v;
				break;
			}
			case 'clock':
				clockMs = op.ms;
				break;
			case 'a20':
				memory.a20Enabled = op.on;
				break;
			case 'fs': {
				const letter = op.drive ?? 'C';
				if (op.fn === 'mount') {
					kernel.mountDrive(letter, new K.MemoryDosFs());
					break;
				}
				const f = kernel.drives.get(letter.charCodeAt(0) - 65);
				if (op.fn === 'write') rec.value = f.writeFile(op.path, Uint8Array.from(op.bytes), op.attr);
				else if (op.fn === 'mkdir') rec.value = f.mkdir(op.path);
				else if (op.fn === 'read') {
					const d = f.readFile(op.path);
					rec.value = d ? Array.from(d) : null;
				} else if (op.fn === 'list') {
					const l = f.listDir(op.path);
					rec.value = l ? l.map((e) => [e.name, e.size, e.attributes, e.mtime.getTime()]) : null;
				} else throw new Error(`fs ${op.fn}`);
				break;
			}
			case 'load': {
				const r = kernel.loadProgram(op.path, op.args ?? '', cpu, op.child ?? false);
				rec.value = [r.ok, r.errorCode, r.pspSeg];
				break;
			}
			case 'host': {
				const text = op.text;
				const code = op.code;
				kernel.hostPrograms.set(op.name, (args, k) => {
					k.writeConsole(`${text}[${args}]\n`);
					return code;
				});
				break;
			}
			case 'kstate':
				rec.value = kernelState(kernel, memory);
				break;
			case 'xstate':
				rec.value = extState(ext, memory);
				break;
			case 'parse': {
				const b = Uint8Array.from(op.bytes);
				rec.value = [jsonHeader(K.parseMzHeader(b)), jsonHeader(K.parseNeHeader(b))];
				break;
			}
			default:
				throw new Error(`unknown op ${op.op}`);
		}
		rec.cpu = cpuState(cpu);
		rec.tty = bios.tty;
		bios.tty = [];
		out.push(rec);
	}
	return out;
}

const result = {};
for (const file of process.argv.slice(2)) {
	for (const sc of JSON.parse(fs.readFileSync(file, 'utf8'))) {
		result[sc.name] = runScenario(sc);
	}
}
process.stdout.write(JSON.stringify(result));
