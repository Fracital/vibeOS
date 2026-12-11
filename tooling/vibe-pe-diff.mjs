#!/usr/bin/env node
// Differential test: the vibe-pe wasm32 module (rust/crates/vibe-pe through src/nt/vibePe.ts)
// against the TypeScript parsers the loaders use today (src/nt/pe.ts parsePeImage and
// src/nt/win16/neLoader.ts parseNeImage), over every binary in the census corpus
// (~/.cache/vibeos-census/corpus, built by tooling/census/build-corpus.mjs).
//
// Every field both parsers produce is compared. Mismatches are grouped by field and by a
// cause where one is known (a TypeScript table cap, the TypeScript RVA mapping that ignores
// header and zero-fill pages), with up to --examples sample files per group. Exports and
// TLS go through peLoader.ts parseExportTable and parseTlsDirectory over a mock mapping.
//
// Usage:
//   node --experimental-transform-types tooling/vibe-pe-diff.mjs
//     [--corpus=~/.cache/vibeos-census/corpus] [--limit=N] [--examples=5]
//     [--wasm=$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/vibe_pe.wasm]
//     [--out=~/.cache/vibeos-census/vibe-pe-diff.json]

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

// src/ imports omit the .ts extension
registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const repoRoot = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const expandHome = (p) => p.replace(/^~/, homedir());
const targetDir = process.env.CARGO_TARGET_DIR || join(homedir(), '.cache/vibeos-cargo-target');
const corpusDir = resolve(expandHome(arg('corpus', '~/.cache/vibeos-census/corpus')));
const wasmPath = resolve(expandHome(arg('wasm', join(targetDir, 'wasm32-unknown-unknown/release/vibe_pe.wasm'))));
const outPath = resolve(expandHome(arg('out', '~/.cache/vibeos-census/vibe-pe-diff.json')));
const limit = Number(arg('limit', '0')) || Infinity;
const maxExamples = Number(arg('examples', '5'));

const { parsePeImage, isPeBinary } = await import(join(repoRoot, 'src/nt/pe.ts'));
const { parseNeImage, isNeBinary } = await import(join(repoRoot, 'src/nt/win16/neLoader.ts'));
const { VibePe, VibePeFlags } = await import(join(repoRoot, 'src/nt/vibePe.ts'));
const { parseExportTable, parseTlsDirectory } = await import(join(repoRoot, 'src/nt/x86hle/peLoader.ts'));

if (!existsSync(wasmPath)) throw new Error(`missing ${wasmPath}: build vibe-pe for wasm32-unknown-unknown first`);
const vibe = VibePe.fromModule(new WebAssembly.Module(readFileSync(wasmPath)));

// one record per unique blob, with the first path that names it
const blobs = new Map();
for (const line of readFileSync(join(corpusDir, 'manifest.jsonl'), 'utf8').split('\n')) {
	if (!line) continue;
	const r = JSON.parse(line);
	if (!blobs.has(r.sha256)) blobs.set(r.sha256, { sha256: r.sha256, path: r.path, source: r.source });
}

const stats = {
	blobs: 0,
	pe: { compared: 0, exact: 0, bothRejected: 0, exportNames: 0, tlsDirs: 0 },
	ne: { compared: 0, exact: 0, bothRejected: 0 },
	detectDisagree: 0,
	notCompared: {},
	wasmTraps: 0,
	rustMs: 0,
	tsMs: 0,
};
const groups = new Map();
const notes = new Map();

function bump(map, key, file, detail) {
	let g = map.get(key);
	if (!g) map.set(key, (g = { count: 0, examples: [] }));
	g.count++;
	if (g.examples.length < maxExamples) g.examples.push({ sha256: file.sha256, path: file.path, source: file.source, detail });
}

function hex64(v) {
	return '0x' + BigInt(v).toString(16);
}

function same(a, b) {
	return JSON.stringify(a) === JSON.stringify(b);
}

// --- PE --------------------------------------------------------------------------

const PE_FIELDS = [
	'eLfanew',
	'machine',
	'numberOfSections',
	'timeDateStamp',
	'characteristics',
	'isDll',
	'isExecutable',
	'isPe32Plus',
	'entryPointRva',
	'sectionAlignment',
	'fileAlignment',
	'majorOsVersion',
	'minorOsVersion',
	'sizeOfImage',
	'sizeOfHeaders',
	'subsystem',
	'dllCharacteristics',
];
const SECTION_FIELDS = ['name', 'virtualSize', 'virtualAddress', 'sizeOfRawData', 'pointerToRawData', 'characteristics'];

function rustImportStrings(fns) {
	const out = [];
	for (const f of fns) {
		if (f.ordinal != null) out.push(`Ordinal#${f.ordinal}`);
		else if (f.name != null) out.push(f.name);
	}
	return out;
}

function comparePe(file, ts, rs) {
	const diffs = [];
	for (const k of PE_FIELDS) if (ts[k] !== rs[k]) diffs.push([`header.${k}`, `${ts[k]} vs ${rs[k]}`]);
	if (hex64(ts.imageBase) !== rs.imageBase) diffs.push(['header.imageBase', `${hex64(ts.imageBase)} vs ${rs.imageBase}`]);
	if (!same(ts.dataDirectories, rs.dataDirectories)) diffs.push(['dataDirectories', '']);
	if (ts.sections.length !== rs.sections.length) diffs.push(['sections.length', `${ts.sections.length} vs ${rs.sections.length}`]);
	else {
		for (let i = 0; i < ts.sections.length; i++) {
			for (const k of SECTION_FIELDS) {
				if (ts.sections[i][k] !== rs.sections[i][k]) diffs.push([`sections.${k}`, `#${i} ${ts.sections[i][k]} vs ${rs.sections[i][k]}`]);
			}
		}
	}
	const ti = ts.imports;
	const ri = rs.imports;
	if (ti.length !== ri.length) {
		const cause = ti.length === 256 && ri.length > 256 ? 'TS stops at 256 descriptors' : 'descriptor count';
		diffs.push([`imports: ${cause}`, `${ti.length} vs ${ri.length}`]);
	}
	for (let i = 0; i < Math.min(ti.length, ri.length); i++) {
		const t = ti[i];
		const r = ri[i];
		if (t.dllName !== r.dllName) {
			const cause = t.dllName.startsWith('<rva:')
				? 'TS cannot map the DLL name RVA (header or zero-fill page)'
				: t.dllName.length === 256 && r.dllName.startsWith(t.dllName)
					? 'TS cuts names at 256 bytes'
					: 'dllName';
			diffs.push([`imports: ${cause}`, `${JSON.stringify(t.dllName)} vs ${JSON.stringify(r.dllName)}`]);
		}
		const rf = rustImportStrings(r.functions);
		if (same(t.functions, rf)) continue;
		let cause = 'function list';
		if (t.functions.length === 1024 && rf.length > 1024 && same(t.functions, rf.slice(0, 1024))) cause = 'TS stops at 1024 thunks';
		else if (t.functions.length === 0 && rf.length > 0) cause = 'TS cannot map the thunk array RVA';
		else if (t.functions.length === rf.length && t.functions.every((n, j) => n === rf[j] || (n.length === 255 && rf[j].startsWith(n)) || (n.length === 256 && rf[j].startsWith(n)))) {
			cause = 'TS cuts names at 256 bytes';
		} else if (t.functions.length < rf.length) cause = 'TS drops functions whose hint/name RVA it cannot map';
		diffs.push([`imports: ${cause}`, `${r.dllName}: ${t.functions.length} vs ${rf.length}`]);
	}
	return diffs;
}

// parseExportTable and parseTlsDirectory read a mapped image through GuestMemory; this
// maps one the way peLoader.ts mapPeSections does (headers, then each section's
// min(SizeOfRawData, VirtualSize) file bytes over a zeroed span)
const MOCK_BASE = 0x10000;
function mockMemory(bytes, info) {
	const size = Math.ceil(Math.max(info.sizeOfImage, info.sizeOfHeaders) / 0x1000) * 0x1000;
	if (size === 0 || size > 512 << 20) return null;
	let end = size;
	for (const sec of info.sections) end = Math.max(end, sec.virtualAddress + Math.max(sec.virtualSize, sec.sizeOfRawData));
	if (end > 512 << 20) return null;
	const img = new Uint8Array(end);
	img.set(bytes.subarray(0, Math.min(info.sizeOfHeaders, bytes.length)));
	for (const sec of info.sections) {
		if (sec.pointerToRawData > 0 && sec.sizeOfRawData > 0 && sec.pointerToRawData < bytes.length) {
			const maxRaw = sec.virtualSize > 0 ? Math.min(sec.sizeOfRawData, sec.virtualSize) : sec.sizeOfRawData;
			const copyLen = Math.min(maxRaw, bytes.length - sec.pointerToRawData);
			if (copyLen > 0) img.set(bytes.subarray(sec.pointerToRawData, sec.pointerToRawData + copyLen), sec.virtualAddress);
		}
	}
	const view = new DataView(img.buffer);
	const off = (a) => (a >>> 0) - MOCK_BASE;
	const inside = (a, n) => off(a) >= 0 && off(a) + n <= img.length;
	return {
		isMapped: (a, n) => inside(a, n),
		readU32: (a) => (inside(a, 4) ? view.getUint32(off(a), true) : 0),
		readU16: (a) => (inside(a, 2) ? view.getUint16(off(a), true) : 0),
		readU64: (a) => (inside(a, 8) ? view.getBigUint64(off(a), true) : 0n),
		readCString: (a, maxLen = 4096) => {
			if ((a >>> 0) === 0 || !inside(a, 1)) return '';
			let s = '';
			for (let i = off(a); i < img.length && s.length < maxLen && img[i] !== 0; i++) s += String.fromCharCode(img[i]);
			return s;
		},
	};
}

function compareExports(ts, rs) {
	const diffs = [];
	const e = rs.exports;
	const rByOrd = new Map();
	const rFwdOrd = new Map();
	for (const f of e?.functions ?? []) {
		if (f.forwarder != null) {
			if (f.forwarder.length > 0) rFwdOrd.set(f.ordinal, f.forwarder);
		} else rByOrd.set(f.ordinal, (MOCK_BASE + f.rva) >>> 0);
	}
	const rByName = new Map();
	const rFwd = new Map();
	for (const [name, ord] of e?.names ?? []) {
		if (name.length === 0) continue;
		if (rFwdOrd.has(ord)) rFwd.set(name, rFwdOrd.get(ord));
		else if (rByOrd.has(ord)) rByName.set(name, rByOrd.get(ord));
	}
	const cmp = (key, a, b) => {
		if (a.size !== b.size) return diffs.push([`exports.${key}`, `${a.size} vs ${b.size}`]);
		for (const [k, v] of a) if (b.get(k) !== v) return diffs.push([`exports.${key}`, `${k}: ${v} vs ${b.get(k)}`]);
	};
	if (e && ts.dllName !== e.dllName) diffs.push(['exports.dllName', `${ts.dllName} vs ${e.dllName}`]);
	cmp('byOrdinal', ts.byOrdinal, rByOrd);
	cmp('forwardedByOrdinal', ts.forwardedByOrdinal, rFwdOrd);
	cmp('byName', ts.byName, rByName);
	cmp('forwarded', ts.forwarded, rFwd);
	return diffs;
}

function compareTls(ts, rs) {
	const r = rs.tls;
	if (!ts && !r) return [];
	if (!ts || !r) return [['tls presence', `${!!ts} vs ${!!r}`]];
	const lo = (h) => Number(BigInt(h) & 0xffffffffn) >>> 0;
	const pairs = [
		['tlsDataStart', lo(r.startAddressOfRawData)],
		['tlsDataEnd', lo(r.endAddressOfRawData)],
		['tlsIndexAddr', lo(r.addressOfIndex)],
		['tlsCallbacksAddr', lo(r.addressOfCallbacks)],
		['tlsZeroFillSize', r.sizeOfZeroFill],
		['characteristics', r.characteristics],
	];
	return pairs.filter(([k, v]) => ts[k] !== v).map(([k, v]) => [`tls.${k}`, `${ts[k]} vs ${v}`]);
}

// --- NE --------------------------------------------------------------------------

const NE_HEADER_FIELDS = [
	'neOffset',
	'linkerVersion',
	'linkerRevision',
	'entryTableOffset',
	'entryTableLength',
	'crc',
	'programFlags',
	'appFlags',
	'isDll',
	'autoDataSegment',
	'initialHeapSize',
	'initialStackSize',
	'initialIp',
	'initialCs',
	'initialSp',
	'initialSs',
	'segmentCount',
	'moduleRefCount',
	'nonResidentNameTableSize',
	'segmentTableOffset',
	'resourceTableOffset',
	'residentNameTableOffset',
	'moduleRefTableOffset',
	'importedNamesTableOffset',
	'nonResidentNameTableFileOffset',
	'movableEntryCount',
	'alignShift',
	'resourceSegmentCount',
	'targetOs',
	'otherFlags',
	'expectedWindowsVersionMajor',
	'expectedWindowsVersionMinor',
];
const SEG_FIELDS = ['index', 'sectorOffset', 'fileOffset', 'dataLength', 'flags', 'minAllocSize'];

function tsReloc(r) {
	const o = { sourceType: r.sourceType, targetType: r.targetType, additive: r.additive, offset: r.offset };
	if (r.targetType === 0) Object.assign(o, { segmentNumber: r.segmentNumber, targetOffset: r.targetOffset });
	else if (r.targetType === 1) Object.assign(o, { moduleIndex: r.moduleIndex, ordinal: r.ordinal });
	else if (r.targetType === 2) Object.assign(o, { moduleIndex: r.moduleIndex, procName: r.procName });
	else Object.assign(o, { osFixupType: r.osFixupType });
	return o;
}

function compareNe(file, ts, rs) {
	const diffs = [];
	for (const k of NE_HEADER_FIELDS) if (ts.header[k] !== rs.header[k]) diffs.push([`header.${k}`, `${ts.header[k]} vs ${rs.header[k]}`]);
	if (ts.moduleName !== rs.moduleName) diffs.push(['moduleName', `${ts.moduleName} vs ${rs.moduleName}`]);
	if (ts.description !== rs.description) diffs.push(['description', '']);
	if (!same(ts.moduleRefs, rs.moduleRefs)) {
		if (same(ts.moduleRefs, rs.moduleRefs.map((m) => m.toUpperCase()))) bump(notes, 'ne moduleRefs: TS uppercases module names (by design)', file, '');
		else diffs.push(['moduleRefs', `${JSON.stringify(ts.moduleRefs)} vs ${JSON.stringify(rs.moduleRefs)}`]);
	}
	if (ts.segments.length !== rs.segments.length) diffs.push(['segments.length', `${ts.segments.length} vs ${rs.segments.length}`]);
	else {
		for (let i = 0; i < ts.segments.length; i++) {
			const t = ts.segments[i];
			const r = rs.segments[i];
			for (const k of SEG_FIELDS) {
				if (t[k] !== r[k]) {
					const cause = k === 'fileOffset' && t[k] < 0 ? ' (TS 32-bit signed shift overflow)' : '';
					diffs.push([`segments.${k}${cause}`, `#${i + 1} ${t[k]} vs ${r[k]}`]);
				}
			}
			const tr = t.relocations.map(tsReloc);
			if (!same(tr, r.relocations)) diffs.push(['segments.relocations', `#${i + 1} ${tr.length} vs ${r.relocations.length}`]);
		}
	}
	const te = ts.entries.map((e) => ({ ordinal: e.ordinal, kind: e.kind, flags: e.flags, segmentNumber: e.segmentNumber, offset: e.offset }));
	if (!same(te, rs.entries)) diffs.push(['entries', `${te.length} vs ${rs.entries.length}`]);
	if (!same(ts.residentNames, rs.residentNames)) diffs.push(['residentNames', '']);
	if (!same(ts.nonResidentNames, rs.nonResidentNames)) diffs.push(['nonResidentNames', '']);
	const tres = ts.resources.map((g) => ({ typeId: g.typeId, entries: g.entries.map((e) => ({ id: e.id, fileOffset: e.fileOffset, length: e.length, flags: e.flags })) }));
	const rres = rs.resources.map((g) => ({ typeId: g.typeId, entries: g.entries.map((e) => ({ id: e.id, fileOffset: e.fileOffset, length: e.length, flags: e.flags })) }));
	if (!same(tres, rres)) diffs.push(['resources', `${tres.length} vs ${rres.length} types`]);
	return diffs;
}

// --- main ------------------------------------------------------------------------

function runBoth(file, kind, tsParse, flags) {
	let ts;
	let rs;
	let t0 = performance.now();
	try {
		ts = tsParse();
	} catch (err) {
		ts = { error: err.message };
	}
	stats.tsMs += performance.now() - t0;
	t0 = performance.now();
	try {
		rs = vibe.parse(file.bytes, flags);
	} catch (err) {
		stats.wasmTraps++;
		bump(groups, `${kind}: wasm trap`, file, String(err));
		return;
	}
	stats.rustMs += performance.now() - t0;
	const s = stats[kind];
	s.compared++;
	if (ts.error || rs.error) {
		if (ts.error && rs.error) {
			s.bothRejected++;
			if (ts.error === rs.error.message) s.exact++;
			else bump(groups, `${kind}: both reject, messages differ`, file, `${ts.error} | ${rs.error.message}`);
		} else if (ts.error) bump(groups, `${kind}: only TS rejects`, file, ts.error);
		else bump(groups, `${kind}: only Rust rejects (${rs.format ?? rs.error.kind})`, file, rs.error?.message ?? rs.format);
		return;
	}
	if (rs.format !== kind) {
		bump(groups, `${kind}: Rust parsed as ${rs.format}`, file, '');
		return;
	}
	const diffs = kind === 'pe' ? comparePe(file, ts, rs) : compareNe(file, ts, rs);
	if (kind === 'pe') {
		const mem = mockMemory(file.bytes, ts);
		if (mem) {
			const tsExports = parseExportTable(mem, MOCK_BASE, ts);
			const tsTls = parseTlsDirectory(mem, MOCK_BASE, ts);
			stats.pe.exportNames += tsExports.byName.size + tsExports.forwarded.size;
			if (tsTls) stats.pe.tlsDirs++;
			diffs.push(...compareExports(tsExports, rs));
			diffs.push(...compareTls(tsTls, rs));
		} else bump(notes, 'pe exports/tls not compared: SizeOfImage over 512 MiB', file, '');
	}
	if (diffs.length === 0) {
		s.exact++;
		return;
	}
	const seen = new Set();
	for (const [key, detail] of diffs) {
		if (seen.has(key)) continue;
		seen.add(key);
		bump(groups, `${kind} ${key}`, file, detail);
	}
}

const t0 = Date.now();
for (const file of blobs.values()) {
	if (stats.blobs >= limit) break;
	const blobPath = join(corpusDir, 'blobs', file.sha256.slice(0, 2), `${file.sha256}.zst`);
	if (!existsSync(blobPath)) continue;
	file.bytes = new Uint8Array(zstdDecompressSync(readFileSync(blobPath)));
	stats.blobs++;
	const tsPe = isPeBinary(file.bytes);
	const tsNe = !tsPe && isNeBinary(file.bytes);
	const rf = vibe.detect(file.bytes);
	if ((tsPe && rf !== 'pe') || (tsNe && rf !== 'ne') || (!tsPe && rf === 'pe') || (!tsNe && rf === 'ne')) {
		stats.detectDisagree++;
		bump(groups, `detect: TS ${tsPe ? 'pe' : tsNe ? 'ne' : 'other'} vs Rust ${rf}`, file, '');
	}
	if (tsPe) runBoth(file, 'pe', () => parsePeImage(file.bytes), VibePeFlags.IMPORTS | VibePeFlags.EXPORTS | VibePeFlags.TLS);
	else if (tsNe) runBoth(file, 'ne', () => parseNeImage(file.bytes), VibePeFlags.NE_RELOCATIONS);
	else stats.notCompared[rf] = (stats.notCompared[rf] ?? 0) + 1;
	file.bytes = null;
	if (stats.blobs % 2000 === 0) console.log(`  ${stats.blobs} files, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

const sorted = (m) => Object.fromEntries([...m.entries()].sort((a, b) => b[1].count - a[1].count));
const report = { at: new Date().toISOString(), corpus: corpusDir, wasm: wasmPath, stats, mismatches: sorted(groups), notes: sorted(notes) };
writeFileSync(outPath, JSON.stringify(report, null, '\t'));
console.log(JSON.stringify(stats, (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v) : v)));
for (const [k, g] of Object.entries(report.mismatches)) console.log(`${String(g.count).padStart(6)}  ${k}  e.g. ${g.examples[0]?.path} ${g.examples[0]?.detail ?? ''}`);
for (const [k, g] of Object.entries(report.notes)) console.log(`${String(g.count).padStart(6)}  note: ${k}`);
console.log(`report: ${outPath}`);
