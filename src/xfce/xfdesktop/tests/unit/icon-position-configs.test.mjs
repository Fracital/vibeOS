import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
	XfdesktopIconPositionConfigs, PositionLevel, newPositionConfig, setIconPosition, getMonitorDisplayNames,
	sha1Hex, xfwMonitorBuildIdentifier, xfwBroadwayMonitor, gListSort,
} from '../../icon-positions.ts';
import { loadConfigsFromBytes, saveIcons, scalarEqual, wasmStrtol } from '../../icon-position-yaml.ts';
import { IconPositionStore, formatIso8601, xfceRcLocaleFromEnv, xfdesktopIconPositionsTryMigrate } from '../../icon-position-store.ts';
import { GStrHashTable, gStrHash } from '../../ghash-table.ts';

// The host oracle (reference xfdesktop-icon-position-configs.c, vendored
// libyaml 0.2.5, host GLib, emscripten musl strtox for the wasm32 strtol)
// ran each script; expected is its output. The driver below is its TS twin.
const cases = JSON.parse(readFileSync('src/xfce/xfdesktop/fixtures/icon-position-configs-oracle.json', 'utf8'));

const enc = new TextEncoder();
const hexBytes = b => b.length === 0 ? '-' : Buffer.from(b).toString('hex');
const cstr = s => { const b = enc.encode(s); const n = b.indexOf(0); return n < 0 ? b : b.subarray(0, n); };
const putStr = s => s == null ? 'NULL' : hexBytes(cstr(s));
const fromHex = h => h === '-' ? '' : new TextDecoder().decode(Buffer.from(h, 'hex'));
const PATH = '/home/user/.config/xfce4/desktop/icons.screen0.yaml';

function run(input, script) {
	const lines = [];
	const configs = new XfdesktopIconPositionConfigs(() => {});
	let pool = [];
	const monitors = [];
	const poolIndex = c => { let i = pool.indexOf(c); if (i < 0) { pool.push(c); i = pool.length - 1; } return i; };
	const dump = () => {
		lines.push(`configs ${configs.getConfigs().length}`);
		for (const c of configs.getConfigs()) {
			lines.push(`config ${poolIndex(c)} level ${c.level}`);
			for (const [id, m] of c.monitors) lines.push(` monitor ${putStr(id)} ${putStr(m.displayName)} ${m.geometry.x} ${m.geometry.y} ${m.geometry.width} ${m.geometry.height}`);
			for (const [id, p] of c.iconPositions) lines.push(` icon ${putStr(id)} ${p.row >>> 0} ${p.col >>> 0} ${p.lastSeen}`);
		}
	};
	let file = input;
	for (const raw of script) {
		const a = raw.split(' ');
		switch (a[0]) {
			case 'load': {
				pool = [];
				const result = loadConfigsFromBytes(file, PATH);
				configs.reset();
				configs.replaceAfterLoad(result.configs, false);
				lines.push(`load ${result.ok ? 1 : 0} ` + (result.error ? `${putStr(result.error.message)} ${result.error.code}` : '- -'));
				dump();
				break;
			}
			case 'dump': dump(); break;
			case 'new': lines.push(`new ${poolIndex(newPositionConfig(Number(a[1])))}`); break;
			case 'mon': monitors[+a[1]] = { id: fromHex(a[2]), displayName: fromHex(a[3]), geometry: { x: +a[4], y: +a[5], width: +a[6], height: +a[7] } }; break;
			case 'assign': configs.assignMonitor(pool[+a[1]], monitors[+a[2]]); break;
			case 'unassign': configs.unassignMonitor(monitors[+a[1]]); break;
			case 'add': {
				const r = configs.addMonitor(monitors[+a[1]], +a[2]);
				lines.push(`add ${r.config ? poolIndex(r.config) : -1}` + r.candidates.map(c => ' ' + poolIndex(c)).join(''));
				break;
			}
			case 'set': configs.setIconPosition(pool[+a[1]], fromHex(a[2]), Number(a[3]), Number(a[4]), BigInt(a[5])); break;
			case 'setmig': setIconPosition(pool[+a[1]], fromHex(a[2]), Number(a[3]), Number(a[4])); break;
			case 'rm': configs.removeIcon(pool[+a[1]], fromHex(a[2])); break;
			case 'rmall': configs.removeIconFromAll(fromHex(a[1])); break;
			case 'lookup': {
				const r = configs.lookup(fromHex(a[1]));
				lines.push(r ? `lookup 1 ${putStr(r.monitor.id)} ${r.row} ${r.col}` : 'lookup 0 NULL -7 -7');
				break;
			}
			case 'names': lines.push('names' + getMonitorDisplayNames(pool[+a[1]]).map(n => ' ' + putStr(n)).join('')); break;
			case 'save': {
				const r = saveIcons(configs.getConfigs());
				lines.push(`save ${'bytes' in r ? 1 : 0}`);
				file = r.bytes;
				lines.push('bytes ' + hexBytes(r.bytes));
				break;
			}
		}
	}
	return lines.join('\n') + '\n';
}

for (const { name, input, script, expected } of cases) {
	test(`position configs match the C oracle: ${name}`, () => {
		assert.equal(run(new Uint8Array(Buffer.from(input, 'base64')), script), expected);
	});
}

test('Broadway monitor identity is the libxfce4windowing SHA-1 of browser|0|Broadway-0', () => {
	assert.equal(sha1Hex(enc.encode('abc')), 'a9993e364706816aba3e25717850c26c9cd0d89d');
	assert.equal(sha1Hex(new Uint8Array(0)), 'da39a3ee5e6b4b0d3255bfef95601890afd80709');
	assert.equal(xfwMonitorBuildIdentifier('browser', '0', null, 'Broadway-0'), 'e57a79b28752409c90076ff7e78100ef220879d4');
	assert.equal(xfwMonitorBuildIdentifier(null, null, null, 'DP-1'), sha1Hex(enc.encode('|DP-1')));
	assert.equal(xfwMonitorBuildIdentifier('a', 'b', 's', 'DP-1'), sha1Hex(enc.encode('a|b|s')));
	assert.deepEqual(xfwBroadwayMonitor(0, { x: 0, y: 0, width: 0, height: 0 }), {
		id: 'e57a79b28752409c90076ff7e78100ef220879d4', displayName: 'Broadway browser page 0 (0x0)', geometry: { x: 0, y: 0, width: 0, height: 0 },
	});
});

test('a fresh Broadway profile saves the bytes the wasm xfdesktop wrote', () => {
	const configs = new XfdesktopIconPositionConfigs(() => {});
	const config = newPositionConfig(PositionLevel.Primary);
	configs.assignMonitor(config, xfwBroadwayMonitor(0, { x: 0, y: 0, width: 0, height: 0 }));
	for (const [id, row] of [['trash:///', 2], ['/', 1], ['/home/user', 0]]) configs.setIconPosition(config, id, row, 0, 0n);
	assert.equal(new TextDecoder().decode(saveIcons(configs.getConfigs()).bytes), '#\n# DO NOT EDIT THIS FILE WHILE XFDESKTOP IS RUNNING\n#\nconfigs:\n- level: 0\n  monitors:\n'
		+ '  - id: "e57a79b28752409c90076ff7e78100ef220879d4"\n    display_name: "Broadway browser page 0 (0x0)"\n    geometry:\n      x: 0\n      y: 0\n      width: 0\n      height: 0\n'
		+ '  icons:\n    "/home/user":\n      row: 0\n      col: 0\n    "/":\n      row: 1\n      col: 0\n    "trash:///":\n      row: 2\n      col: 0\n');
});

test('GStrHashTable hashes like g_str_hash and compares as a Map', () => {
	assert.equal(gStrHash(''), 5381);
	assert.equal(gStrHash('a'), 177670);
	// signed char: 0xC3 0xA9 add -61 and -87
	assert.equal(gStrHash('\u00e9'), (((5381 * 33 - 61) >>> 0) * 33 - 87) >>> 0);
	const a = new GStrHashTable();
	const b = new GStrHashTable();
	for (let i = 0; i < 50; i++) a.set('k' + i, i);
	for (let i = 49; i >= 0; i--) b.set('k' + i, i);
	assert.deepEqual(a, b);
	assert.equal(a.size, 50);
	for (let i = 0; i < 45; i++) assert.equal(a.delete('k' + i), true);
	assert.equal(a.delete('missing'), false);
	assert.deepEqual([...a.keys()].sort(), ['k45', 'k46', 'k47', 'k48', 'k49']);
	a.clear();
	assert.deepEqual([...a], []);
});

test('scalar_equal is a strncmp over the scalar length', () => {
	const scalar = text => ({ value: enc.encode(text) });
	assert.equal(scalarEqual(scalar('configs'), 'configs'), true);
	assert.equal(scalarEqual(scalar('con'), 'configs'), true);
	assert.equal(scalarEqual(scalar(''), 'configs'), true);
	assert.equal(scalarEqual(scalar('configsX'), 'configs'), false);
	assert.equal(scalarEqual({ value: Uint8Array.of(0x63, 0, 0x78) }, 'c'), true);
});

test('strtol follows the wasm32 libc', () => {
	const strtol = text => wasmStrtol(enc.encode(text));
	assert.deepEqual(strtol('2147483647'), { value: 2147483647, erange: false, end: 10 });
	assert.deepEqual(strtol('2147483648'), { value: 2147483647, erange: true, end: 10 });
	assert.deepEqual(strtol('-2147483648'), { value: -2147483648, erange: false, end: 11 });
	assert.deepEqual(strtol('-2147483649'), { value: -2147483648, erange: true, end: 11 });
	assert.deepEqual(strtol('4294967296'), { value: 2147483647, erange: true, end: 10 });
	assert.deepEqual(strtol(' +7x'), { value: 7, erange: false, end: 3 });
	// no digits: endptr is the start of the string
	assert.deepEqual(strtol('  -'), { value: 0, erange: false, end: 0 });
});

test('g_list_sort keeps equal levels in list order', () => {
	const items = [{ level: 0, n: 1 }, { level: 1, n: 2 }, { level: 0, n: 3 }, { level: 2, n: 4 }, { level: 1, n: 5 }];
	assert.deepEqual(gListSort(items, (a, b) => (b.level - a.level) | 0).map(i => i.n), [4, 2, 5, 1, 3]);
});

function memoryFs(files) {
	const operations = [];
	return {
		operations,
		readFile: async path => {
			if (!files.has(path)) throw Object.assign(Error('No such file or directory'), { code: 'ENOENT' });
			const value = files.get(path);
			if (value instanceof Error) throw value;
			return value;
		},
		stat: async path => {
			if (!files.has(path)) throw Object.assign(Error('missing'), { code: 'ENOENT' });
			return { directory: false, size: 0, mtime: 1 };
		},
		mkdir: async (path, recursive) => { operations.push(['mkdir', path, recursive]); },
		writeFileAtomic: async (path, data) => { operations.push(['write', path]); files.set(path, data); },
		renameNoReplace: async (from, to) => { operations.push(['rename', from, to]); files.set(to, files.get(from)); files.delete(from); },
	};
}

const YAML_PATH = '/home/user/.config/xfce4/desktop/icons.screen0.yaml';

test('store schedules one save a second after a change and flushes it on dispose', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		const fs = memoryFs(new Map());
		const store = new IconPositionStore(fs, YAML_PATH, () => {}, () => {});
		const config = newPositionConfig(PositionLevel.Primary);
		store.configs.assignMonitor(config, { id: 'm', displayName: 'M', geometry: { x: 0, y: 0, width: 1, height: 1 } });
		store.configs.setIconPosition(config, '/a', 1, 2, 0n);
		mock.timers.tick(999);
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(fs.operations.length, 0);
		mock.timers.tick(1);
		for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
		assert.deepEqual(fs.operations.map(op => op[0]), ['mkdir', 'write']);
		store.configs.removeIcon(config, '/a');
		await store.dispose();
		assert.deepEqual(fs.operations.map(op => op[0]), ['mkdir', 'write', 'mkdir', 'write']);
		await store.dispose();
		assert.equal(fs.operations.length, 4);
	} finally {
		mock.timers.reset();
	}
});

test('store load: missing file is silent, invalid data is logged and moved aside', async () => {
	const messages = [];
	const missing = memoryFs(new Map());
	const store = new IconPositionStore(missing, YAML_PATH, () => {}, text => messages.push(text));
	await store.load();
	assert.deepEqual(messages, []);
	assert.deepEqual(missing.operations, []);

	const fs = memoryFs(new Map([[YAML_PATH, enc.encode('configs:\n- level: -1\n')]]));
	const invalid = new IconPositionStore(fs, YAML_PATH, () => {}, text => messages.push(text), () => new Date(Date.UTC(2026, 10, 27, 12, 0, 0, 250)));
	await invalid.load();
	assert.deepEqual(messages, [
		'Unable to load icon positions: ' + YAML_PATH + ':2:0: Missing config->level',
		'Backing up invalid icon positions configuration file to xfce4/desktop/icons.screen0.invalid-' + formatIso8601(new Date(Date.UTC(2026, 10, 27, 12, 0, 0, 250))) + '.yaml',
	]);
	assert.equal(fs.operations[0][0], 'rename');
	assert.match(fs.operations[0][2], /\/xfce4\/desktop\/icons\.screen0\.invalid-2026-11-27T.*\.yaml$/);
	assert.equal(invalid.configs.getConfigs().length, 0);
});

test('store load keeps configs parsed before a libyaml error and does not back up', async () => {
	const messages = [];
	const fs = memoryFs(new Map([[YAML_PATH, enc.encode('configs:\n- level: 1\n  icons:\n    a: {row: 1, col: 1}\n    "b\n')]]));
	const store = new IconPositionStore(fs, YAML_PATH, () => {}, text => messages.push(text));
	const result = await store.loadConfigs();
	assert.deepEqual(result, { ok: true, error: { code: 0, message: 'Cannot scan YAML input' } });
	assert.equal(store.configs.getConfigs()[0].iconPositions.get('a').row, 1);
	await store.load();
	assert.deepEqual(messages, []);
	assert.equal(fs.operations.length, 0);
});

test('a read error other than not-found is logged and backed up when the file exists', async () => {
	const messages = [];
	const fs = memoryFs(new Map([[YAML_PATH, Object.assign(Error('Permission denied'), { code: 'EACCES' })]]));
	const store = new IconPositionStore(fs, YAML_PATH, () => {}, text => messages.push(text));
	await store.load();
	assert.equal(messages[0], 'Unable to load icon positions: Failed to open \'' + YAML_PATH + '\': Permission denied');
	assert.equal(fs.operations[0][0], 'rename');
});

test('g_date_time_format_iso8601 shape', () => {
	const stamp = formatIso8601(new Date(Date.UTC(2026, 0, 2, 3, 4, 5, 0)));
	assert.match(stamp, /^2026-01-0\dT\d\d:04:05(Z|[+-]\d\d(:\d\d)?)$/);
	assert.match(formatIso8601(new Date(Date.UTC(2026, 0, 2, 3, 4, 5, 7))), /:05\.007000(Z|[+-])/);
});

test('XfceRc locale is setlocale(LC_MESSAGES) of the wasm32 musl', () => {
	assert.deepEqual(xfceRcLocaleFromEnv({}), { locale: 'C', language: undefined });
	assert.deepEqual(xfceRcLocaleFromEnv({ LANG: 'C.UTF-8' }), { locale: 'C', language: undefined });
	assert.deepEqual(xfceRcLocaleFromEnv({ LANG: 'fr_FR.UTF-8' }), { locale: 'fr_FR.UTF-8', language: undefined });
	assert.deepEqual(xfceRcLocaleFromEnv({ LANG: 'fr_FR.UTF-8', LC_MESSAGES: 'de_DE', LANGUAGE: 'de:fr' }), { locale: 'de_DE', language: 'de:fr' });
	assert.deepEqual(xfceRcLocaleFromEnv({ LC_ALL: 'pt_BR', LC_MESSAGES: 'de_DE' }), { locale: 'pt_BR', language: undefined });
	assert.deepEqual(xfceRcLocaleFromEnv({ LANG: 'x/y' }), { locale: 'C', language: undefined });
	assert.deepEqual(xfceRcLocaleFromEnv({ LANG: 'a'.repeat(24) }), { locale: 'C', language: undefined });
});

// The corrected expectation for models.test.mjs 'legacy migration reads
// XfceRc groups, locale entries and strtol semantics': icon_positions
// iterate in GHashTable bucket order, and row=4294967296 is ERANGE for the
// wasm32 strtol, so that group falls back to -1 and is not migrated.
test('legacy migration with wasm32 strtol and GHashTable order', async () => {
	const file = enc.encode('row=1\ncol=0\n[localized]\nrow=0\ncol=0\nrow[fr]=1\ncol[fr_CA]=1\n[escaped]\nrow=\\ 1tail\ncol=not-a-number\n[duplicate]\nrow=0\n[duplicate]\ncol=1\n[overflow]\nrow=9223372036854775808\ncol=0\n[wrap]\nrow=4294967296\ncol=1\n[no-col]\nrow=1\n');
	const fs = {
		stat: async path => {
			if (!path.endsWith('icons.screen0.rc')) throw Object.assign(Error('missing'), { code: 'ENOENT' });
			return { directory: false, mtime: 1 };
		},
		readFile: async () => file,
	};
	let migrated = null;
	const channel = { getCached: () => migrated, setProperty: async (_, ids) => { migrated = ids; } };
	const workarea = { x: 0, y: 0, width: 216, height: 216 };
	const iconView = { gridGeometryForMetrics: () => ({ firstRow: 0, firstCol: 0, lastRow: 1, lastCol: 1 }) };
	const config = await xfdesktopIconPositionsTryMigrate(fs, channel, ['/config'], { id: 'm', workarea }, [workarea], PositionLevel.Primary, iconView, xfceRcLocaleFromEnv({ LANG: 'fr_CA.UTF-8' }));
	assert.deepEqual([...config.iconPositions].map(([id, p]) => [id, p.row, p.col]).sort(), [
		['[NULL]', 1, 0], ['duplicate', 0, 1], ['escaped', 1, 0], ['localized', 1, 1],
	]);
	const expectedOrder = new GStrHashTable();
	for (const id of ['[NULL]', 'localized', 'escaped', 'duplicate']) expectedOrder.set(id, 0);
	assert.deepEqual([...config.iconPositions.keys()], [...expectedOrder.keys()]);
	assert.deepEqual(migrated, ['m']);
	assert.equal(await xfdesktopIconPositionsTryMigrate(fs, channel, ['/config'], { id: 'm', workarea }, [workarea], PositionLevel.Primary, iconView), null);
});
