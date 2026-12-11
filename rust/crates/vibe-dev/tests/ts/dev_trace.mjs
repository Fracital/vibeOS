// Runs device scenarios against the TypeScript device models in src/dos/ and prints, per
// scenario, one record per op (read values, RAM hashes, exportState, interrupt events) as
// JSON. tests/dev_parity.rs replays the same scenarios on the Rust ports and compares.
//
// usage: node dev_trace.mjs <scenarios.json> [<scenarios.json> ...]
//
// A scenario is { name, device, ops }. `device` names an adapter in adapters/<device>.mjs,
// whose default export is `async (ctx) => ({ dev, call(op) })`: it builds the TS device,
// attaches it to the fake DosMemory below and answers device specific `call` ops. Adapters
// must not import this file: it is still inside its top-level await when they load, so the
// import never settles and node exits with code 13. Shared helpers live in adapters/util.mjs.
//
// ops (every record carries `irq`, the interrupt events raised since the previous op):
//   { op: 'out', port, size, value }        port write (size 1, 2, 4)
//   { op: 'in', port, size }                port read, records value
//   { op: 'mw', addr, size, value }         MMIO or RAM write through the memory bus
//   { op: 'mr', addr, size }                MMIO or RAM read, records value
//   { op: 'poke', addr, bytes } / { op: 'poke', addr, len, mul, add, shift }   RAM fill
//   { op: 'peek', addr, len }               records RAM bytes (len <= 64) or their FNV-1a hash
//   { op: 'state' }                         records the device exportState()
//   { op: 'call', fn, ... }                 adapter specific, records what call() returns

import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fnv, pattern } from './adapters/util.mjs';

// src/dos imports its siblings without the .ts extension
registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const here = path.dirname(fileURLToPath(import.meta.url));
// VIBEOS_ROOT: the crate may be built from a copy outside the repository
export const repo = process.env.VIBEOS_ROOT ? path.resolve(process.env.VIBEOS_ROOT) : path.resolve(here, '../../../../..');
const RAM_SIZE = 16 * 1024 * 1024;

export { fnv, pattern };

// typed arrays become plain arrays, bigints numbers (or strings past 2^53), Maps objects, so
// exportState compares structurally with the Rust serde_json values
export function normalize(v) {
	if (v === undefined) return null;
	if (typeof v === 'bigint') return v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= -BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
	if (typeof v === 'number') return Number.isFinite(v) ? v : null;
	if (v === null || typeof v !== 'object') return v;
	if (ArrayBuffer.isView(v)) return Array.from(v, (x) => normalize(x));
	if (Array.isArray(v)) return v.map(normalize);
	if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [String(k), normalize(x)]));
	if (v instanceof Set) return [...v].map(normalize);
	const out = {};
	for (const k of Object.keys(v)) {
		if (typeof v[k] === 'function') continue;
		out[k] = normalize(v[k]);
	}
	return out;
}

// The DosMemory surface devices touch, with memory.ts's decode and width fallback rules.
export class FakeMemory {
	constructor() {
		this.ram = new Uint8Array(RAM_SIZE);
		this.ramSize = RAM_SIZE;
		this.ioPortRanges = [];
		this.mmioRegions = [];
		this.irq = [];
		this.a20Enabled = true;
		this.onIrq = null;
	}
	registerIoPortRange(s, e, h) {
		this.ioPortRanges.push({ start: s & 0xFFFF, end: e & 0xFFFF, handler: h });
	}
	unregisterIoPortRange(s, e) {
		const i = this.ioPortRanges.findIndex((r) => r.start === (s & 0xFFFF) && r.end === (e & 0xFFFF));
		if (i < 0) return false;
		this.ioPortRanges.splice(i, 1);
		return true;
	}
	registerMmio(base, size, handler) {
		const start = base >>> 0;
		this.mmioRegions.push({ base: start, end: start + (size >>> 0), handler });
	}
	unregisterMmio(base) {
		const i = this.mmioRegions.findIndex((r) => r.base === base >>> 0);
		if (i < 0) return false;
		this.mmioRegions.splice(i, 1);
		return true;
	}
	raiseIrq(n) {
		this.irq.push(['raise', n]);
		this.onIrq?.(n);
	}
	lowerIrq(n) {
		this.irq.push(['lower', n]);
	}
	findIo(port) {
		for (const r of this.ioPortRanges) if (port >= r.start && port <= r.end) return r.handler;
		return null;
	}
	findMmio(a) {
		for (const r of this.mmioRegions) if (a >= r.base && a < r.end) return r;
		return null;
	}
	in8(port) {
		port &= 0xFFFF;
		const io = this.findIo(port);
		return io && io.in8 ? io.in8(port) & 0xFF : 0xFF;
	}
	out8(port, v) {
		port &= 0xFFFF;
		const io = this.findIo(port);
		if (io && io.out8) io.out8(port, v & 0xFF);
	}
	in16(port) {
		port &= 0xFFFF;
		const io = this.findIo(port);
		if (io && io.in16) return io.in16(port) & 0xFFFF;
		return this.in8(port) | (this.in8((port + 1) & 0xFFFF) << 8);
	}
	out16(port, value) {
		port &= 0xFFFF;
		const v = value & 0xFFFF;
		const io = this.findIo(port);
		if (io && io.out16) {
			io.out16(port, v);
			return;
		}
		this.out8(port, v & 0xFF);
		this.out8((port + 1) & 0xFFFF, v >> 8);
	}
	in32(port) {
		port &= 0xFFFF;
		const io = this.findIo(port);
		if (io && io.in32) return io.in32(port) >>> 0;
		return (this.in16(port) | (this.in16((port + 2) & 0xFFFF) << 16)) >>> 0;
	}
	out32(port, value) {
		port &= 0xFFFF;
		const v = value >>> 0;
		const io = this.findIo(port);
		if (io && io.out32) {
			io.out32(port, v);
			return;
		}
		this.out16(port, v & 0xFFFF);
		this.out16((port + 2) & 0xFFFF, v >>> 16);
	}
	readPhys8(a) {
		a >>>= 0;
		const m = this.findMmio(a);
		if (m) return m.handler.read8(a - m.base) & 0xFF;
		return a < this.ram.length ? this.ram[a] : 0xFF;
	}
	writePhys8(a, v) {
		a >>>= 0;
		const m = this.findMmio(a);
		if (m) {
			m.handler.write8(a - m.base, v & 0xFF);
			return;
		}
		if (a < this.ram.length) this.ram[a] = v & 0xFF;
	}
	readPhys16(a) {
		a >>>= 0;
		const m = this.findMmio(a);
		if (m && m.handler.read16 && a + 2 <= m.end) return m.handler.read16(a - m.base) & 0xFFFF;
		return this.readPhys8(a) | (this.readPhys8(a + 1) << 8);
	}
	writePhys16(a, v) {
		a >>>= 0;
		const m = this.findMmio(a);
		if (m && m.handler.write16 && a + 2 <= m.end) {
			m.handler.write16(a - m.base, v & 0xFFFF);
			return;
		}
		this.writePhys8(a, v & 0xFF);
		this.writePhys8(a + 1, (v >> 8) & 0xFF);
	}
	readPhys32(a) {
		a >>>= 0;
		const m = this.findMmio(a);
		if (m && m.handler.read32 && a + 4 <= m.end) return m.handler.read32(a - m.base) >>> 0;
		let v = 0;
		for (let i = 0; i < 4; i++) v |= this.readPhys8(a + i) << (i * 8);
		return v >>> 0;
	}
	writePhys32(a, v) {
		a >>>= 0;
		const m = this.findMmio(a);
		if (m && m.handler.write32 && a + 4 <= m.end) {
			m.handler.write32(a - m.base, v >>> 0);
			return;
		}
		for (let i = 0; i < 4; i++) this.writePhys8(a + i, (v >>> (i * 8)) & 0xFF);
	}
	// memory.ts names for the same plain physical accesses
	readPhysFast8(a) { return this.readPhys8(a); }
	writePhysFast8(a, v) { this.writePhys8(a, v); }
	readPhysFast16(a) { return this.readPhys16(a); }
	writePhysFast16(a, v) { this.writePhys16(a, v); }
	readPhysFast32(a) { return this.readPhys32(a); }
	writePhysFast32(a, v) { this.writePhys32(a, v); }
	read8(a) { return this.readPhys8(a); }
	write8(a, v) { this.writePhys8(a, v); }
	read16(a) { return this.readPhys16(a); }
	write16(a, v) { this.writePhys16(a, v); }
	read32(a) { return this.readPhys32(a); }
	write32(a, v) { this.writePhys32(a, v); }
}

async function runScenario(sc) {
	const mem = new FakeMemory();
	const adapterUrl = pathToFileURL(path.join(here, 'adapters', `${sc.device}.mjs`)).href;
	const { default: make } = await import(adapterUrl);
	const { dev, call } = await make({ repo, mem, scenario: sc });
	const out = [];
	for (const op of sc.ops) {
		const rec = { op: op.op };
		switch (op.op) {
			case 'out':
				if (op.size === 2) mem.out16(op.port, op.value);
				else if (op.size === 4) mem.out32(op.port, op.value);
				else mem.out8(op.port, op.value);
				break;
			case 'in':
				rec.value = op.size === 2 ? mem.in16(op.port) : op.size === 4 ? mem.in32(op.port) : mem.in8(op.port);
				break;
			case 'mw':
				if (op.size === 2) mem.writePhys16(op.addr, op.value);
				else if (op.size === 4) mem.writePhys32(op.addr, op.value);
				else mem.writePhys8(op.addr, op.value);
				break;
			case 'mr':
				rec.value = op.size === 2 ? mem.readPhys16(op.addr) : op.size === 4 ? mem.readPhys32(op.addr) : mem.readPhys8(op.addr);
				break;
			case 'poke':
				if (op.bytes) mem.ram.set(op.bytes, op.addr);
				else for (let i = 0; i < op.len; i++) mem.ram[op.addr + i] = pattern(op, i);
				break;
			case 'peek': {
				const b = mem.ram.subarray(op.addr, op.addr + op.len);
				rec.value = op.len <= 64 ? Array.from(b) : fnv(b);
				break;
			}
			case 'state':
				rec.value = normalize(dev.exportState());
				break;
			case 'call':
				rec.value = normalize(await call(op));
				break;
			default:
				throw new Error(`unknown op ${op.op}`);
		}
		rec.irq = mem.irq;
		mem.irq = [];
		out.push(rec);
	}
	return out;
}

// realpath: cargo may start this through a symlinked crate directory
if (fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const result = {};
	for (const file of process.argv.slice(2)) {
		const scenarios = JSON.parse(fs.readFileSync(file, 'utf8'));
		for (const sc of scenarios) {
			result[sc.name] = await runScenario(sc);
		}
	}
	process.stdout.write(JSON.stringify(result));
}
