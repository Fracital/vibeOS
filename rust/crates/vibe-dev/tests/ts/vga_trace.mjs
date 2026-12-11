// Runs the scenarios in vga_scenarios.json against the TypeScript VGA and SVGA models
// (src/dos/vga.ts, src/dos/svga.ts) and prints the recorded register reads and frame hashes
// as JSON. tests/ts_parity.rs replays the same scenarios on the Rust port and compares.
//
// usage: node vga_trace.mjs <scenarios.json> <dump dir>
// Snapshot scenarios also write the decompressed VDS1 file into <dump dir> for the Rust side.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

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
const repo = process.env.VIBEOS_ROOT ? path.resolve(process.env.VIBEOS_ROOT) : path.resolve(here, '../../../../..');
const { VgaController } = await import(path.join(repo, 'src/dos/vga.ts'));
const { BochsSvga, buildSyntheticEdid } = await import(path.join(repo, 'src/dos/svga.ts'));
const { setDriverWasmEnabled } = await import(path.join(repo, 'src/dos/driverWasm.ts'));

const [scenarioFile, dumpDir] = process.argv.slice(2);
const scenarios = JSON.parse(fs.readFileSync(scenarioFile, 'utf8'));
fs.mkdirSync(dumpDir, { recursive: true });

const RAM_SIZE = 16 * 1024 * 1024;
const VRAM_SIZE = 16 * 1024 * 1024;

const fnv = (bytes) => {
	let h = 0x811C9DC5;
	for (let i = 0; i < bytes.length; i++) {
		h ^= bytes[i];
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
};

const pattern = (op, i) => ((Math.imul(i, op.mul ?? 1) + (op.add ?? 0)) >>> (op.shift ?? 0)) & 0xFF;

const base64ToBytes = (s) => new Uint8Array(Buffer.from(s, 'base64'));

function loadSnapshot(file, mem, vga, svga) {
	const raw = zlib.brotliDecompressSync(fs.readFileSync(path.join(repo, file)));
	fs.writeFileSync(path.join(dumpDir, path.basename(file, '.br')), raw);
	const buf = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
	const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const metaLen = view.getUint32(8, true);
	const meta = JSON.parse(new TextDecoder().decode(buf.subarray(12, 12 + metaLen)));
	let pos = 12 + metaLen;
	const pages = (onPage) => {
		const n = view.getUint32(pos, true);
		pos += 4;
		for (let i = 0; i < n; i++) {
			const idx = view.getUint32(pos, true);
			onPage(idx, buf.subarray(pos + 4, pos + 4 + 4096));
			pos += 4 + 4096;
		}
	};
	mem.ram.fill(0);
	pages((idx, data) => mem.ram.set(data, idx * 4096));
	svga.vram.fill(0);
	pages((idx, data) => svga.vram.set(data, idx * 4096));
	for (let p = 0; p < 4; p++) vga.planes[p].fill(0);
	pages((idx, data) => vga.planes[idx >>> 4].set(data, (idx & 0x0F) * 4096));
	svga.importState({ ...meta.svga, palette: base64ToBytes(meta.svga.palette) });
	vga.importState({ ...meta.vga, dac: base64ToBytes(meta.vga.dac) });
}

function svgaIn(svga, port, size) {
	if (size === 1) return svga.in8(port);
	if (size === 2) return svga.in16(port);
	// memory.ts in32: in16(port) | in16(port + 2) << 16, nothing decodes 0x1D0
	const hi = port + 2 === 0x1CF ? svga.in16(port + 2) : 0xFFFF;
	return (svga.in16(port) | (hi << 16)) >>> 0;
}

function svgaOut(svga, port, size, val) {
	if (size === 1) return svga.out8(port, val);
	svga.out16(port, val & 0xFFFF);
	if (size === 4 && port + 2 === 0x1CF) svga.out16(port + 2, val >>> 16);
}

function run(sc) {
	const mem = { ram: new Uint8Array(RAM_SIZE) };
	const vga = new VgaController(mem);
	const svga = new BochsSvga(VRAM_SIZE);
	const rec = [];
	for (const op of sc.ops) {
		switch (op.op) {
			case 'snapshot': loadSnapshot(op.path, mem, vga, svga); break;
			case 'setMode': vga.setMode(op.mode); break;
			case 'out': vga.out8(op.port, op.val); break;
			case 'outs': for (const [p, v] of op.seq) vga.out8(p, v); break;
			case 'in': rec.push(vga.in8(op.port)); break;
			case 'memw': op.vals.forEach((v, i) => vga.writeMem(op.addr + i, v)); break;
			case 'memr': {
				const out = [];
				for (let i = 0; i < (op.len ?? 1); i++) out.push(vga.readMem(op.addr + i));
				rec.push(out);
				break;
			}
			case 'memfill': for (let i = 0; i < op.len; i++) vga.writeMem(op.addr + i, pattern(op, i)); break;
			case 'rmwfill':
				for (let i = 0; i < op.len; i++) {
					vga.readMem(op.addr + i);
					vga.writeMem(op.addr + i, pattern(op, i));
				}
				break;
			case 'latchcopy':
				for (let i = 0; i < op.len; i++) {
					vga.readMem(op.src + i);
					vga.writeMem(op.dst + i, 0);
				}
				break;
			case 'ramw': mem.ram.set(op.vals, op.addr); break;
			case 'ramfill': for (let i = 0; i < op.len; i++) mem.ram[op.addr + i] = pattern(op, i); break;
			case 'cgapal': vga.setCgaPalette(op.bh, op.bl); break;
			case 'plot': vga.plotPixel(op.x, op.y, op.c); break;
			case 'rpix': rec.push(vga.readPixel(op.x, op.y)); break;
			case 'render': {
				const f = vga.renderRgba(undefined, op.now ?? 0);
				rec.push([f.width, f.height, fnv(f.rgba)]);
				break;
			}
			case 'planes': rec.push(vga.planes.map(fnv)); break;
			case 'ram': rec.push(fnv(mem.ram.subarray(op.addr, op.addr + op.len))); break;
			case 'dac': rec.push(fnv(vga.dac)); break;
			case 'regs': rec.push([Array.from(vga.seqRegs), Array.from(vga.gcRegs), Array.from(vga.crtcRegs), vga.width, vga.height, vga.textRows]); break;
			case 'sout': svgaOut(svga, op.port, op.size, op.val); break;
			case 'souts': for (const [i, v] of op.seq) { svga.out16(0x1CE, i); svga.out16(0x1CF, v); } break;
			case 'sin': rec.push(svgaIn(svga, op.port, op.size)); break;
			case 'sregs': {
				const out = [];
				for (let i = 0; i < 16; i++) { svga.out16(0x1CE, i); out.push(svga.in16(0x1CF)); }
				rec.push(out);
				break;
			}
			case 'lfbfill': for (let i = 0; i < op.len; i++) svga.write8(op.off + i, pattern(op, i)); break;
			case 'lfbr': rec.push([svga.read8(op.off), svga.read16(op.off), svga.read32(op.off)]); break;
			case 'bankfill': for (let i = 0; i < op.len; i++) svga.writeBanked(op.off + i, pattern(op, i)); break;
			case 'bankr': rec.push(svga.readBanked(op.off)); break;
			case 'spal': svga.setPaletteEntry(op.i, op.r, op.g, op.b); break;
			case 'vram': rec.push(fnv(svga.vram.subarray(op.off, op.off + op.len))); break;
			case 'srender': {
				const f = svga.renderRgba();
				rec.push([f.width, f.height, fnv(f.rgba)]);
				break;
			}
			case 'mmior': {
				const h = svga.mmioHandler;
				rec.push(op.size === 1 ? h.read8(op.off) : op.size === 2 ? h.read16(op.off) : h.read32(op.off));
				break;
			}
			case 'mmiow': {
				const h = svga.mmioHandler;
				if (op.size === 1) h.write8(op.off, op.val);
				else if (op.size === 2) h.write16(op.off, op.val);
				else h.write32(op.off, op.val);
				break;
			}
			case 'edid': rec.push(Array.from(buildSyntheticEdid(op.w, op.h))); break;
			case 'prefsize': {
				const s = svga.setPreferredDisplaySize(op.w, op.h);
				rec.push([s.width, s.height, fnv(svga.getEdid())]);
				break;
			}
			default: throw new Error(`unknown op ${op.op} in ${sc.name}`);
		}
	}
	return rec;
}

// the wasm blitters are the production path; the plain JS path must agree with them
const results = scenarios.map((sc) => {
	setDriverWasmEnabled(true);
	const records = run(sc);
	setDriverWasmEnabled(false);
	const plain = run(sc);
	setDriverWasmEnabled(true);
	return { name: sc.name, records, wasmMatchesJs: JSON.stringify(records) === JSON.stringify(plain) };
});
process.stdout.write(JSON.stringify(results));
