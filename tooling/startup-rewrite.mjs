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
//     "hive" may also be "NTUSER:\\Documents and Settings\\user\\NTUSER.DAT" (a profile's HKCU)
//     { "op": "exe-exit-at-entry", "path": "\\...\\welcome.exe", "why": "..." }
//       patches the exe's entry point to call kernel32!ExitProcess(0), same file length
//     { "op": "stub-dll", "path": "\\Windows\\System32\\x.dll", "defaultRet": 0, "exports": { "Name": { "ret": 0, "argBytes": 8 } }, "why": "..." } ] }
//
// Ops that allocate hive cells (src/dos/hiveWrite.ts), for the boot accelerator plans
// (tooling/data/boot-accel-<os>.json):
//     { "op": "reg-set", "hive": "SOFTWARE", "key": "...\\PerfOptions", "value": "CpuPriorityClass", "type": "dword", "data": 6, "why": "..." }
//       type is dword, sz or expand_sz; missing keys are created; a CurrentControlSet\ key is
//       set in every ControlSetNNN that has the key's parent
//     { "op": "service-delay", "service": "SysMain", "why": "..." }
//       DelayedAutostart=1 on an auto-start (Start=2) service outside a load order group,
//       which the service control manager would ignore the flag for
//     { "op": "boot-helper", "host": "%SystemRoot%\\ocgen.log", "boostMs": 30000, "runValue": "...",
//       "groups": [ { "delayMs": 30000, "services": ["Schedule"] } ], "why": "..." }
//       Windows 2000 and XP: writes src/dos/bootHelperDll.ts over the host file (same length),
//       sets the grouped auto-start services to demand start and adds an HKLM Run entry
//       `rundll32.exe <host>,Run`; the helper boosts the shell, then starts each group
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
const { HiveWriter, REG_DWORD, REG_SZ, REG_EXPAND_SZ, checkHive } = await import('../src/dos/hiveWrite.ts');
const { buildBootHelperDll } = await import('../src/dos/bootHelperDll.ts');
const { parsePeImage, rvaToFileOffset } = await import('../src/nt/pe.ts');

const SECTOR = 512;
const HIVES = new Set(['SYSTEM', 'SOFTWARE', 'DEFAULT']);
// Windows 2000 installs into \WINNT, later versions into \Windows
const SYSTEM_ROOTS = ['\\Windows', '\\WINNT'];

function findWindowsVolume(read) {
	for (const lba of ntfs.findNtfsPartitions(read)) {
		const vol = ntfs.readNtfsVolume(read, lba);
		for (const root of SYSTEM_ROOTS) if (ntfs.ntfsLookup(vol, `${root}\\System32\\config\\SYSTEM`)) return { vol, root };
	}
	throw new Error('no NTFS volume with \\Windows\\System32\\config\\SYSTEM or \\WINNT\\System32\\config\\SYSTEM');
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

// A copy of a 32-bit exe whose entry point calls kernel32!ExitProcess(0) through its own IAT,
// for startup programs that only show a welcome window and that the plan cannot delete (the
// disk tooling writes sectors of existing files, it cannot remove a Startup shortcut). The IAT
// slot is found from FirstThunk, because Borland linkers leave OriginalFirstThunk at 0.
function exitAtEntryPatch(src) {
	const pe = parsePeImage(src);
	const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
	if (pe.machine !== 0x14c) throw new Error('not a 32-bit x86 image');
	const lfanew = view.getUint32(0x3c, true);
	const opt = lfanew + 24;
	const importRva = view.getUint32(opt + 104, true);
	const off = (rva) => rvaToFileOffset(rva, pe.sections);
	let iatVa = 0;
	for (let d = off(importRva); d !== null && d + 20 <= src.length && iatVa === 0; d += 20) {
		const oft = view.getUint32(d, true);
		const nameRva = view.getUint32(d + 12, true);
		const ft = view.getUint32(d + 16, true);
		if (nameRva === 0 && ft === 0) break;
		const nameOff = off(nameRva);
		if (nameOff === null) continue;
		let dll = '';
		for (let i = nameOff; src[i] && dll.length < 64; i++) dll += String.fromCharCode(src[i]);
		if (dll.toLowerCase() !== 'kernel32.dll') continue;
		const names = off(oft || ft);
		for (let i = 0; names !== null && names + i * 4 + 4 <= src.length; i++) {
			const thunk = view.getUint32(names + i * 4, true);
			if (thunk === 0) break;
			if (thunk & 0x80000000) continue;
			const hn = off(thunk);
			if (hn === null) continue;
			let fn = '';
			for (let j = hn + 2; src[j] && fn.length < 64; j++) fn += String.fromCharCode(src[j]);
			if (fn === 'ExitProcess') { iatVa = (Number(pe.imageBase) + ft + i * 4) >>> 0; break; }
		}
	}
	if (!iatVa) throw new Error('no kernel32!ExitProcess import');
	const entryOff = off(pe.entryPointRva);
	if (entryOff === null) throw new Error('entry point outside the file');
	const code = [0x6a, 0x00, 0xff, 0x15, iatVa & 0xff, (iatVa >>> 8) & 0xff, (iatVa >>> 16) & 0xff, iatVa >>> 24];
	const bytes = src.slice();
	bytes.set(code, entryOff);
	return { bytes, offset: entryOff, length: code.length, iatVa };
}

function controlSets(hive) {
	return hive
		.subkeys(hive.rootCell)
		.map((k) => k.name)
		.filter((n) => /^ControlSet\d{3}$/i.test(n));
}

export function applyStartupPlan(disk, plan, { log = () => {} } = {}) {
	const read = disk.readSectors.bind(disk);
	const { vol, root } = findWindowsVolume(read);
	const hives = new Map();
	const openHive = (name) => {
		const key = name.toUpperCase();
		if (hives.has(key)) return hives.get(key);
		// "NTUSER:\Documents and Settings\user\NTUSER.DAT": a profile's own hive, for HKCU-only
		// settings such as the Welcome tips NT 4.0 keeps per user; it must not be loaded, so the
		// plan runs at cold boot before the user logs on
		const userPath = /^NTUSER:/.test(key) ? name.slice(name.indexOf(':') + 1) : null;
		if (!userPath && !HIVES.has(key)) throw new Error(`unknown hive ${name}`);
		const path = userPath ?? `${root}\\System32\\config\\${key}`;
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
			} else if (edit.op === 'reg-set') {
				const { hive } = openHive(edit.hive);
				const w = new HiveWriter(hive);
				const type = { dword: REG_DWORD, sz: REG_SZ, expand_sz: REG_EXPAND_SZ }[edit.type ?? 'dword'];
				if (type == null) throw new Error(`unknown type ${edit.type}`);
				const keys = /^CurrentControlSet\\/i.test(edit.key)
					? controlSets(hive)
							.map((n) => edit.key.replace(/^CurrentControlSet/i, n))
							.filter((k) => hive.findKey(k.slice(0, k.lastIndexOf('\\'))) !== null)
					: [edit.key];
				const prev = [];
				for (const k of keys) {
					const old = type === REG_DWORD ? hive.getDword(k, edit.value) : hive.getString(k, edit.value);
					const cell = w.ensureKey(k);
					if (type === REG_DWORD) w.setDword(cell, edit.value, edit.data);
					else w.setString(cell, edit.value, String(edit.data), type);
					prev.push(keys.length > 1 || k !== edit.key ? `${k.split('\\')[0]}=${old ?? 'none'}` : `${old ?? 'none'}`);
				}
				res.applied = prev.length > 0;
				res.detail = prev.length ? `${prev.join(',')} -> ${edit.data}` : 'key not found';
			} else if (edit.op === 'service-delay') {
				const { hive } = openHive('SYSTEM');
				const w = new HiveWriter(hive);
				const done = [];
				const skipped = [];
				for (const set of controlSets(hive)) {
					const k = `${set}\\Services\\${edit.service}`;
					const cell = hive.findKey(k);
					if (cell === null) continue;
					const start = hive.getDword(k, 'Start');
					const group = hive.getString(k, 'Group');
					if (start !== 2) skipped.push(`${set} Start=${start}`);
					else if (group) skipped.push(`${set} in group ${group}`);
					else if (hive.getDword(k, 'DelayedAutostart') === 1) skipped.push(`${set} already delayed`);
					else {
						w.setDword(cell, 'DelayedAutostart', 1);
						done.push(set);
					}
				}
				res.applied = done.length > 0;
				res.detail = [done.length ? `DelayedAutostart=1 in ${done.join(',')}` : '', skipped.join(', ')].filter(Boolean).join('; ') || 'service not found';
			} else if (edit.op === 'boot-helper') {
				const { hive: sys } = openHive('SYSTEM');
				const { hive: sw } = openHive('SOFTWARE');
				// services that exist and auto-start become demand-start; the helper starts them
				const groups = [];
				const moved = [];
				for (const g of edit.groups ?? []) {
					const services = [];
					for (const name of g.services) {
						let found = false;
						for (const set of controlSets(sys)) {
							const k = `${set}\\Services\\${name}`;
							if (sys.getDword(k, 'Start') !== 2) continue;
							sys.setDword(k, 'Start', 3);
							found = true;
						}
						if (found) {
							services.push(name);
							moved.push(name);
						}
					}
					groups.push({ delayMs: g.delayMs, services });
				}
				const dll = buildBootHelperDll({ boostMs: edit.boostMs, groups });
				const hostPath = edit.host.replace(/^%SystemRoot%/i, root);
				const file = ntfs.ntfsLookup(vol, hostPath);
				if (!file) throw new Error(`missing ${hostPath}`);
				if (file.resident || file.compressed) throw new Error(`${hostPath} is resident or compressed`);
				if (file.size < dll.length) throw new Error(`${hostPath} has ${file.size} bytes, the helper needs ${dll.length}`);
				// keep the file length; the loader ignores the zeros after the image
				const image = new Uint8Array(file.size);
				image.set(dll);
				const n = writeFileRanges(disk, vol, file, image, [{ offset: 0, length: file.size }]);
				const winDir = sw.getString('Microsoft\\Windows NT\\CurrentVersion', 'SystemRoot');
				if (!winDir) throw new Error('no SystemRoot in SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion');
				const host = `${winDir}${hostPath.slice(root.length)}`;
				const w = new HiveWriter(sw);
				w.setString(w.ensureKey('Microsoft\\Windows\\CurrentVersion\\Run'), edit.runValue, `${winDir}\\system32\\rundll32.exe ${host},Run`);
				res.applied = true;
				res.detail = `${dll.length}-byte helper over ${hostPath} (${n} sectors), boost ${edit.boostMs} ms, demand start: ${moved.join(', ') || 'none'}`;
			} else if (edit.op === 'reg-delete-value') {
				const { hive } = openHive(edit.hive);
				res.applied = hive.deleteValue(edit.key, edit.value);
				res.detail = res.applied ? 'removed' : 'value not found';
			} else if (edit.op === 'exe-exit-at-entry') {
				const file = ntfs.ntfsLookup(vol, edit.path);
				if (!file) throw new Error(`missing ${edit.path}`);
				const bytes = ntfs.ntfsReadFile(vol, read, file);
				if (!bytes) throw new Error(`cannot read ${edit.path} (resident or compressed)`);
				const patch = exitAtEntryPatch(bytes);
				const n = writeFileRanges(disk, vol, file, patch.bytes, [{ offset: patch.offset, length: patch.length }]);
				res.applied = true;
				res.detail = `entry at file offset 0x${patch.offset.toString(16)} -> push 0; call [0x${patch.iatVa.toString(16)}] (kernel32!ExitProcess), ${n} sector`;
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
		log(`${res.applied ? 'ok  ' : 'skip'} ${edit.op} ${edit.service ?? edit.path ?? edit.host ?? `${edit.hive}\\${edit.key}\\${edit.value}`}: ${res.detail}`);
		results.push(res);
	}
	for (const { hive, file, path } of hives.values()) {
		if (hive.edits.length === 0) continue;
		// a broken cell chain or key list stops the boot (or silently loses the hive), so a
		// hive that fails the structural check is never written
		const problems = checkHive(hive);
		if (problems.length) throw new Error(`${path} failed the hive check after the edits, not written: ${problems.slice(0, 5).join('; ')}`);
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
