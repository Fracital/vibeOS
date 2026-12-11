#!/usr/bin/env -S node --experimental-transform-types
// Applies a startup rewrite plan to a guest disk overlay: turns services and drivers off,
// edits registry DWORDs, drops Run entries and swaps DLLs for export-compatible stubs
// (src/dos/stubDllBuilder.ts). Every write goes through the device's writeSectors, so on the
// Node capture devices it lands in the copy-on-write overlay that vm.saveState() stores in
// the .vds snapshot; the base image is never touched.
//
// Plan format (tooling/data/startup-rewrite-<os>.json):
//   { "os": "tiny7", "edits": [
//     { "op": "service-start", "service": "sppsvc", "start": 4, "why": "..." },
//     { "op": "reg-dword", "hive": "SOFTWARE", "key": "Microsoft\\...", "value": "X", "data": 0, "why": "..." },
//     { "op": "reg-delete-value", "hive": "SOFTWARE", "key": "...\\Run", "value": "X", "why": "..." },
//     { "op": "stub-dll", "path": "\\Windows\\System32\\x.dll", "defaultRet": 0, "exports": { "Name": { "ret": 0, "argBytes": 8 } }, "why": "..." } ] }
//
// Standalone: node --experimental-transform-types tooling/startup-rewrite.mjs --stub REAL.dll OUT.dll
// writes a stub next to a real DLL and prints its export table.

import { readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const ntfs = await import('../src/dos/ntfsExtentMap.ts');
const { RegistryHive } = await import('../src/dos/hivePatch.ts');
const { buildStubDll } = await import('../src/dos/stubDllBuilder.ts');

const SECTOR = 512;
const HIVE_PATHS = {
	SYSTEM: '\\Windows\\System32\\config\\SYSTEM',
	SOFTWARE: '\\Windows\\System32\\config\\SOFTWARE',
	DEFAULT: '\\Windows\\System32\\config\\DEFAULT',
};

function findWindowsVolume(read) {
	for (const lba of ntfs.findNtfsPartitions(read)) {
		const vol = ntfs.readNtfsVolume(read, lba);
		if (ntfs.ntfsLookup(vol, HIVE_PATHS.SYSTEM)) return vol;
	}
	throw new Error('no NTFS volume with \\Windows\\System32\\config\\SYSTEM');
}

// write back every sector of `file` that overlaps a changed byte range of `bytes`
function writeFileRanges(disk, vol, file, bytes, ranges) {
	const sectors = new Set();
	for (const r of ranges) {
		for (let o = Math.floor(r.offset / SECTOR) * SECTOR; o < r.offset + r.length; o += SECTOR) sectors.add(o);
	}
	let written = 0;
	for (const o of [...sectors].sort((a, b) => a - b)) {
		const lba = ntfs.ntfsFileOffsetToLba(vol, file, o);
		if (lba < 0) throw new Error(`no disk sector for offset ${o} of ${file.name}`);
		const chunk = new Uint8Array(SECTOR);
		chunk.set(bytes.subarray(o, Math.min(o + SECTOR, bytes.length)));
		disk.writeSectors(lba, chunk);
		written++;
	}
	return written;
}

export function applyStartupPlan(disk, plan, { log = () => {} } = {}) {
	const read = disk.readSectors.bind(disk);
	const vol = findWindowsVolume(read);
	const hives = new Map();
	const openHive = (name) => {
		const key = name.toUpperCase();
		if (hives.has(key)) return hives.get(key);
		const path = HIVE_PATHS[key];
		if (!path) throw new Error(`unknown hive ${name}`);
		const file = ntfs.ntfsLookup(vol, path);
		if (!file) throw new Error(`missing ${path}`);
		const bytes = ntfs.ntfsReadFile(vol, read, file);
		if (!bytes) throw new Error(`cannot read ${path} (resident or compressed)`);
		const hive = new RegistryHive(bytes);
		if (!hive.clean) throw new Error(`${path} is dirty (sequence numbers differ); its logs would replay over an edit`);
		const entry = { hive, file, path };
		hives.set(key, entry);
		return entry;
	};
	const results = [];
	for (const edit of plan.edits ?? []) {
		const res = { ...edit, applied: false, detail: '' };
		try {
			if (edit.op === 'service-start') {
				const { hive } = openHive('SYSTEM');
				const sets = hive.subkeys(hive.rootCell).map((k) => k.name).filter((n) => /^ControlSet\d{3}$/i.test(n));
				const prev = [];
				for (const set of sets) {
					const p = hive.setDword(`${set}\\Services\\${edit.service}`, 'Start', edit.start);
					if (p !== null) prev.push(`${set}=${p}`);
				}
				res.applied = prev.length > 0;
				res.detail = prev.length ? `Start ${prev.join(',')} -> ${edit.start}` : 'service not found';
			} else if (edit.op === 'reg-dword') {
				const { hive } = openHive(edit.hive);
				const keys = /^CurrentControlSet\\/i.test(edit.key)
					? hive.subkeys(hive.rootCell).map((k) => k.name).filter((n) => /^ControlSet\d{3}$/i.test(n)).map((n) => edit.key.replace(/^CurrentControlSet/i, n))
					: [edit.key];
				const prev = keys.map((k) => hive.setDword(k, edit.value, edit.data)).filter((p) => p !== null);
				res.applied = prev.length > 0;
				res.detail = prev.length ? `${prev.join(',')} -> ${edit.data}` : 'value not found';
			} else if (edit.op === 'reg-delete-value') {
				const { hive } = openHive(edit.hive);
				res.applied = hive.deleteValue(edit.key, edit.value);
				res.detail = res.applied ? 'removed' : 'value not found';
			} else if (edit.op === 'stub-dll') {
				const file = ntfs.ntfsLookup(vol, edit.path);
				if (!file) throw new Error(`missing ${edit.path}`);
				const real = ntfs.ntfsReadFile(vol, read, file);
				if (!real) throw new Error(`cannot read ${edit.path} (resident or compressed)`);
				const stub = buildStubDll(real, { defaultRet: edit.defaultRet ?? 0, exports: edit.exports ?? {}, tag: `vibeOS startup stub of ${edit.path}` });
				if (stub.bytes.length > real.length) throw new Error('stub larger than the original file');
				// keep the file length; zeros after the stub are never mapped
				const image = new Uint8Array(real.length);
				image.set(stub.bytes);
				const n = writeFileRanges(disk, vol, file, image, [{ offset: 0, length: real.length }]);
				res.applied = true;
				res.detail = `${real.length} -> ${stub.bytes.length} bytes, ${stub.exports.length} exports, ${n} sectors`;
				res.exports = stub.exports;
			} else {
				throw new Error(`unknown op ${edit.op}`);
			}
		} catch (e) {
			res.detail = `error: ${e.message}`;
		}
		log(`${res.applied ? 'ok  ' : 'skip'} ${edit.op} ${edit.service ?? edit.path ?? `${edit.hive}\\${edit.key}\\${edit.value}`}: ${res.detail}`);
		results.push(res);
	}
	for (const { hive, file, path } of hives.values()) {
		if (hive.edits.length === 0) continue;
		const n = writeFileRanges(disk, vol, file, hive.bytes, hive.edits);
		log(`wrote ${hive.edits.length} edits to ${path} (${n} sectors)`);
	}
	return results;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const at = process.argv.indexOf('--stub');
	if (at < 0) {
		console.error('usage: startup-rewrite.mjs --stub REAL.dll OUT.dll');
		process.exit(2);
	}
	const stub = buildStubDll(new Uint8Array(readFileSync(process.argv[at + 1])), { tag: 'vibeOS startup stub' });
	writeFileSync(process.argv[at + 2], stub.bytes);
	for (const e of stub.exports) {
		console.log(`${String(e.ordinal).padStart(4)} ${(e.name ?? '(ordinal)').padEnd(44)} ${e.kind.padEnd(7)} ret=0x${e.ret.toString(16)} pops=${e.argBytes}${e.inferred ? ' (inferred)' : ''}`);
	}
	console.log(`${process.argv[at + 2]}: ${stub.bytes.length} bytes`);
}
