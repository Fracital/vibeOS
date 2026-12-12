import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { brotliCompressSync } from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtRegistry } = await import('./registry.ts');
const { RegValueType } = await import('./types.ts');
const { isRegfHive, parseRegfHive, mountRegfHive, mountRegfHiveLazy, resolveStandardHiveMountPoint } = await import('./regfParser.ts');
const {
	ALL_WINDOWS_CATALOG_OS_IDS,
	CatalogMetadataIndex,
	clearWindowsCatalogCache,
	encodeBytesBase64,
	fetchWindowsCatalogIndex,
	fetchOsCatalog,
	getOsFallbackChain,
	listCatalogAppsForOs,
	resolveCatalogAppForOs,
	identifyCatalogSoftware,
} = await import('./windowsCatalog.ts');
const {
	CatalogShadowFs,
	WindowsPrefixManager,
	getPrefixPath,
	sha256Hex,
} = await import('./prefixManager.ts');
const {
	clearMountedVmDisks,
	notifyVmDiskWrite,
	registerRunningVmDisk,
} = await import('../dom/vmDiskMount.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs(initialFiles = {}) {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user']);

	function ensureParents(p) {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	}

	for (const [k, v] of Object.entries(initialFiles)) {
		ensureParents(k);
		files.set(k, v instanceof Uint8Array ? new Uint8Array(v) : enc.encode(String(v)));
	}

	return {
		files,
		dirs,
		async readFile(path) {
			const b = files.get(path);
			if (!b) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async writeFile(path, data) {
			ensureParents(path);
			files.set(path, enc.encode(String(data)));
		},
		async readFileBytes(path) {
			const b = files.get(path);
			if (!b) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async writeFileBytes(path, data) {
			ensureParents(path);
			files.set(path, new Uint8Array(data));
		},
		async readdir(path) {
			if (!dirs.has(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			const prefix = path === '/' ? '/' : path + '/';
			const names = new Set();
			for (const d of dirs) {
				if (d !== path && d.startsWith(prefix)) {
					const seg = d.slice(prefix.length).split('/')[0];
					if (seg) names.add(seg);
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix)) {
					const seg = f.slice(prefix.length).split('/')[0];
					if (seg) names.add(seg);
				}
			}
			return [...names].sort();
		},
		async mkdir(path, opts) {
			if (opts?.recursive) {
				const parts = path.split('/').filter(Boolean);
				let cur = '';
				for (const part of parts) {
					cur += '/' + part;
					dirs.add(cur);
				}
			} else {
				dirs.add(path);
			}
		},
		async rm(path, opts) {
			files.delete(path);
			if (opts?.recursive) {
				const prefix = path + '/';
				for (const f of [...files.keys()]) {
					if (f.startsWith(prefix)) files.delete(f);
				}
				for (const d of [...dirs]) {
					if (d === path || d.startsWith(prefix)) dirs.delete(d);
				}
			}
		},
		async exists(path) {
			return files.has(path) || dirs.has(path);
		},
		async stat(path) {
			if (files.has(path)) {
				return { isFile: true, isDirectory: false, size: files.get(path).byteLength, mtimeMs: 1000 };
			}
			if (dirs.has(path)) {
				return { isFile: false, isDirectory: true, size: 0, mtimeMs: 1000 };
			}
			throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
		},
		async rename(from, to) {
			const b = files.get(from);
			if (!b) throw Object.assign(new Error(`ENOENT: ${from}`), { code: 'ENOENT' });
			ensureParents(to);
			files.set(to, b);
			files.delete(from);
		},
	};
}

function utf16LeBytes(str, withNull = true) {
	const len = withNull ? str.length + 1 : str.length;
	const out = new Uint8Array(len * 2);
	for (let i = 0; i < str.length; i++) {
		const c = str.charCodeAt(i);
		out[i * 2] = c & 0xff;
		out[i * 2 + 1] = (c >> 8) & 0xff;
	}
	return out;
}

function multiSzBytes(items) {
	return utf16LeBytes(items.join('\0') + '\0', true);
}

/**
 * Builds a valid Windows NT binary regf hive buffer for deterministic unit tests.
 */
function buildTestRegfHive(treeSpec, options = {}) {
	const HBIN_START = 0x1000;
	const hbinHeaderSize = 0x20;
	const cells = [];
	let cursor = hbinHeaderSize;

	function align8(n) {
		return (n + 7) & ~7;
	}

	function allocCell(payloadBytes) {
		const totalSize = align8(4 + payloadBytes.byteLength);
		const cellOffset = cursor;
		const buf = new Uint8Array(totalSize);
		const dv = new DataView(buf.buffer);
		dv.setInt32(0, -totalSize, true);
		buf.set(payloadBytes, 4);
		cells.push({ offset: cellOffset, bytes: buf });
		cursor += totalSize;
		return cellOffset;
	}

	function writeValue(valSpec) {
		const nameBytes = enc.encode(valSpec.name);
		let rawData;
		if (valSpec.type === RegValueType.REG_SZ || valSpec.type === RegValueType.REG_EXPAND_SZ) {
			rawData = utf16LeBytes(valSpec.data, true);
		} else if (valSpec.type === RegValueType.REG_DWORD) {
			rawData = new Uint8Array(4);
			new DataView(rawData.buffer).setUint32(0, valSpec.data >>> 0, true);
		} else if (valSpec.type === RegValueType.REG_QWORD) {
			rawData = new Uint8Array(8);
			new DataView(rawData.buffer).setBigUint64(0, BigInt(valSpec.data), true);
		} else if (valSpec.type === RegValueType.REG_MULTI_SZ) {
			rawData = multiSzBytes(valSpec.data);
		} else {
			rawData = new Uint8Array(valSpec.data);
		}

		let rawDataSize = rawData.byteLength;
		let dataOffset = 0xffffffff;
		if (valSpec.inline && rawData.byteLength <= 4) {
			rawDataSize = (rawData.byteLength | 0x80000000) >>> 0;
			const tmp = new Uint8Array(4);
			tmp.set(rawData);
			dataOffset = new DataView(tmp.buffer).getUint32(0, true);
		} else if (rawData.byteLength > 16344) {
			// Encode as a real 'db' big-data cell split into 16344-byte chunks.
			const chunkOffsets = [];
			for (let pos = 0; pos < rawData.byteLength; pos += 16344) {
				chunkOffsets.push(allocCell(rawData.subarray(pos, Math.min(rawData.byteLength, pos + 16344))));
			}
			const segList = new Uint8Array(chunkOffsets.length * 4);
			const segDv = new DataView(segList.buffer);
			chunkOffsets.forEach((off, i) => segDv.setUint32(i * 4, off, true));
			const segListOffset = allocCell(segList);
			const dbPayload = new Uint8Array(8);
			const dbDv = new DataView(dbPayload.buffer);
			dbPayload[0] = 0x64; // 'd'
			dbPayload[1] = 0x62; // 'b'
			dbDv.setUint16(2, chunkOffsets.length, true);
			dbDv.setUint32(4, segListOffset, true);
			dataOffset = allocCell(dbPayload);
		} else if (rawData.byteLength > 0) {
			dataOffset = allocCell(rawData);
		}

		const vk = new Uint8Array(0x14 + nameBytes.byteLength);
		const dv = new DataView(vk.buffer);
		vk[0] = 0x76; // 'v'
		vk[1] = 0x6b; // 'k'
		dv.setUint16(0x02, nameBytes.byteLength, true);
		dv.setUint32(0x04, rawDataSize, true);
		dv.setUint32(0x08, dataOffset, true);
		dv.setUint32(0x0c, valSpec.type, true);
		dv.setUint16(0x10, 0x0001, true); // VALUE_COMP_NAME (ASCII)
		vk.set(nameBytes, 0x14);
		return allocCell(vk);
	}

	function writeSubkeyList(childOffsets, listType = 'lf') {
		if (listType === 'ri') {
			const leafOffset = writeSubkeyList(childOffsets, 'lh');
			const ri = new Uint8Array(4 + 4);
			const dv = new DataView(ri.buffer);
			ri[0] = 0x72; // 'r'
			ri[1] = 0x69; // 'i'
			dv.setUint16(2, 1, true);
			dv.setUint32(4, leafOffset, true);
			return allocCell(ri);
		}
		if (listType === 'li') {
			const li = new Uint8Array(4 + childOffsets.length * 4);
			const dv = new DataView(li.buffer);
			li[0] = 0x6c; // 'l'
			li[1] = 0x69; // 'i'
			dv.setUint16(2, childOffsets.length, true);
			childOffsets.forEach((off, i) => dv.setUint32(4 + i * 4, off, true));
			return allocCell(li);
		}
		const payload = new Uint8Array(4 + childOffsets.length * 8);
		const dv = new DataView(payload.buffer);
		payload[0] = 0x6c; // 'l'
		payload[1] = listType === 'lh' ? 0x68 : 0x66; // 'h' or 'f'
		dv.setUint16(2, childOffsets.length, true);
		childOffsets.forEach((off, i) => {
			dv.setUint32(4 + i * 8, off, true);
			dv.setUint32(8 + i * 8, 0x12345678, true);
		});
		return allocCell(payload);
	}

	function writeKey(nodeSpec, parentOffset) {
		const childOffsets = (nodeSpec.subkeys ?? []).map((child) => writeKey(child, 0xffffffff));
		const subkeysListOffset =
			childOffsets.length > 0 ? writeSubkeyList(childOffsets, nodeSpec.listType ?? 'lf') : 0xffffffff;

		const valueOffsets = (nodeSpec.values ?? []).map((v) => writeValue(v));
		let valuesListOffset = 0xffffffff;
		if (valueOffsets.length > 0) {
			const vlist = new Uint8Array(valueOffsets.length * 4);
			const vdv = new DataView(vlist.buffer);
			valueOffsets.forEach((off, i) => vdv.setUint32(i * 4, off, true));
			valuesListOffset = allocCell(vlist);
		}

		const nameBytes = enc.encode(nodeSpec.name);
		const nk = new Uint8Array(0x4c + nameBytes.byteLength);
		const dv = new DataView(nk.buffer);
		nk[0] = 0x6e; // 'n'
		nk[1] = 0x6b; // 'k'
		dv.setUint16(0x02, 0x0020, true); // KEY_COMP_NAME (ASCII)
		dv.setBigUint64(0x04, 133000000000000000n, true);
		dv.setUint32(0x10, parentOffset, true);
		dv.setUint32(0x14, childOffsets.length, true);
		dv.setUint32(0x1c, subkeysListOffset, true);
		dv.setUint32(0x24, valueOffsets.length, true);
		dv.setUint32(0x28, valuesListOffset, true);
		dv.setUint16(0x48, nameBytes.byteLength, true);
		nk.set(nameBytes, 0x4c);
		return allocCell(nk);
	}

	const rootOffset = writeKey(treeSpec, 0xffffffff);
	const hbinSize = Math.ceil(cursor / 0x1000) * 0x1000;
	const totalBytes = HBIN_START + hbinSize;
	const out = new Uint8Array(totalBytes);
	const dv = new DataView(out.buffer);

	// Base block header ('regf')
	out.set(enc.encode('regf'), 0x00);
	dv.setUint32(0x04, 1, true);
	dv.setUint32(0x08, 1, true);
	dv.setUint32(0x14, 1, true);
	dv.setUint32(0x18, 5, true);
	dv.setUint32(0x1c, 0, true);
	dv.setUint32(0x20, 1, true);
	dv.setUint32(0x24, rootOffset, true);
	dv.setUint32(0x28, hbinSize, true);
	dv.setUint32(0x2c, 1, true);
	if (options.fileName) {
		out.set(utf16LeBytes(options.fileName, true).subarray(0, 64), 0x30);
	}

	// Single hbin header at 0x1000
	out.set(enc.encode('hbin'), HBIN_START);
	dv.setUint32(HBIN_START + 4, 0, true);
	dv.setUint32(HBIN_START + 8, hbinSize, true);

	for (const cell of cells) {
		out.set(cell.bytes, HBIN_START + cell.offset);
	}
	return out;
}

function makeFakePeBytes(label) {
	const header = new Uint8Array(128);
	header[0] = 0x4d; // 'M'
	header[1] = 0x5a; // 'Z'
	const text = enc.encode(label);
	header.set(text.subarray(0, 100), 16);
	return header;
}

test('regfParser parses real binary regf hives (nk, lf/lh/li/ri, vk inline/normal/db) and mounts into NtRegistry', () => {
	const bigBinary = new Uint8Array(20000);
	for (let i = 0; i < bigBinary.length; i++) bigBinary[i] = i & 0xff;

	const softwareHive = buildTestRegfHive(
		{
			name: 'CMI-CreateHive{WIN7-SOFTWARE}',
			listType: 'ri',
			subkeys: [
				{
					name: 'Microsoft',
					listType: 'lh',
					subkeys: [
						{
							name: 'Windows NT',
							listType: 'li',
							subkeys: [
								{
									name: 'CurrentVersion',
									values: [
										{ name: 'ProductName', type: RegValueType.REG_SZ, data: 'Windows 7 Ultimate' },
										{ name: 'CurrentBuild', type: RegValueType.REG_SZ, data: '7601' },
										{ name: 'SystemRoot', type: RegValueType.REG_EXPAND_SZ, data: '%SystemDrive%\\Windows' },
										{ name: 'InstallDate', type: RegValueType.REG_DWORD, data: 0x4ce7a512, inline: true },
										{ name: 'DigitalProductId', type: RegValueType.REG_BINARY, data: [0xde, 0xad, 0xbe, 0xef] },
										{ name: 'QwordMetric', type: RegValueType.REG_QWORD, data: 0x0102030405060708n },
										{ name: 'MultiPath', type: RegValueType.REG_MULTI_SZ, data: ['C:\\Windows', 'C:\\Windows\\System32'] },
										{ name: 'BigPayload', type: RegValueType.REG_BINARY, data: bigBinary },
										{ name: 'EmptyNone', type: RegValueType.REG_NONE, data: [0x01, 0x02] },
									],
								},
							],
						},
					],
				},
			],
		},
		{ fileName: 'SOFTWARE' },
	);

	assert.equal(isRegfHive(softwareHive), true);
	const parsed = parseRegfHive(softwareHive);
	assert.equal(parsed.header.fileName, 'SOFTWARE');
	assert.equal(parsed.root.name, 'CMI-CreateHive{WIN7-SOFTWARE}');
	assert.equal(parsed.stats.keyCount, 4);
	assert.equal(parsed.stats.valueCount, 9);

	const reg = new NtRegistry('/home/user/.vibedos/prefixes/win7');
	const mountRes = mountRegfHive(reg, resolveStandardHiveMountPoint('SOFTWARE.hive'), parsed);
	assert.equal(mountRes.mountPoint, 'HKLM\\SOFTWARE');
	assert.equal(mountRes.valuesMounted, 9);

	const cv = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion';
	assert.equal(reg.queryString(cv, 'ProductName'), 'Windows 7 Ultimate');
	assert.equal(reg.queryString(cv, 'CurrentBuild'), '7601');
	assert.equal(reg.queryString(cv, 'SystemRoot'), '%SystemDrive%\\Windows');
	assert.deepEqual(reg.queryValue(cv, 'InstallDate'), { type: RegValueType.REG_DWORD, data: 0x4ce7a512 });
	assert.deepEqual(reg.queryValue(cv, 'QwordMetric'), { type: RegValueType.REG_QWORD, data: 0x0102030405060708n });
	assert.deepEqual(reg.queryValue(cv, 'MultiPath'), {
		type: RegValueType.REG_MULTI_SZ,
		data: ['C:\\Windows', 'C:\\Windows\\System32'],
	});
	const bigVal = reg.queryValue(cv, 'BigPayload');
	assert.equal(bigVal?.type, RegValueType.REG_BINARY);
	assert.equal(bigVal.data.byteLength, 20000);
	assert.equal(bigVal.data[19999], 19999 & 0xff);

	// Verify SYSTEM hive CurrentControlSet aliasing via Select\Current = 2 -> ControlSet002.
	const systemHive = buildTestRegfHive({
		name: 'ROOT',
		listType: 'lf',
		subkeys: [
			{
				name: 'Select',
				values: [{ name: 'Current', type: RegValueType.REG_DWORD, data: 2, inline: true }],
			},
			{
				name: 'ControlSet002',
				subkeys: [
					{
						name: 'Control',
						values: [{ name: 'SystemStartOptions', type: RegValueType.REG_SZ, data: 'NOEXECUTE=OPTIN' }],
					},
				],
			},
		],
	});
	mountRegfHive(reg, 'HKLM\\SYSTEM', systemHive);
	assert.equal(reg.queryString('HKLM\\SYSTEM\\CurrentControlSet\\Control', 'SystemStartOptions'), 'NOEXECUTE=OPTIN');
});

test('lazy hive mount reads keys on first access, merges SOFTWARE\\Classes into HKCR and aliases CurrentControlSet', () => {
	const softwareHive = buildTestRegfHive({
		name: 'ROOT',
		listType: 'lh',
		subkeys: [
			{
				name: 'Classes',
				listType: 'lf',
				subkeys: [
					{ name: '.txt', values: [{ name: '', type: RegValueType.REG_SZ, data: 'txtfile' }] },
					{
						name: 'CLSID',
						subkeys: [
							{
								name: '{00000000-0000-0000-0000-000000000001}',
								subkeys: [{ name: 'InprocServer32', values: [{ name: '', type: RegValueType.REG_EXPAND_SZ, data: '%SystemRoot%\\system32\\x.dll' }] }],
							},
						],
					},
				],
			},
			{
				name: 'Microsoft',
				subkeys: [{ name: 'Windows NT', subkeys: [{ name: 'CurrentVersion', values: [{ name: 'ProductName', type: RegValueType.REG_SZ, data: 'Windows 7 Ultimate' }] }] }],
			},
		],
	});
	const reg = new NtRegistry('/home/user/.vibedos/prefixes/win7');
	const res = mountRegfHiveLazy(reg, 'HKLM\\SOFTWARE', softwareHive);
	assert.equal(res.keysMounted, 2);
	const cv = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion';
	// the hive overrides the seeded default product name
	assert.equal(reg.queryString(cv, 'ProductName'), 'Windows 7 Ultimate');
	// a write after the mount wins over the hive
	reg.setValue(cv, 'ProductName', { type: RegValueType.REG_SZ, data: 'Changed' });
	assert.equal(reg.queryString(cv, 'ProductName'), 'Changed');
	assert.equal(reg.queryString('HKCR\\CLSID\\{00000000-0000-0000-0000-000000000001}\\InprocServer32', ''), '%SystemRoot%\\system32\\x.dll');
	assert.equal(reg.queryString('HKLM\\SOFTWARE\\Classes\\.txt', ''), 'txtfile');
	assert.ok(reg.enumSubKeys('HKCR').includes('CLSID'));
	assert.equal(reg.hasKey('HKCR\\CLSID\\{missing}'), false);
	// save() leaves keys nobody opened in the hive
	assert.ok(!reg.serializeWineRegFile('HKLM').toLowerCase().includes('inprocserver32'));
	assert.ok(reg.exportRegText('HKLM\\SOFTWARE\\Classes\\CLSID').includes('InprocServer32'));

	const systemHive = buildTestRegfHive({
		name: 'ROOT',
		listType: 'lf',
		subkeys: [
			{ name: 'Select', values: [{ name: 'Current', type: RegValueType.REG_DWORD, data: 2, inline: true }] },
			{ name: 'ControlSet001', subkeys: [{ name: 'Control', values: [{ name: 'Which', type: RegValueType.REG_SZ, data: 'one' }] }] },
			{ name: 'ControlSet002', subkeys: [{ name: 'Control', values: [{ name: 'Which', type: RegValueType.REG_SZ, data: 'two' }] }] },
		],
	});
	mountRegfHiveLazy(reg, 'HKLM\\SYSTEM', systemHive);
	assert.equal(reg.queryString('HKLM\\SYSTEM\\CurrentControlSet\\Control', 'Which'), 'two');
});

test('windowsCatalog fetches Brotli catalogs, resolves SysWOW64 x86 binaries, and falls back across editions', async () => {
	clearWindowsCatalogCache();
	const fetchCounts = new Map();

	const win11NotepadX86 = makeFakePeBytes('WIN11-SYSWOW64-NOTEPAD');
	const win7CalcX86 = makeFakePeBytes('WIN7-X86-CALC');

	const mockRoutes = new Map([
		[
			'https://mock.catalog/index.json.br',
			brotliCompressSync(
				enc.encode(
					JSON.stringify({
						schemaVersion: 1,
						editions: {
							win11: { osId: 'win11', displayName: 'Windows 11 24H2', catalogUrl: 'win11/catalog.json.br' },
							win7: { osId: 'win7', displayName: 'Windows 7 SP1', catalogUrl: 'win7/catalog.json.br' },
						},
						compatibilityMatrix: {
							'calc.exe': { win7: 'sha-win7-calc' },
						},
					}),
				),
			),
		],
		[
			'https://mock.catalog/win11/catalog.json.br',
			brotliCompressSync(
				enc.encode(
					JSON.stringify({
						schemaVersion: 1,
						osId: 'win11',
						displayName: 'Windows 11 24H2',
						ntVersion: '10.0',
						buildNumber: '26100',
						hives: [],
						binaries: [
							{
								name: 'notepad.exe',
								path: 'Windows/System32/notepad.exe',
								arch: 'x64',
								fileVersion: '10.0.26100.1',
								sha256: 'sha-win11-notepad-x64',
								size: 250000,
								encoding: 'br',
							},
							{
								name: 'notepad.exe',
								path: 'Windows/SysWOW64/notepad.exe',
								arch: 'x86',
								fileVersion: '10.0.26100.1',
								sha256: 'sha-win11-notepad-x86',
								size: win11NotepadX86.byteLength,
								encoding: 'br',
							},
							{
								name: 'calc.exe',
								path: 'Windows/System32/calc.exe',
								arch: 'x64',
								fileVersion: '10.0.26100.1',
								sha256: 'sha-win11-calc-x64',
								size: 48000,
								encoding: 'br',
							},
						],
					}),
				),
			),
		],
		[
			'https://mock.catalog/win7/catalog.json.br',
			brotliCompressSync(
				enc.encode(
					JSON.stringify({
						schemaVersion: 1,
						osId: 'win7',
						displayName: 'Windows 7 SP1',
						ntVersion: '6.1',
						buildNumber: '7601',
						hives: [],
						binaries: [
							{
								name: 'calc.exe',
								path: 'Windows/System32/calc.exe',
								arch: 'x86',
								fileVersion: '6.1.7601.17514',
								sha256: 'sha-win7-calc',
								size: win7CalcX86.byteLength,
								encoding: 'br',
							},
						],
					}),
				),
			),
		],
	]);

	const fetchImpl = async (url) => {
		fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1);
		const body = mockRoutes.get(url);
		if (!body) return new Response(null, { status: 404 });
		return new Response(body, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
	};

	const opts = { baseUrl: 'https://mock.catalog', fetchImpl };

	const index = await fetchWindowsCatalogIndex(opts);
	assert.equal(index.editions.win11.displayName, 'Windows 11 24H2');

	// Verify memoization: second call does not re-fetch index.
	await fetchWindowsCatalogIndex(opts);
	assert.equal(fetchCounts.get('https://mock.catalog/index.json.br'), 1);

	// Prefer SysWOW64 x86 notepad on win11.
	const notepad = await resolveCatalogAppForOs('win11', 'notepad', opts);
	assert.ok(notepad);
	assert.equal(notepad.sourceOsId, 'win11');
	assert.equal(notepad.isFallback, false);
	assert.equal(notepad.entry.arch, 'x86');
	assert.equal(notepad.entry.path, 'Windows/SysWOW64/notepad.exe');

	// win11 only ships x64 calc.exe, so it falls back to win7 x86 calc.exe.
	const calc = await resolveCatalogAppForOs('win11', 'calc.exe', opts);
	assert.ok(calc);
	assert.equal(calc.requestedOsId, 'win11');
	assert.equal(calc.sourceOsId, 'win7');
	assert.equal(calc.isFallback, true);
	assert.equal(calc.entry.arch, 'x86');
	assert.equal(calc.entry.fileVersion, '6.1.7601.17514');

	// Verify modular packages were automatically synthesized on win11.
	const win11Cat = await fetchOsCatalog('win11', opts);
	assert.ok(win11Cat.packages.some((p) => p.id === 'accessories'));
	const idInfo = await identifyCatalogSoftware('win11', 'C:\\Windows\\SysWOW64\\notepad.exe', opts);
	assert.ok(idInfo);
	assert.equal(idInfo.osId, 'win11');
	assert.equal(idInfo.packageId, 'accessories');
	assert.equal(idInfo.fileVersion, '10.0.26100.1');
});

test('WindowsPrefixManager provisions DOS, Win3.1, and Win7 prefixes with modular packages, hives, and CatalogShadowFs', async () => {
	clearWindowsCatalogCache();
	const blobFetches = [];

	const notepadBytes = makeFakePeBytes('WIN7-NOTEPAD-BINARY');
	const solBytes = makeFakePeBytes('WIN7-SOLITAIRE-BINARY');
	const editComBytes = enc.encode('FREEDOS-EDIT-COM-PAYLOAD');
	const win31ProgmanBytes = makeFakePeBytes('WIN31-PROGMAN-NE');

	const win7SoftwareHive = buildTestRegfHive({
		name: 'CMI-CreateHive{WIN7}',
		subkeys: [
			{
				name: 'Microsoft',
				subkeys: [
					{
						name: 'Windows NT',
						subkeys: [
							{
								name: 'CurrentVersion',
								values: [
									{ name: 'ProductName', type: RegValueType.REG_SZ, data: 'Windows 7 Professional' },
									{ name: 'CurrentBuildNumber', type: RegValueType.REG_SZ, data: '7601' },
								],
							},
						],
					},
				],
			},
		],
	});

	const mockRoutes = new Map([
		[
			'https://mock.prefix/index.json',
			enc.encode(
				JSON.stringify({
					schemaVersion: 1,
					editions: {
						freedos: { osId: 'freedos', displayName: 'FreeDOS 1.3', family: 'dos', catalogUrl: 'freedos/catalog.json' },
						win31: { osId: 'win31', displayName: 'Windows 3.11', family: 'win16', catalogUrl: 'win31/catalog.json' },
						win7: { osId: 'win7', displayName: 'Windows 7 SP1', family: 'winnt', catalogUrl: 'win7/catalog.json' },
					},
				}),
			),
		],
		[
			'https://mock.prefix/freedos/catalog.json',
			enc.encode(
				JSON.stringify({
					schemaVersion: 1,
					osId: 'freedos',
					displayName: 'FreeDOS 1.3',
					family: 'dos',
					hives: [],
					packages: [
						{
							id: 'fs-layout',
							name: 'Filesystem Layout',
							category: 'fs-layout',
							osId: 'freedos',
							files: [],
							compressedBytes: 120,
							uncompressedBytes: 512,
						},
						{
							id: 'accessories',
							name: 'DOS Utilities',
							category: 'accessories',
							osId: 'freedos',
							compressedBytes: 64,
							uncompressedBytes: editComBytes.byteLength,
							files: [
								{
									name: 'EDIT.COM',
									path: 'FDOS/BIN/EDIT.COM',
									arch: 'dos16',
									fileVersion: '0.9a',
									sha256: 'sha-freedos-edit',
									size: editComBytes.byteLength,
									encoding: 'br',
								},
							],
						},
					],
				}),
			),
		],
		[
			'https://mock.prefix/win31/catalog.json',
			enc.encode(
				JSON.stringify({
					schemaVersion: 1,
					osId: 'win31',
					displayName: 'Windows 3.11',
					family: 'win16',
					hives: [],
					packages: [
						{
							id: 'shell',
							name: 'Program Manager',
							category: 'shell',
							osId: 'win31',
							compressedBytes: 100,
							uncompressedBytes: win31ProgmanBytes.byteLength,
							files: [
								{
									name: 'PROGMAN.EXE',
									path: 'WINDOWS/PROGMAN.EXE',
									arch: 'win16',
									fileVersion: '3.11.0.300',
									sha256: 'sha-win31-progman',
									size: win31ProgmanBytes.byteLength,
									encoding: 'br',
								},
							],
						},
					],
				}),
			),
		],
		[
			'https://mock.prefix/win7/catalog.json',
			enc.encode(
				JSON.stringify({
					schemaVersion: 1,
					osId: 'win7',
					displayName: 'Windows 7 SP1',
					family: 'winnt',
					ntVersion: '6.1',
					buildNumber: '7601',
					hives: [{ name: 'SOFTWARE', path: 'hives/SOFTWARE.hive.br', encoding: 'br', size: win7SoftwareHive.byteLength }],
					packages: [
						{
							id: 'accessories',
							name: 'Windows 7 Accessories',
							category: 'accessories',
							osId: 'win7',
							defaultInstalled: true,
							compressedBytes: 90,
							uncompressedBytes: notepadBytes.byteLength,
							files: [
								{
									name: 'notepad.exe',
									path: 'Windows/System32/notepad.exe',
									arch: 'x86',
									fileVersion: '6.1.7601.17514',
									sha256: 'sha-win7-notepad',
									size: notepadBytes.byteLength,
									encoding: 'br',
								},
							],
						},
						{
							id: 'games',
							name: 'Windows 7 Games',
							category: 'games',
							osId: 'win7',
							defaultInstalled: false,
							compressedBytes: 80,
							uncompressedBytes: solBytes.byteLength,
							files: [
								{
									name: 'sol.exe',
									path: 'Program Files/Microsoft Games/Solitaire/sol.exe',
									arch: 'x86',
									fileVersion: '6.1.7600.16385',
									sha256: 'sha-win7-sol',
									size: solBytes.byteLength,
									encoding: 'br',
								},
							],
						},
					],
				}),
			),
		],
		[
			'https://mock.prefix/win7/fs-tree.json',
			enc.encode(
				JSON.stringify({
					osId: 'win7',
					directories: ['Windows/System32/drivers', 'Program Files/Internet Explorer'],
				}),
			),
		],
		['https://mock.prefix/win7/hives/SOFTWARE.hive.br', brotliCompressSync(win7SoftwareHive)],
		['https://mock.prefix/blobs/sha-win7-notepad.br', brotliCompressSync(notepadBytes)],
		['https://mock.prefix/blobs/sha-win7-sol.br', brotliCompressSync(solBytes)],
		['https://mock.prefix/blobs/sha-freedos-edit.br', brotliCompressSync(editComBytes)],
		['https://mock.prefix/blobs/sha-win31-progman.br', brotliCompressSync(win31ProgmanBytes)],
	]);

	const fetchImpl = async (url) => {
		if (url.includes('/blobs/')) blobFetches.push(url);
		const body = mockRoutes.get(url);
		if (!body) return new Response(null, { status: 404 });
		return new Response(body, { status: 200 });
	};

	const fs = createMemoryFs();
	const mgr = new WindowsPrefixManager({ baseUrl: 'https://mock.prefix', fetchImpl });

	// 1. Provision FreeDOS and Win3.11 prefixes (modular package composition across DOS/Win16).
	const dosProv = await mgr.provisionWindowsPrefix('freedos', fs);
	assert.equal(dosProv.prefixPath, '/home/user/.vibedos/prefixes/freedos');
	assert.equal(await fs.exists('/home/user/.vibedos/prefixes/freedos/drive_c/FDOS/BIN'), true);
	const dosEditPath = '/home/user/.vibedos/prefixes/freedos/drive_c/FDOS/BIN/EDIT.COM';
	assert.equal(await dosProv.shadowFs.exists(dosEditPath), true);
	assert.equal(blobFetches.length, 0); // Not downloaded yet!
	const dosEditRead = await dosProv.shadowFs.readFile(dosEditPath);
	assert.equal(dosEditRead, 'FREEDOS-EDIT-COM-PAYLOAD');
	assert.equal(blobFetches.length, 1);

	const win31Prov = await mgr.provisionWindowsPrefix('win31', fs);
	assert.equal(await fs.exists('/home/user/.vibedos/prefixes/win31/drive_c/WINDOWS/SYSTEM'), true);
	const win31Id = await mgr.identifyCatalogSoftware('win31', 'WINDOWS/PROGMAN.EXE');
	assert.ok(win31Id);
	assert.equal(win31Id.packageId, 'shell');
	assert.equal(win31Id.arch, 'win16');
	assert.equal(win31Id.fileVersion, '3.11.0.300');

	// 2. Provision Win7 prefix with fs-tree, real SOFTWARE hive, and shadow filesystem.
	const win7Prov = await mgr.provisionWindowsPrefix('win7', fs);
	const win7Prefix = getPrefixPath('win7');
	assert.equal(win7Prefix, '/home/user/.vibedos/prefixes/win7');
	assert.equal(await fs.exists(`${win7Prefix}/drive_c/Windows/System32/drivers`), true);
	assert.equal(await fs.exists(`${win7Prefix}/drive_c/Program Files/Internet Explorer`), true);
	assert.equal(await fs.exists(`${win7Prefix}/drive_c/Users/vibeOS`), true);
	assert.equal(await fs.exists(`${win7Prefix}/hives/SOFTWARE.hive`), true);
	assert.equal(await fs.exists(`${win7Prefix}/prefix.json`), true);

	// Verify real binary hive values are mounted into the edition's NtRegistry AND loadable into fresh registries.
	const cvPath = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion';
	assert.equal(win7Prov.registry.queryString(cvPath, 'ProductName'), 'Windows 7 Professional');
	const freshReg = new NtRegistry(win7Prefix);
	const loadRes = await mgr.loadPrefixHivesIntoRegistry('win7', freshReg, fs);
	assert.equal(loadRes.hivesLoaded, 1);
	assert.equal(freshReg.queryString(cvPath, 'ProductName'), 'Windows 7 Professional');

	// 3. Shadow filesystem: readdir & stat see cataloged notepad.exe BEFORE any blob download.
	const sys32Entries = await win7Prov.shadowFs.readdir(`${win7Prefix}/drive_c/Windows/System32`);
	assert.ok(sys32Entries.includes('notepad.exe'));
	const notepadPath = `${win7Prefix}/drive_c/Windows/System32/notepad.exe`;
	const notepadStat = await win7Prov.shadowFs.stat(notepadPath);
	assert.equal(notepadStat.isFile, true);
	assert.equal(notepadStat.size, notepadBytes.byteLength);
	assert.equal(await fs.exists(notepadPath), false); // Not materialized on disk yet!
	assert.equal(blobFetches.length, 1); // Still only FreeDOS EDIT.COM fetched.

	// First read lazily downloads Brotli blob and materializes it into backingFs.
	const read1 = await win7Prov.shadowFs.readFileBytes(notepadPath);
	assert.deepEqual(read1, notepadBytes);
	assert.equal(await fs.exists(notepadPath), true);
	assert.equal(blobFetches.length, 2);

	// Second read hits materialized VFS overlay without another network fetch.
	const read2 = await win7Prov.shadowFs.readFileBytes(notepadPath);
	assert.deepEqual(read2, notepadBytes);
	assert.equal(blobFetches.length, 2);

	// User write into read-write overlay shadows the read-only catalog layer.
	const customBytes = enc.encode('USER-PATCHED-NOTEPAD');
	await win7Prov.shadowFs.writeFileBytes(notepadPath, customBytes);
	assert.deepEqual(await win7Prov.shadowFs.readFileBytes(notepadPath), customBytes);

	// 4. Optional package installation ('games') exposes sol.exe dynamically in shadowFs & identification.
	const installedBefore = await mgr.listInstalledPackages('win7', fs);
	assert.deepEqual(
		installedBefore.map((p) => p.id),
		['accessories'],
	);
	const solPath = `${win7Prefix}/drive_c/Program Files/Microsoft Games/Solitaire/sol.exe`;
	assert.equal(await win7Prov.shadowFs.exists(solPath), false);

	const installedGames = await mgr.installCatalogPackage('win7', 'games', fs);
	assert.ok(installedGames);
	assert.equal(installedGames.id, 'games');
	assert.equal(await win7Prov.shadowFs.exists(solPath), true);

	const solIdentity = await mgr.identifyCatalogSoftware('win7', solPath);
	assert.ok(solIdentity);
	assert.equal(solIdentity.osId, 'win7');
	assert.equal(solIdentity.packageId, 'games');
	assert.equal(solIdentity.packageName, 'Windows 7 Games');
	assert.equal(solIdentity.fileVersion, '6.1.7600.16385');
});

test('solid Brotli .vpack.br archives support cross-version program packs and per-OS hive/package packs with zero duplicate fetches', async () => {
	clearWindowsCatalogCache();
	const packFetchCounts = new Map();

	const concatBuffers = (chunks) => {
		const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
		const out = new Uint8Array(total);
		let off = 0;
		for (const c of chunks) {
			out.set(c, off);
			off += c.byteLength;
		}
		return out;
	};

	// 1. Cross-version solid program pack: programs/notepad.vpack.br containing WinXP, Win7, and Win11 notepad.
	const xpNotepad = makeFakePeBytes('WINXP-NOTEPAD-5.1');
	const win7Notepad = makeFakePeBytes('WIN7-NOTEPAD-6.1');
	const win11Notepad = makeFakePeBytes('WIN11-NOTEPAD-10.0');
	const notepadProgramPackBr = brotliCompressSync(concatBuffers([xpNotepad, win7Notepad, win11Notepad]));

	// 2. Per-OS solid package pack: win7/packs/accessories.vpack.br containing calc.exe and mspaint.exe.
	const win7Calc = makeFakePeBytes('WIN7-CALC-PACK');
	const win7Paint = makeFakePeBytes('WIN7-MSPAINT-PACK');
	const win7AccessoriesPackBr = brotliCompressSync(concatBuffers([win7Calc, win7Paint]));

	// 3. Per-OS solid hive pack: win7/packs/registry-hives.vpack.br containing SOFTWARE + SYSTEM hives.
	const win7SoftwareHive = buildTestRegfHive({
		name: 'ROOT',
		subkeys: [
			{
				name: 'Microsoft',
				subkeys: [
					{
						name: 'Windows NT',
						subkeys: [
							{
								name: 'CurrentVersion',
								values: [{ name: 'ProductName', type: RegValueType.REG_SZ, data: 'Windows 7 SolidPack' }],
							},
						],
					},
				],
			},
		],
	});
	const win7SystemHive = buildTestRegfHive({
		name: 'ROOT',
		subkeys: [
			{
				name: 'Select',
				values: [{ name: 'Current', type: RegValueType.REG_DWORD, data: 1, inline: true }],
			},
			{
				name: 'ControlSet001',
				subkeys: [
					{
						name: 'Control',
						values: [{ name: 'CurrentUser', type: RegValueType.REG_SZ, data: 'vibeOS' }],
					},
				],
			},
		],
	});
	const win7HivesPackBr = brotliCompressSync(concatBuffers([win7SoftwareHive, win7SystemHive]));

	const mockRoutes = new Map([
		[
			'https://mock.vpack/index.json',
			enc.encode(
				JSON.stringify({
					schemaVersion: 1,
					editions: {
						winxp: { osId: 'winxp', displayName: 'Windows XP', catalogUrl: 'winxp/catalog.json' },
						win7: { osId: 'win7', displayName: 'Windows 7', catalogUrl: 'win7/catalog.json' },
						win11: { osId: 'win11', displayName: 'Windows 11', catalogUrl: 'win11/catalog.json' },
					},
				}),
			),
		],
		[
			'https://mock.vpack/winxp/catalog.json',
			enc.encode(
				JSON.stringify({
					schemaVersion: 1,
					osId: 'winxp',
					displayName: 'Windows XP',
					hives: [],
					packages: [
						{
							id: 'accessories',
							name: 'XP Accessories',
							category: 'accessories',
							osId: 'winxp',
							compressedBytes: notepadProgramPackBr.byteLength,
							uncompressedBytes: xpNotepad.byteLength,
							files: [
								{
									name: 'notepad.exe',
									path: 'Windows/System32/notepad.exe',
									arch: 'x86',
									fileVersion: '5.1.2600.5512',
									sha256: 'sha-xp-notepad',
									size: xpNotepad.byteLength,
									packUrl: 'programs/notepad.vpack.br',
									packOffset: 0,
								},
							],
						},
					],
				}),
			),
		],
		[
			'https://mock.vpack/win7/catalog.json',
			enc.encode(
				JSON.stringify({
					schemaVersion: 1,
					osId: 'win7',
					displayName: 'Windows 7',
					hives: [
						{
							name: 'SOFTWARE',
							path: 'hives/SOFTWARE.hive',
							packUrl: 'packs/registry-hives.vpack.br',
							packOffset: 0,
							size: win7SoftwareHive.byteLength,
						},
						{
							name: 'SYSTEM',
							path: 'hives/SYSTEM.hive',
							packUrl: 'packs/registry-hives.vpack.br',
							packOffset: win7SoftwareHive.byteLength,
							size: win7SystemHive.byteLength,
						},
					],
					packages: [
						{
							id: 'accessories',
							name: 'Win7 Accessories',
							category: 'accessories',
							osId: 'win7',
							packUrl: 'packs/accessories.vpack.br',
							compressedBytes: win7AccessoriesPackBr.byteLength,
							uncompressedBytes: win7Calc.byteLength + win7Paint.byteLength,
							files: [
								{
									name: 'calc.exe',
									path: 'Windows/System32/calc.exe',
									arch: 'x86',
									fileVersion: '6.1.7601.17514',
									sha256: 'sha-win7-calc-pack',
									size: win7Calc.byteLength,
									packOffset: 0,
								},
								{
									name: 'mspaint.exe',
									path: 'Windows/System32/mspaint.exe',
									arch: 'x86',
									fileVersion: '6.1.7601.17514',
									sha256: 'sha-win7-paint-pack',
									size: win7Paint.byteLength,
									packOffset: win7Calc.byteLength,
								},
								{
									name: 'notepad.exe',
									path: 'Windows/System32/notepad.exe',
									arch: 'x86',
									fileVersion: '6.1.7601.17514',
									sha256: 'sha-win7-notepad-pack',
									size: win7Notepad.byteLength,
									packUrl: 'programs/notepad.vpack.br',
									packOffset: xpNotepad.byteLength,
								},
							],
						},
					],
				}),
			),
		],
		[
			'https://mock.vpack/win11/catalog.json',
			enc.encode(
				JSON.stringify({
					schemaVersion: 1,
					osId: 'win11',
					displayName: 'Windows 11',
					hives: [],
					packages: [
						{
							id: 'accessories',
							name: 'Win11 Accessories',
							category: 'accessories',
							osId: 'win11',
							compressedBytes: notepadProgramPackBr.byteLength,
							uncompressedBytes: win11Notepad.byteLength,
							files: [
								{
									name: 'notepad.exe',
									path: 'Windows/SysWOW64/notepad.exe',
									arch: 'x86',
									fileVersion: '10.0.26100.1',
									sha256: 'sha-win11-notepad-pack',
									size: win11Notepad.byteLength,
									packUrl: 'programs/notepad.vpack.br',
									packOffset: xpNotepad.byteLength + win7Notepad.byteLength,
								},
							],
						},
					],
				}),
			),
		],
		['https://mock.vpack/programs/notepad.vpack.br', notepadProgramPackBr],
		['https://mock.vpack/win7/packs/accessories.vpack.br', win7AccessoriesPackBr],
		['https://mock.vpack/win7/packs/registry-hives.vpack.br', win7HivesPackBr],
	]);

	const fetchImpl = async (url) => {
		if (url.endsWith('.vpack.br')) {
			packFetchCounts.set(url, (packFetchCounts.get(url) ?? 0) + 1);
		}
		const body = mockRoutes.get(url);
		if (!body) return new Response(null, { status: 404 });
		return new Response(body, { status: 200 });
	};

	const fs = createMemoryFs();
	const mgr = new WindowsPrefixManager({ baseUrl: 'https://mock.vpack', fetchImpl });

	// Provision Win7: fetches registry-hives.vpack.br ONCE and mounts BOTH SOFTWARE & SYSTEM hives.
	const win7Prov = await mgr.provisionWindowsPrefix('win7', fs);
	assert.equal(packFetchCounts.get('https://mock.vpack/win7/packs/registry-hives.vpack.br'), 1);
	assert.equal(
		win7Prov.registry.queryString('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', 'ProductName'),
		'Windows 7 SolidPack',
	);
	assert.equal(
		win7Prov.registry.queryString('HKLM\\SYSTEM\\CurrentControlSet\\Control', 'CurrentUser'),
		'vibeOS',
	);

	// Reading calc.exe fetches win7/packs/accessories.vpack.br ONCE and materializes both calc.exe and mspaint.exe.
	const calcPath = `${win7Prov.prefixPath}/drive_c/Windows/System32/calc.exe`;
	const paintPath = `${win7Prov.prefixPath}/drive_c/Windows/System32/mspaint.exe`;
	assert.deepEqual(await win7Prov.shadowFs.readFileBytes(calcPath), win7Calc);
	assert.equal(packFetchCounts.get('https://mock.vpack/win7/packs/accessories.vpack.br'), 1);
	assert.deepEqual(await win7Prov.shadowFs.readFileBytes(paintPath), win7Paint);
	assert.equal(packFetchCounts.get('https://mock.vpack/win7/packs/accessories.vpack.br'), 1);

	// Cross-version program pack: fetching WinXP, Win7, and Win11 Notepad hits programs/notepad.vpack.br ONCE total!
	const xpProv = await mgr.provisionWindowsPrefix('winxp', fs);
	const win11Prov = await mgr.provisionWindowsPrefix('win11', fs);
	assert.deepEqual(
		await xpProv.shadowFs.readFileBytes(`${xpProv.prefixPath}/drive_c/Windows/System32/notepad.exe`),
		xpNotepad,
	);
	assert.equal(packFetchCounts.get('https://mock.vpack/programs/notepad.vpack.br'), 1);

	assert.deepEqual(
		await win7Prov.shadowFs.readFileBytes(`${win7Prov.prefixPath}/drive_c/Windows/System32/notepad.exe`),
		win7Notepad,
	);
	assert.deepEqual(
		await win11Prov.shadowFs.readFileBytes(`${win11Prov.prefixPath}/drive_c/Windows/SysWOW64/notepad.exe`),
		win11Notepad,
	);
	assert.equal(packFetchCounts.get('https://mock.vpack/programs/notepad.vpack.br'), 1);
});

test('CatalogMetadataIndex answers 2,000-file System32 listing, DLL metadata, and deduplicated icons in < 5ms with 0 blob fetches', async () => {
	clearWindowsCatalogCache();
	let networkFetches = 0;

	const files = [];
	const fixedMtime = 1733800000000;
	for (let i = 0; i < 2000; i++) {
		const isDll = i % 4 !== 0;
		const name = isDll ? `sysmod_${String(i).padStart(4, '0')}.dll` : `tool_${String(i).padStart(4, '0')}.exe`;
		files.push({
			name,
			path: `Windows/System32/${name}`,
			arch: 'x86',
			subsystem: isDll ? 'IMAGE_SUBSYSTEM_WINDOWS_GUI' : 'IMAGE_SUBSYSTEM_WINDOWS_CUI',
			fileVersion: `10.0.19041.${i}`,
			productVersion: '10.0.19041.1',
			fileDescription: isDll ? `System DLL #${i}` : `Windows Tool #${i}`,
			companyName: 'Microsoft Corporation',
			imports: isDll ? ['ntdll.dll'] : ['kernel32.dll', 'user32.dll', 'ntdll.dll'],
			isDll,
			iconId: isDll ? 'shell-dll' : i % 8 === 0 ? 'pack-icon' : 'shell-exe',
			sha256: `sha-sys32-${i}`,
			size: 4096 + i * 16,
			mtime: fixedMtime,
			packageId: 'system-files',
		});
	}

	const iconSliceBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
	const iconsPackBr = brotliCompressSync(iconSliceBytes);

	const catalog = {
		schemaVersion: 2,
		osId: 'win10',
		displayName: 'Windows 10 22H2',
		family: 'winnt',
		hives: [],
		icons: {
			'shell-dll': 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
			'shell-exe': 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAAC',
			'pack-icon': {
				packUrl: 'packs/icons.vpack.br',
				packOffset: 0,
				size: iconSliceBytes.byteLength,
				mimeType: 'image/png',
			},
		},
		binaries: files,
		packages: [
			{
				id: 'system-files',
				name: 'System Files',
				category: 'system-files',
				osId: 'win10',
				files,
				compressedBytes: 100000,
				uncompressedBytes: 500000,
				defaultInstalled: true,
			},
		],
	};

	// Stage catalog in local vibeOS rootfs (/catalogs/win10/catalog.json) so provisioning makes 0 network fetches.
	const fs = createMemoryFs({
		'/catalogs/win10/catalog.json': JSON.stringify(catalog),
	});
	const fetchImpl = async (url) => {
		networkFetches++;
		if (url.endsWith('/win10/packs/icons.vpack.br')) {
			return new Response(iconsPackBr, { status: 200 });
		}
		return new Response(null, { status: 404 });
	};

	const mgr = new WindowsPrefixManager({ baseUrl: 'https://mock.local', fetchImpl });
	const prov = await mgr.provisionWindowsPrefix('win10', fs);
	assert.equal(networkFetches, 0, 'provisioning from local rootfs /catalogs/ must make 0 network fetches');

	// Verify persisted compact metadata bundle in both prefix and shared store.
	assert.equal(await fs.exists(`${prov.prefixPath}/catalog-meta.json`), true);
	assert.equal(await fs.exists('/usr/share/vibedos/catalogs/win10/catalog-meta.json'), true);

	const index = prov.shadowFs.getMetadataIndex();
	assert.equal(index.fileCount, 2000);
	assert.equal(index.iconCount, 3);

	const t0 = performance.now();
	const dirNames = await prov.shadowFs.readdir(`${prov.prefixPath}/drive_c/Windows/System32`);
	const dirMeta = prov.shadowFs.listDirectoryWithMetadata('C:\\Windows\\System32');
	const dllInfo = prov.shadowFs.getFileInfo('Windows/System32/sysmod_1999.dll');
	const dllStat = await prov.shadowFs.stat(`${prov.prefixPath}/drive_c/Windows/System32/sysmod_1999.dll`);
	const iconUri = index.getIconDataUri('Windows/System32/sysmod_1999.dll');
	const elapsedMs = performance.now() - t0;

	assert.equal(dirNames.length, 2000);
	assert.equal(dirMeta.length, 2000);
	assert.ok(elapsedMs < 5, `2,000-file System32 metadata lookup took ${elapsedMs.toFixed(2)}ms (expected < 5ms)`);
	assert.equal(networkFetches, 0, 'listing & metadata queries must trigger 0 blob fetches');

	assert.ok(dllInfo);
	assert.equal(dllInfo.isDll, true);
	assert.equal(dllInfo.fileVersion, '10.0.19041.1999');
	assert.equal(dllInfo.fileDescription, 'System DLL #1999');
	assert.equal(dllInfo.companyName, 'Microsoft Corporation');
	assert.deepEqual(dllInfo.imports, ['ntdll.dll']);
	assert.equal(dllInfo.iconId, 'shell-dll');
	assert.equal(iconUri, 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB');
	assert.equal(dllStat.isFile, true);
	assert.equal(dllStat.size, 4096 + 1999 * 16);

	// Verify icons.vpack.br slice resolution.
	const resolvedPackIcon = await index.resolveIconDataUriAsync('Windows/System32/tool_0000.exe', {
		baseUrl: 'https://mock.local',
		fetchImpl,
	});
	assert.equal(resolvedPackIcon, `data:image/png;base64,${encodeBytesBase64(iconSliceBytes)}`);
	assert.equal(networkFetches, 1);

	// Verify serialized JSON round-trip restores all 2,000 files and icons offline.
	const restored = CatalogMetadataIndex.fromJSON(
		JSON.parse(await fs.readFile(`${prov.prefixPath}/catalog-meta.json`)),
	);
	assert.equal(restored.fileCount, 2000);
	assert.equal(restored.getFileInfo('Windows/System32/tool_0004.exe')?.fileDescription, 'Windows Tool #4');
	assert.equal(restored.getIconDataUri('Windows/System32/sysmod_0001.dll'), iconUri);
});

test('CatalogShadowFs readFileRange serves PE headers with 0 fetches and full/past-header reads return 100% byte-identical solid pack bytes', async () => {
	clearWindowsCatalogCache();
	let packFetches = 0;

	// Build a deterministic 8 KiB PE-like binary and compute its real SHA-256.
	const fullExe = new Uint8Array(8192);
	fullExe[0] = 0x4d; // 'M'
	fullExe[1] = 0x5a; // 'Z'
	fullExe[0x3c] = 0x80; // e_lfanew = 0x80
	fullExe[0x80] = 0x50; // 'P'
	fullExe[0x81] = 0x45; // 'E'
	for (let i = 0x84; i < fullExe.byteLength; i++) {
		fullExe[i] = (i * 31 + 7) & 0xff;
	}
	const expectedSha256 = createHash('sha256').update(fullExe).digest('hex');
	assert.equal(sha256Hex(fullExe), expectedSha256);

	const headerPrefix = fullExe.subarray(0, 512);
	const packBr = brotliCompressSync(fullExe);

	const catalog = {
		schemaVersion: 2,
		osId: 'win7',
		displayName: 'Windows 7 SP1',
		family: 'winnt',
		hives: [],
		binaries: [],
		packages: [
			{
				id: 'accessories',
				name: 'Accessories',
				category: 'accessories',
				osId: 'win7',
				packUrl: 'packs/accessories.vpack.br',
				compressedBytes: packBr.byteLength,
				uncompressedBytes: fullExe.byteLength,
				defaultInstalled: true,
				files: [
					{
						name: 'notepad.exe',
						path: 'Windows/System32/notepad.exe',
						arch: 'x86',
						fileVersion: '6.1.7601.17514',
						sha256: expectedSha256,
						size: fullExe.byteLength,
						packUrl: 'packs/accessories.vpack.br',
						packOffset: 0,
						peHeaderBase64: encodeBytesBase64(headerPrefix),
					},
				],
			},
		],
	};

	const fetchImpl = async (url) => {
		if (url.endsWith('.vpack.br')) {
			packFetches++;
			return new Response(packBr, { status: 200 });
		}
		return new Response(null, { status: 404 });
	};

	const fs = createMemoryFs();
	const shadowFs = new CatalogShadowFs({
		osId: 'win7',
		prefixPath: '/home/user/.vibedos/prefixes/win7',
		backingFs: fs,
		catalog,
		catalogOptions: { baseUrl: 'https://mock.pe', fetchImpl },
	});

	const exePath = '/home/user/.vibedos/prefixes/win7/drive_c/Windows/System32/notepad.exe';

	// (a) Reading [0..512) and [0x80..0x84) from PE header prefix succeeds with 0 network fetches.
	const head512 = await shadowFs.readFileRange(exePath, 0, 512);
	assert.deepEqual(head512, headerPrefix);
	const peSig = await shadowFs.readFileRange(exePath, 0x80, 4);
	assert.deepEqual([...peSig], [0x50, 0x45, 0x00, 0x00]);
	assert.equal(packFetches, 0, 'header-only reads must make 0 network fetches');

	// (b) Reading past the 512-byte header prefix lazily fetches the solid pack ONCE and returns 100% byte-identical bytes.
	const crossSlice = await shadowFs.readFileRange(exePath, 256, 1024);
	assert.equal(packFetches, 1);
	assert.deepEqual(crossSlice, fullExe.subarray(256, 1280));

	// Full read hits cached VFS materialization with 0 extra fetches and matches exact bytes + SHA-256.
	const readAll = await shadowFs.readFileBytes(exePath);
	assert.equal(packFetches, 1);
	assert.equal(readAll.byteLength, fullExe.byteLength);
	assert.deepEqual(readAll, fullExe);
	assert.deepEqual(readAll.subarray(0, 512), head512);
	assert.equal(createHash('sha256').update(readAll).digest('hex'), expectedSha256);
});

test('CatalogShadowFs supports file overwrite, binary patchFile with Overlay Journal, tombstone delete, and revertFile', async () => {
	clearWindowsCatalogCache();
	const origDll = new Uint8Array(256);
	origDll[0] = 0x4d;
	origDll[1] = 0x5a;
	for (let i = 2; i < 256; i++) origDll[i] = i & 0xff;
	const origDllSha = sha256Hex(origDll);

	const origExe = makeFakePeBytes('ORIGINAL-CALC-EXE');
	const origExeSha = sha256Hex(origExe);

	const routes = new Map([
		[`https://mock.ov/blobs/${origDllSha}.br`, brotliCompressSync(origDll)],
		[`https://mock.ov/blobs/${origExeSha}.br`, brotliCompressSync(origExe)],
	]);

	const fetchImpl = async (url) => {
		const body = routes.get(url);
		if (!body) return new Response(null, { status: 404 });
		return new Response(body, { status: 200 });
	};

	const catalog = {
		schemaVersion: 2,
		osId: 'winxp',
		displayName: 'Windows XP SP3',
		family: 'winnt',
		hives: [],
		binaries: [],
		packages: [
			{
				id: 'system-files',
				name: 'System Files',
				category: 'system-files',
				osId: 'winxp',
				compressedBytes: 200,
				uncompressedBytes: 400,
				defaultInstalled: true,
				files: [
					{
						name: 'kernel32.dll',
						path: 'Windows/System32/kernel32.dll',
						arch: 'x86',
						isDll: true,
						sha256: origDllSha,
						size: origDll.byteLength,
						encoding: 'br',
					},
					{
						name: 'calc.exe',
						path: 'Windows/System32/calc.exe',
						arch: 'x86',
						sha256: origExeSha,
						size: origExe.byteLength,
						encoding: 'br',
					},
				],
			},
		],
	};

	const fs = createMemoryFs();
	const prefixPath = '/home/user/.vibedos/prefixes/winxp';
	const shadowFs = new CatalogShadowFs({
		osId: 'winxp',
		prefixPath,
		backingFs: fs,
		catalog,
		catalogOptions: { baseUrl: 'https://mock.ov', fetchImpl },
	});

	const events = [];
	const unsub = shadowFs.onFileChange((ev) => events.push(ev));

	const dllPath = `${prefixPath}/drive_c/Windows/System32/kernel32.dll`;
	const exePath = `${prefixPath}/drive_c/Windows/System32/calc.exe`;

	// 1. Overwrite cataloged EXE with raw Uint8Array bytes via writeFile.
	const customExe = enc.encode('CUSTOM-OVERWRITTEN-CALC');
	await shadowFs.writeFile(exePath, customExe);
	assert.deepEqual(await shadowFs.readFileBytes(exePath), customExe);
	assert.equal((await shadowFs.stat(exePath)).size, customExe.byteLength);

	// 2. Apply two binary byte-range patches to cataloged DLL.
	const patch1 = new Uint8Array([0x90, 0x90, 0x90, 0x90]);
	const patch2 = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
	const entry1 = await shadowFs.patchFile(dllPath, 16, patch1);
	const entry2 = await shadowFs.patchFile(dllPath, 254, patch2); // grows file from 256 -> 258 bytes!

	assert.equal(entry1.op, 'patch');
	assert.equal(entry2.op, 'patch');
	assert.equal(entry2.baseSha256, origDllSha);
	assert.equal(entry2.patches.length, 2);
	assert.equal(entry2.size, 258);

	const patchedDll = await shadowFs.readFileBytes(dllPath);
	assert.equal(patchedDll.byteLength, 258);
	assert.deepEqual([...patchedDll.subarray(16, 20)], [0x90, 0x90, 0x90, 0x90]);
	assert.deepEqual([...patchedDll.subarray(254, 258)], [0xde, 0xad, 0xbe, 0xef]);
	assert.equal(entry2.patchedSha256, createHash('sha256').update(patchedDll).digest('hex'));

	// Verify overlay-journal.json was persisted to disk.
	assert.equal(await fs.exists(`${prefixPath}/overlay-journal.json`), true);
	const journalOnDisk = JSON.parse(await fs.readFile(`${prefixPath}/overlay-journal.json`));
	assert.equal(journalOnDisk.entries['windows/system32/kernel32.dll'].op, 'patch');
	assert.equal(journalOnDisk.entries['windows/system32/calc.exe'].op, 'write');
	assert.equal(shadowFs.listModifiedFiles().length, 2);

	// 3. Delete cataloged file (tombstone shadows catalog entry).
	await shadowFs.deleteFile(exePath);
	assert.equal(await shadowFs.exists(exePath), false);
	assert.equal(shadowFs.getFileInfo(exePath), null);
	const sys32List = await shadowFs.readdir(`${prefixPath}/drive_c/Windows/System32`);
	assert.equal(sys32List.includes('calc.exe'), false);
	assert.equal(sys32List.includes('kernel32.dll'), true);

	// Verify reloading overlay-journal.json into a fresh CatalogShadowFs preserves tombstones & patches.
	const reloaded = new CatalogShadowFs({
		osId: 'winxp',
		prefixPath,
		backingFs: fs,
		catalog,
		catalogOptions: { baseUrl: 'https://mock.ov', fetchImpl },
	});
	await reloaded.loadOverlayJournal();
	assert.equal(await reloaded.exists(exePath), false);
	assert.deepEqual(await reloaded.readFileBytes(dllPath), patchedDll);

	// 4. Revert both files -> clean catalog versions reappear!
	assert.equal(await shadowFs.revertFile(exePath), true);
	assert.equal(await shadowFs.revertFile(dllPath), true);
	assert.equal(await shadowFs.exists(exePath), true);
	assert.deepEqual(await shadowFs.readFileBytes(exePath), origExe);
	assert.deepEqual(await shadowFs.readFileBytes(dllPath), origDll);
	assert.equal(shadowFs.listModifiedFiles().length, 0);

	unsub();
	assert.deepEqual(
		events.map((e) => e.op),
		['write', 'patch', 'patch', 'delete', 'revert', 'revert'],
	);
});

test('Bidirectional sync keeps CatalogShadowFs overlay and mounted running VM disk in sync', async () => {
	clearWindowsCatalogCache();
	clearMountedVmDisks();

	// Mutable mock DiskFilesystem representing a running VM's live disk.
	const vmFiles = new Map([
		['/Windows/System32/win.ini', enc.encode('[windows]\r\nload=\r\n')],
	]);
	const mockDiskFs = {
		fsType: 'ntfs',
		label: 'WIN7VM',
		async stat(p) {
			const hit = vmFiles.get(p);
			if (hit) return { isFile: true, isDirectory: false, size: hit.byteLength, mtimeMs: Date.now() };
			return { isFile: false, isDirectory: true, size: 0, mtimeMs: Date.now() };
		},
		async readdir(p) {
			const prefix = p === '/' ? '/' : `${p}/`;
			const names = new Set();
			for (const k of vmFiles.keys()) {
				if (k.startsWith(prefix)) {
					const seg = k.slice(prefix.length).split('/')[0];
					if (seg) names.add(seg);
				}
			}
			return [...names];
		},
		async readFile(p) {
			const hit = vmFiles.get(p);
			if (!hit) throw new Error(`ENOENT: ${p}`);
			return hit.slice();
		},
		async statfs() {
			return { fsType: 'ntfs', label: 'WIN7VM', totalBytes: 1024 * 1024, freeBytes: 512 * 1024, blockSize: 4096 };
		},
	};

	const mount = registerRunningVmDisk(
		{
			id: 'vibedos-win7-sync',
			name: 'Windows 7 (vibeDOS)',
			group: 'Windows',
			osFamily: 'win2k',
			osLabel: 'Windows 7 SP1',
			description: 'Sync Test VM',
			engine: 'vibedos',
			memoryMb: 512,
			vgaMemoryMb: 16,
			bootOrder: ['hda'],
			acpi: true,
			fastBoot: true,
			bootMenu: false,
			scalePercent: 100,
			audioEnabled: false,
			audioController: 'sb16',
			storage: { hda: { kind: 'hda', source: 'none', label: 'win7.img' } },
			adapters: [],
			serialPorts: [],
			usbEnabled: false,
			sharedFolders: [],
			showMenubar: true,
			showStatusbar: true,
			hostKey: 'ControlRight',
		},
		{ fs: mockDiskFs },
	);

	const fs = createMemoryFs();
	const prefixPath = '/home/user/.vibedos/prefixes/win7';
	const shadowFs = new CatalogShadowFs({
		osId: 'win7',
		prefixPath,
		backingFs: fs,
		catalog: null,
	});
	const mgr = new WindowsPrefixManager();

	// Pre-existing overlay file before attaching sync -> syncPrefixOverlayToVm pushes it.
	await shadowFs.writeFile(`${prefixPath}/drive_c/Windows/System32/preexisting.cfg`, 'pre=1');
	const initialPush = await mgr.syncPrefixOverlayToVm('win7', 'vibedos-win7-sync', { shadowFs, mount });
	assert.equal(initialPush.pushed, 1);
	assert.equal(dec.decode(await mount.readFile('/Windows/System32/preexisting.cfg')), 'pre=1');

	// Attach live bidirectional sync.
	const syncHandle = mgr.attachVmPrefixSync('win7', 'vibedos-win7-sync', { shadowFs, mount });

	// 1. Prefix -> VM: writeFile, patchFile, and deleteFile automatically propagate to the mounted VM disk.
	const configPath = `${prefixPath}/drive_c/Windows/System32/app.cfg`;
	await shadowFs.writeFile(configPath, 'mode=alpha');
	await new Promise((r) => setTimeout(r, 15));
	assert.equal(dec.decode(await mount.readFile('/Windows/System32/app.cfg')), 'mode=alpha');

	await shadowFs.patchFile(configPath, 5, enc.encode('omega'));
	await new Promise((r) => setTimeout(r, 15));
	assert.equal(dec.decode(await mount.readFile('/Windows/System32/app.cfg')), 'mode=omega');

	await shadowFs.deleteFile(configPath);
	await new Promise((r) => setTimeout(r, 15));
	assert.equal(await mount.exists('/Windows/System32/app.cfg'), false);

	// 2. VM -> Prefix: guest writes on the running VM disk sync back into CatalogShadowFs via notifyVmDiskWrite.
	const syncEvents = [];
	const unsub = shadowFs.onFileChange((ev) => syncEvents.push(ev));
	vmFiles.set('/Windows/System32/guest-note.txt', enc.encode('written inside running VM'));
	notifyVmDiskWrite('vibedos-win7-sync', '/Windows/System32/guest-note.txt');
	await new Promise((r) => setTimeout(r, 15));

	const syncedBack = await shadowFs.readFile(`${prefixPath}/drive_c/Windows/System32/guest-note.txt`);
	assert.equal(syncedBack, 'written inside running VM');
	assert.ok(syncEvents.some((e) => e.source === 'vm' && e.path === 'Windows/System32/guest-note.txt'));

	unsub();
	syncHandle.detach();
	clearMountedVmDisks();
});

test('all Windows editions (win1 through win11) resolve the same unified catalog with native binaries preferred first', async () => {
	clearWindowsCatalogCache();

	const mkBin = (name, path, arch, sha256, fileVersion) => ({
		name,
		path,
		arch,
		sha256,
		size: 1024,
		fileVersion,
		encoding: 'br',
	});

	const editionCatalogs = {
		win1: {
			osId: 'win1',
			displayName: 'Windows 1.01',
			family: 'win16',
			hives: [],
			binaries: [
				mkBin('notepad.exe', 'WINDOWS/NOTEPAD.EXE', 'win16', 'sha-win1-notepad', '1.01'),
				mkBin('reversi.exe', 'WINDOWS/REVERSI.EXE', 'win16', 'sha-win1-reversi', '1.01'),
			],
		},
		win30: {
			osId: 'win30',
			displayName: 'Windows 3.0',
			family: 'win16',
			hives: [],
			binaries: [
				mkBin('notepad.exe', 'WINDOWS/NOTEPAD.EXE', 'win16', 'sha-win30-notepad', '3.0'),
				mkBin('sol.exe', 'WINDOWS/SOL.EXE', 'win16', 'sha-win30-sol', '3.0'),
			],
		},
		win31: {
			osId: 'win31',
			displayName: 'Windows 3.1',
			family: 'win16',
			hives: [],
			binaries: [
				mkBin('notepad.exe', 'WINDOWS/NOTEPAD.EXE', 'win16', 'sha-win31-notepad', '3.1'),
				mkBin('winmine.exe', 'WINDOWS/WINMINE.EXE', 'win16', 'sha-win31-winmine', '3.1'),
				mkBin('cardfile.exe', 'WINDOWS/CARDFILE.EXE', 'win16', 'sha-win31-cardfile', '3.1'),
			],
		},
		win95: {
			osId: 'win95',
			displayName: 'Windows 95',
			family: 'win9x',
			hives: [],
			binaries: [
				mkBin('notepad.exe', 'WINDOWS/NOTEPAD.EXE', 'x86', 'sha-win95-notepad', '4.0.950'),
				mkBin('wordpad.exe', 'Program Files/Accessories/WORDPAD.EXE', 'x86', 'sha-win95-wordpad', '4.0.950'),
			],
		},
		win2k: {
			osId: 'win2k',
			displayName: 'Windows 2000',
			family: 'winnt',
			hives: [],
			binaries: [
				mkBin('notepad.exe', 'WINNT/system32/notepad.exe', 'x86', 'sha-win2k-notepad', '5.0.2195'),
				mkBin('calc.exe', 'WINNT/system32/calc.exe', 'x86', 'sha-win2k-calc', '5.0.2195'),
			],
		},
		winxp: {
			osId: 'winxp',
			displayName: 'Windows XP',
			family: 'winnt',
			hives: [],
			binaries: [
				mkBin('notepad.exe', 'WINDOWS/system32/notepad.exe', 'x86', 'sha-winxp-notepad', '5.1.2600'),
				mkBin('pinball.exe', 'Program Files/Windows NT/Pinball/pinball.exe', 'x86', 'sha-winxp-pinball', '5.1.2600'),
			],
		},
		win7: {
			osId: 'win7',
			displayName: 'Windows 7',
			family: 'winnt',
			hives: [],
			binaries: [
				mkBin('notepad.exe', 'Windows/System32/notepad.exe', 'x86', 'sha-win7-notepad', '6.1.7601'),
				mkBin('snippingtool.exe', 'Windows/System32/SnippingTool.exe', 'x86', 'sha-win7-snip', '6.1.7601'),
			],
		},
		win10: {
			osId: 'win10',
			displayName: 'Windows 10',
			family: 'winnt',
			hives: [],
			binaries: [
				mkBin('notepad.exe', 'Windows/SysWOW64/notepad.exe', 'x86', 'sha-win10-notepad-x86', '10.0.19045'),
				mkBin('mspaint.exe', 'Windows/SysWOW64/mspaint.exe', 'x86', 'sha-win10-mspaint', '10.0.19045'),
			],
		},
		win11: {
			osId: 'win11',
			displayName: 'Windows 11',
			family: 'winnt',
			hives: [],
			binaries: [
				mkBin('notepad.exe', 'Windows/System32/notepad.exe', 'x64', 'sha-win11-notepad-x64', '10.0.26100'),
				mkBin('notepad.exe', 'Windows/SysWOW64/notepad.exe', 'x86', 'sha-win11-notepad-x86', '10.0.26100'),
				mkBin('wt.exe', 'Windows/SysWOW64/wt.exe', 'x86', 'sha-win11-wt', '1.21'),
			],
		},
	};

	const indexEditions = {};
	const mockRoutes = new Map();
	for (const [osId, cat] of Object.entries(editionCatalogs)) {
		indexEditions[osId] = {
			osId,
			displayName: cat.displayName,
			family: cat.family,
			catalogUrl: `${osId}/catalog.json.br`,
		};
		mockRoutes.set(
			`https://mock.unified/${osId}/catalog.json.br`,
			brotliCompressSync(enc.encode(JSON.stringify({ schemaVersion: 1, ...cat }))),
		);
	}
	mockRoutes.set(
		'https://mock.unified/index.json.br',
		brotliCompressSync(enc.encode(JSON.stringify({ schemaVersion: 1, editions: indexEditions }))),
	);

	const fetchImpl = async (url) => {
		const body = mockRoutes.get(url);
		if (!body) return new Response(null, { status: 404 });
		return new Response(body, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
	};
	const opts = { baseUrl: 'https://mock.unified', fetchImpl };

	const testedEditions = ['win1', 'win30', 'win31', 'win95', 'win2k', 'winxp', 'win7', 'win10', 'win11'];
	const expectedApps = [
		'calc.exe',
		'cardfile.exe',
		'mspaint.exe',
		'notepad.exe',
		'pinball.exe',
		'reversi.exe',
		'snippingtool.exe',
		'sol.exe',
		'winmine.exe',
		'wordpad.exe',
		'wt.exe',
	];

	for (const edition of testedEditions) {
		// Verify fallback chain covers all other Windows editions.
		const chain = getOsFallbackChain(edition);
		for (const other of ALL_WINDOWS_CATALOG_OS_IDS) {
			if (other !== edition) {
				assert.ok(chain.includes(other), `${edition} fallback chain must include ${other}`);
			}
		}

		// Verify listCatalogAppsForOs returns the exact same unified app set for every edition.
		const listed = await listCatalogAppsForOs(edition, opts);
		assert.deepEqual(
			listed.map((a) => a.appName.toLowerCase()),
			expectedApps,
			`${edition} must list the exact same unified app catalog`,
		);

		// Verify native notepad.exe is preferred first on every single edition.
		const nativeNotepad = listed.find((a) => a.appName.toLowerCase() === 'notepad.exe');
		assert.ok(nativeNotepad);
		assert.equal(nativeNotepad.sourceOsId, edition, `${edition} must prefer its own native notepad.exe`);
		assert.equal(nativeNotepad.isFallback, false);

		// Verify resolveCatalogAppForOs resolves every app in the unified set on every edition.
		for (const appName of expectedApps) {
			const resolved = await resolveCatalogAppForOs(edition, appName, opts);
			assert.ok(resolved, `${edition} must resolve ${appName}`);
		}
	}

	// Verify era-proximity fallback behavior specifically for win30 vs win31 vs win11.
	const win30Winmine = await resolveCatalogAppForOs('win30', 'winmine.exe', opts);
	assert.equal(win30Winmine?.sourceOsId, 'win31');
	assert.equal(win30Winmine?.isFallback, true);
	assert.equal(win30Winmine?.entry.arch, 'win16');

	const win30Wordpad = await resolveCatalogAppForOs('win30', 'wordpad.exe', opts);
	assert.equal(win30Wordpad?.sourceOsId, 'win95');
	assert.equal(win30Wordpad?.isFallback, true);
	assert.equal(win30Wordpad?.entry.arch, 'x86');

	const win31Sol = await resolveCatalogAppForOs('win31', 'sol.exe', opts);
	assert.equal(win31Sol?.sourceOsId, 'win30');
	assert.equal(win31Sol?.isFallback, true);
	assert.equal(win31Sol?.entry.arch, 'win16');

	const win11Cardfile = await resolveCatalogAppForOs('win11', 'cardfile.exe', opts);
	assert.equal(win11Cardfile?.sourceOsId, 'win31');
	assert.equal(win11Cardfile?.isFallback, true);
	assert.equal(win11Cardfile?.entry.arch, 'win16');
});
