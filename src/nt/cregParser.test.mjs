import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { CregLazyHive, isCregHive, mountCregHiveLazy } = await import('./cregParser.ts');
const { NtRegistry } = await import('./registry.ts');

// a CREG file: header, RGKN with one 0x1c entry per key, one RGDB block with the records
function buildCreg(keys) {
	// keys: [{ name, parent (index or -1), values: [[name, type, bytes]] }]
	const rgknHeader = 0x20;
	const rgknSize = rgknHeader + keys.length * 0x1c;
	const entryOff = (i) => rgknHeader + i * 0x1c;
	const records = keys.map((k, i) => {
		const name = Buffer.from(k.name, 'latin1');
		const vals = (k.values ?? []).map(([vn, type, data]) => {
			const n = Buffer.from(vn, 'latin1');
			const b = Buffer.alloc(0x0c + n.length + data.length);
			b.writeUInt32LE(type, 0);
			b.writeUInt16LE(n.length, 8);
			b.writeUInt16LE(data.length, 0x0a);
			n.copy(b, 0x0c);
			Buffer.from(data).copy(b, 0x0c + n.length);
			return b;
		});
		const body = Buffer.concat([name, ...vals]);
		const rec = Buffer.alloc(0x14 + body.length);
		rec.writeUInt32LE(rec.length, 0);
		rec.writeUInt16LE(i, 4);
		rec.writeUInt16LE(0, 6);
		rec.writeUInt32LE(rec.length, 8);
		rec.writeUInt16LE(name.length, 0x0c);
		rec.writeUInt16LE(vals.length, 0x0e);
		body.copy(rec, 0x14);
		return rec;
	});
	const rgdbBody = Buffer.concat(records);
	const rgdb = Buffer.alloc(0x20 + rgdbBody.length);
	rgdb.write('RGDB', 0, 'latin1');
	rgdb.writeUInt32LE(rgdb.length, 4);
	rgdbBody.copy(rgdb, 0x20);
	const rgkn = Buffer.alloc(rgknSize);
	rgkn.write('RGKN', 0, 'latin1');
	rgkn.writeUInt32LE(rgknSize, 4);
	rgkn.writeUInt32LE(entryOff(0), 8);
	keys.forEach((k, i) => {
		const at = entryOff(i);
		const kids = keys.map((kk, j) => [kk, j]).filter(([kk]) => kk.parent === i).map(([, j]) => j);
		const sibs = k.parent < 0 ? [] : keys.map((kk, j) => [kk, j]).filter(([kk]) => kk.parent === k.parent).map(([, j]) => j);
		const next = sibs[sibs.indexOf(i) + 1];
		rgkn.writeUInt32LE(k.parent < 0 ? 0xffffffff : entryOff(k.parent), at + 0x0c);
		rgkn.writeUInt32LE(kids.length ? entryOff(kids[0]) : 0xffffffff, at + 0x10);
		rgkn.writeUInt32LE(next !== undefined ? entryOff(next) : 0xffffffff, at + 0x14);
		rgkn.writeUInt16LE(i, at + 0x18);
		rgkn.writeUInt16LE(0, at + 0x1a);
	});
	const header = Buffer.alloc(0x20);
	header.write('CREG', 0, 'latin1');
	header.writeUInt32LE(0x10000, 4);
	header.writeUInt32LE(0x20 + rgknSize, 8);
	header.writeUInt16LE(1, 0x10);
	return new Uint8Array(Buffer.concat([header, rgkn, rgdb]));
}

const sz = (s) => Buffer.from(`${s}\0`, 'latin1');
const dw = (n) => {
	const b = Buffer.alloc(4);
	b.writeUInt32LE(n);
	return b;
};

const SYSTEM = buildCreg([
	{ name: '', parent: -1 },
	{ name: 'SOFTWARE', parent: 0 },
	{ name: 'System', parent: 0 },
	{ name: 'Classes', parent: 1 },
	{ name: '.avi', parent: 3, values: [['', 1, sz('AVIFile')], ['Content Type', 1, sz('video/avi')]] },
	{ name: 'MPlayer', parent: 3 },
	{ name: 'CLSID', parent: 5, values: [['', 1, sz('{00022601-0000-0000-C000-000000000046}')]] },
	{ name: 'CurrentControlSet', parent: 2, values: [['Flags', 4, dw(7)]] },
]);

test('a CREG file lists keys through the RGKN links and reads values from the RGDB records', () => {
	assert.ok(isCregHive(SYSTEM));
	const hive = new CregLazyHive(SYSTEM);
	assert.deepEqual(hive.children(hive.rootOffset).map((c) => c.name), ['SOFTWARE', 'System']);
	const sw = hive.children(hive.rootOffset)[0];
	const classes = hive.children(sw.offset)[0];
	const avi = hive.children(classes.offset).find((c) => c.name === '.avi');
	assert.deepEqual(hive.values(avi.offset), [
		{ name: '', value: { type: 1, data: 'AVIFile' } },
		{ name: 'Content Type', value: { type: 1, data: 'video/avi' } },
	]);
});

test('SYSTEM.DAT mounts as HKLM with HKCR from SOFTWARE\\Classes; USER.DAT gives HKCU from .DEFAULT', () => {
	const reg = new NtRegistry('/p');
	mountCregHiveLazy(reg, 'SYSTEM.DAT', SYSTEM);
	assert.equal(reg.queryValue('HKEY_CLASSES_ROOT\\MPlayer\\CLSID', '').data, '{00022601-0000-0000-C000-000000000046}');
	assert.equal(reg.queryValue('HKLM\\System\\CurrentControlSet', 'Flags').data, 7);
	const user = buildCreg([
		{ name: '', parent: -1 },
		{ name: '.DEFAULT', parent: 0 },
		{ name: 'Control Panel', parent: 1, values: [['Beep', 1, sz('yes')]] },
	]);
	mountCregHiveLazy(reg, 'USER.DAT', user);
	assert.equal(reg.queryValue('HKCU\\Control Panel', 'Beep').data, 'yes');
	assert.equal(reg.queryValue('HKU\\.DEFAULT\\Control Panel', 'Beep').data, 'yes');
});
