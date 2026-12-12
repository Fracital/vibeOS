import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { RegistryHive } = await import('./hivePatch.ts');
const { HiveWriter, checkHive, lhHash, baseBlockChecksum, REG_SZ } = await import('./hiveWrite.ts');
const ntfs = await import('./ntfsExtentMap.ts');

// Real hives come from the boot profiler's chunk cache (tooling/profile-guest-boot.mjs fills
// /tmp/vibedos-cache/<os>); an image that is not cached is skipped.
const CACHE = process.env.VIBEDOS_CACHE ?? '/tmp/vibedos-cache';
const CHUNK = 262144;
const IMAGES = ['winxp', 'win2k', 'tiny7', 'tiny81', 'tiny10', 'tiny11'];

function chunkReader(os) {
	const dir = `${CACHE}/${os}`;
	const chunks = new Map();
	return (lba, count) => {
		const out = new Uint8Array(count * 512);
		for (let s = 0; s < count; s++) {
			const byte = (lba + s) * 512;
			const c = Math.floor(byte / CHUNK);
			const f = `${dir}/chunk-${c}.bin`;
			let b = chunks.get(c);
			if (!b) {
				if (!existsSync(f)) throw new Error(`uncached chunk ${f}`);
				b = readFileSync(f);
				chunks.set(c, b);
			}
			out.set(b.subarray(byte - c * CHUNK, byte - c * CHUNK + 512), s * 512);
		}
		return out;
	};
}

function loadHive(os, name) {
	if (!existsSync(`${CACHE}/${os}/chunk-0.bin`)) return null;
	try {
		const read = chunkReader(os);
		for (const lba of ntfs.findNtfsPartitions(read)) {
			const vol = ntfs.readNtfsVolume(read, lba);
			for (const root of ['\\Windows', '\\WINNT']) {
				const f = ntfs.ntfsLookup(vol, `${root}\\System32\\config\\${name}`);
				if (f) return ntfs.ntfsReadFile(vol, read, f);
			}
		}
	} catch {
		return null;
	}
	return null;
}

// every key path and value (name, type, data) under `path`, for before/after comparison
function dump(hive, path = '') {
	const out = new Map();
	const walk = (cell, p) => {
		out.set(p, null);
		for (const v of hive.values(cell)) {
			const d = hive.getValueData(p, v.name);
			out.set(`${p}::${v.name}`, `${v.type}:${d ? Buffer.from(d.data).toString('hex') : 'big'}`);
		}
		for (const s of hive.subkeys(cell)) walk(s.cell, p ? `${p}\\${s.name}` : s.name);
	};
	walk(path ? hive.findKey(path) : hive.rootCell, path);
	return out;
}

function diff(before, after) {
	const changed = [];
	for (const [k, v] of after) if (!before.has(k) || before.get(k) !== v) changed.push(k);
	for (const k of before.keys()) if (!after.has(k)) changed.push(`-${k}`);
	return changed.sort();
}

test('lh hash matches the values Windows stores', () => {
	// the hash of every lh entry in a real SYSTEM hive must equal lhHash(name)
	const bytes = loadHive('tiny10', 'SYSTEM');
	if (!bytes) return;
	const hive = new RegistryHive(bytes);
	const cs = hive.findKey('ControlSet001\\Services');
	const nk = 0x1000 + cs + 4;
	const list = 0x1000 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(nk + 0x1c, true) + 4;
	assert.equal(String.fromCharCode(bytes[list], bytes[list + 1]), 'lh');
	const dv = new DataView(bytes.buffer, bytes.byteOffset);
	const subs = hive.subkeys(cs);
	for (let i = 0; i < 20; i++) assert.equal(dv.getUint32(list + 8 + i * 8, true), lhHash(subs[i].name), subs[i].name);
});

for (const os of IMAGES) {
	test(`${os}: unedited hives pass the structural check`, () => {
		for (const name of ['SYSTEM', 'SOFTWARE']) {
			const bytes = loadHive(os, name);
			if (!bytes) return;
			const hive = new RegistryHive(bytes);
			assert.deepEqual(checkHive(hive), [], `${os} ${name}`);
			assert.equal(new DataView(bytes.buffer, bytes.byteOffset).getUint32(0x1fc, true), baseBlockChecksum(bytes));
		}
	});

	test(`${os}: accelerator edits add exactly the new keys and values`, () => {
		const sysBytes = loadHive(os, 'SYSTEM');
		const swBytes = loadHive(os, 'SOFTWARE');
		if (!sysBytes || !swBytes) return;
		const sys = new RegistryHive(sysBytes);
		const cs = sys.currentControlSet();
		const before = dump(sys, cs);
		const w = new HiveWriter(sys);
		const seq = [sysBytes.subarray(4, 12).join(',')];
		// a new value on an existing key, a new value on Control, a replaced value and a new key
		const svc = sys
			.subkeys(sys.findKey(`${cs}\\Services`))
			.find((s) => sys.getDword(`${cs}\\Services\\${s.name}`, 'Start') === 2 && sys.getDword(`${cs}\\Services\\${s.name}`, 'DelayedAutostart') === null);
		w.setDword(svc.cell, 'DelayedAutostart', 1);
		w.setDword(sys.findKey(`${cs}\\Control`), 'AutostartDelay', 30000);
		w.setDword(svc.cell, 'DelayedAutostart', 0);
		w.setDword(svc.cell, 'DelayedAutostart', 1);
		const k = w.ensureKey(`${cs}\\Services\\vibeTest\\Nested`);
		w.setString(k, 'Text', 'C:\\Windows\\system32\\a-long-enough-string.exe /x', REG_SZ);
		assert.deepEqual(checkHive(sys), []);
		assert.equal(sysBytes.subarray(4, 12).join(','), seq[0], 'sequence numbers untouched');
		const again = new RegistryHive(sysBytes.slice());
		assert.equal(again.getDword(`${cs}\\Services\\${svc.name}`, 'DelayedAutostart'), 1);
		assert.equal(again.getDword(`${cs}\\Control`, 'AutostartDelay'), 30000);
		assert.equal(again.getString(`${cs}\\Services\\vibeTest\\Nested`, 'Text'), 'C:\\Windows\\system32\\a-long-enough-string.exe /x');
		const changed = diff(before, dump(again, cs));
		const expect = [`${cs}\\Control::AutostartDelay`, `${cs}\\Services\\${svc.name}::DelayedAutostart`, `${cs}\\Services\\vibeTest`, `${cs}\\Services\\vibeTest\\Nested`, `${cs}\\Services\\vibeTest\\Nested::Text`];
		// key names keep the image's case (Tiny 7 has ControlSet001\services)
		assert.deepEqual(changed.map((s) => s.toLowerCase()), expect.map((s) => s.toLowerCase()).sort());

		const sw = new RegistryHive(swBytes);
		const ifeo = 'Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options';
		const swBefore = dump(sw, 'Microsoft\\Windows NT\\CurrentVersion\\Winlogon');
		const sww = new HiveWriter(sw);
		const perf = sww.ensureKey(`${ifeo}\\explorer.exe\\PerfOptions`);
		sww.setDword(perf, 'CpuPriorityClass', 6);
		const run = sww.ensureKey('Microsoft\\Windows\\CurrentVersion\\Run');
		sww.setString(run, 'vibeTest', 'x.exe', REG_SZ);
		assert.deepEqual(checkHive(sw), []);
		const sw2 = new RegistryHive(swBytes.slice());
		assert.equal(sw2.getDword(`${ifeo}\\explorer.exe\\PerfOptions`, 'CpuPriorityClass'), 6);
		assert.equal(sw2.getString('Microsoft\\Windows\\CurrentVersion\\Run', 'vibeTest'), 'x.exe');
		assert.deepEqual(diff(swBefore, dump(sw2, 'Microsoft\\Windows NT\\CurrentVersion\\Winlogon')), []);
	});

	test(`${os}: a full hive grows into the file slack with a new hbin`, () => {
		const bytes = loadHive(os, 'SYSTEM');
		if (!bytes) return;
		const hive = new RegistryHive(bytes);
		const w = new HiveWriter(hive);
		const len = w.dataLength;
		const slack = w.slackBytes();
		const key = w.ensureKey('vibeGrow');
		// values bigger than any free cell force new hbins until the slack runs out
		const big = new Uint8Array(8000).fill(0x41);
		let n = 0;
		try {
			for (; n < 64; n++) w.setValue(key, `v${n}`, 3, big);
		} catch (e) {
			assert.match(e.message, /file slack/);
		}
		assert.ok(w.dataLength <= len + slack);
		if (slack >= 0x3000) assert.ok(w.dataLength > len, 'a new hbin was added');
		assert.deepEqual(checkHive(hive), []);
		const again = new RegistryHive(bytes.slice());
		assert.equal(again.values(again.findKey('vibeGrow')).length, n);
		assert.equal(new DataView(bytes.buffer, bytes.byteOffset).getUint32(0x1fc, true), baseBlockChecksum(bytes));
	});
}

test('freed cells merge with free neighbours', () => {
	const bytes = loadHive('winxp', 'SYSTEM');
	if (!bytes) return;
	const hive = new RegistryHive(bytes);
	const w = new HiveWriter(hive);
	const free0 = w.freeBytes();
	const a = w.alloc(100);
	const b = w.alloc(100);
	w.free(a);
	w.free(b);
	assert.equal(w.freeBytes(), free0);
	assert.deepEqual(checkHive(hive), []);
});

test('a dirty hive is refused', () => {
	const bytes = loadHive('winxp', 'SYSTEM');
	if (!bytes) return;
	const copy = bytes.slice();
	copy[4] ^= 1;
	assert.throws(() => new HiveWriter(new RegistryHive(copy)), /dirty/);
});
