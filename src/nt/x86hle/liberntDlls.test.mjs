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

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { LiberNtDllPack } = await import('./liberntDlls.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);

	function ensureParents(p) {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	}

	return {
		async readFile(path) {
			const b = files.get(path);
			if (!b) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async writeFile(path, data) {
			ensureParents(path);
			files.set(path, enc.encode(data));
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
		async rm(path) {
			files.delete(path);
			dirs.delete(path);
		},
		async exists(path) {
			return files.has(path) || dirs.has(path);
		},
		async stat(path) {
			if (dirs.has(path)) return { isDirectory: true, size: 0, mtimeMs: Date.now() };
			const b = files.get(path);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: Date.now() };
			throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
		},
	};
}

async function createHarness() {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();
	const mem = new GuestMemory(16, 64);
	mem.initTebPeb(0x0040_0000);
	const cpu = new X86Cpu(mem);
	const pack = new LiberNtDllPack();

	const readArg = (c, index) => mem.readU32((c.esp + 4 + index * 4) >>> 0);
	const returnStdcall = (c, retVal, argCount) => {
		const retAddr = mem.readU32(c.esp);
		c.esp = (c.esp + 4 + argCount * 4) >>> 0;
		c.eax = retVal >>> 0;
		c.eip = retAddr;
	};
	const returnCdecl = (c, retVal) => {
		const retAddr = mem.readU32(c.esp);
		c.esp = (c.esp + 4) >>> 0;
		c.eax = retVal >>> 0;
		c.eip = retAddr;
	};

	async function callApi(dll, fn, args = [], isCdecl = false) {
		const retAddr = 0x0040_1234;
		const frameBytes = (args.length + 1) * 4;
		cpu.esp = (cpu.esp - frameBytes) >>> 0;
		mem.writeU32(cpu.esp, retAddr);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32((cpu.esp + 4 + i * 4) >>> 0, args[i] >>> 0);
		}
		const espBefore = cpu.esp;
		const handled = await pack.dispatch(dll, fn, cpu, mem, kernel, readArg, returnStdcall, returnCdecl);
		assert.equal(handled, true, `${dll}!${fn} should be handled`);
		assert.equal(cpu.eip, retAddr, `${dll}!${fn} should return to caller`);
		if (isCdecl) {
			assert.equal(cpu.esp, (espBefore + 4) >>> 0, `${dll}!${fn} cdecl should pop return address only`);
			cpu.esp = (cpu.esp + args.length * 4) >>> 0;
		} else {
			assert.equal(cpu.esp, (espBefore + frameBytes) >>> 0, `${dll}!${fn} stdcall should pop args`);
		}
		return cpu.eax;
	}

	return { fs, kernel, mem, cpu, pack, callApi };
}

test('ntdll: RtlInitUnicodeString, RtlGetVersion, _allmul, _alldiv, NtQuerySystemInformation', async () => {
	const { mem, cpu, callApi } = await createHarness();

	// RtlInitUnicodeString
	const srcW = mem.allocStaticStringW('LiberNT');
	const uniStruct = mem.heapAlloc(8, true);
	await callApi('ntdll.dll', 'RtlInitUnicodeString', [uniStruct, srcW]);
	assert.equal(mem.readU16(uniStruct), 14);
	assert.equal(mem.readU16(uniStruct + 2), 16);
	assert.equal(mem.readU32(uniStruct + 4), srcW);

	// RtlGetVersion
	const verBuf = mem.heapAlloc(284, true);
	mem.writeU32(verBuf, 284);
	const verStatus = await callApi('ntdll.dll', 'RtlGetVersion', [verBuf]);
	assert.equal(verStatus, 0);
	assert.equal(mem.readU32(verBuf + 4), 10);
	assert.equal(mem.readU32(verBuf + 8), 0);
	assert.equal(mem.readU32(verBuf + 12), 26100);
	assert.equal(mem.readU32(verBuf + 16), 2);
	assert.equal(mem.readU8(verBuf + 282), 1);

	// _allmul: 1_000_000_000 * 5 = 5_000_000_000 (0x00000001_2a05f200)
	const mulLo = await callApi('ntdll.dll', '_allmul', [1_000_000_000, 0, 5, 0]);
	const mulFull = (BigInt(cpu.edx >>> 0) << 32n) | BigInt(mulLo >>> 0);
	assert.equal(mulFull, 5_000_000_000n);

	// _alldiv: -5_000_000_000 / 25 = -200_000_000
	const neg5B = BigInt.asUintN(64, -5_000_000_000n);
	const divLo = await callApi('ntdll.dll', '_alldiv', [
		Number(neg5B & 0xffff_ffffn),
		Number((neg5B >> 32n) & 0xffff_ffffn),
		25,
		0,
	]);
	const divSigned = BigInt.asIntN(64, (BigInt(cpu.edx >>> 0) << 32n) | BigInt(divLo >>> 0));
	assert.equal(divSigned, -200_000_000n);

	// NtQuerySystemInformation (SystemBasicInformation = 0)
	const sysInfoBuf = mem.heapAlloc(44, true);
	const retLenPtr = mem.heapAlloc(4, true);
	const qsiStatus = await callApi('ntdll.dll', 'NtQuerySystemInformation', [0, sysInfoBuf, 44, retLenPtr]);
	assert.equal(qsiStatus, 0);
	assert.equal(mem.readU32(retLenPtr), 44);
	assert.equal(mem.readU32(sysInfoBuf + 8), 4096); // PageSize
	assert.ok(mem.readU8(sysInfoBuf + 40) >= 1); // NumberOfProcessors

	// NtCreateFile / NtWriteFile / NtReadFile / NtClose via Zw alias
	const pathW = mem.allocStaticStringW('\\??\\C:\\hello_nt.txt');
	const uniPath = mem.heapAlloc(8, true);
	await callApi('ntdll.dll', 'RtlInitUnicodeString', [uniPath, pathW]);
	const objAttr = mem.heapAlloc(24, true);
	mem.writeU32(objAttr + 0, 24);
	mem.writeU32(objAttr + 8, uniPath);
	const hFileOut = mem.heapAlloc(4, true);
	const ioStatus = mem.heapAlloc(8, true);
	const createSt = await callApi('ntdll.dll', 'ZwCreateFile', [
		hFileOut, 0xc000_0000, objAttr, ioStatus, 0, 0x80, 0, 5, 0, 0, 0,
	]);
	assert.equal(createSt, 0);
	const hFile = mem.readU32(hFileOut);
	const payload = mem.allocStaticStringA('hello libernt');
	const writeSt = await callApi('ntdll.dll', 'NtWriteFile', [hFile, 0, 0, 0, ioStatus, payload, 13, 0, 0]);
	assert.equal(writeSt, 0);
	assert.equal(mem.readU32(ioStatus + 4), 13);

	const readBuf = mem.heapAlloc(32, true);
	const zeroOff = mem.heapAlloc(8, true);
	const readSt = await callApi('ntdll.dll', 'NtReadFile', [hFile, 0, 0, 0, ioStatus, readBuf, 32, zeroOff, 0]);
	assert.equal(readSt, 0);
	assert.equal(mem.readCString(readBuf), 'hello libernt');
	assert.equal(await callApi('ntdll.dll', 'NtClose', [hFile]), 0);
});

test('ole32 & oleaut32: CoCreateGuid, StringFromGUID2, SysAllocString, SysStringLen, SysFreeString', async () => {
	const { mem, callApi } = await createHarness();

	assert.equal(await callApi('ole32.dll', 'CoInitializeEx', [0, 2]), 0);
	const guidBuf = mem.heapAlloc(16, true);
	assert.equal(await callApi('ole32.dll', 'CoCreateGuid', [guidBuf]), 0);
	// UUID v4 version nibble (4) and variant bits (0x80..0xbf)
	assert.equal((mem.readU8(guidBuf + 7) & 0xf0) >>> 4, 4);
	assert.equal(mem.readU8(guidBuf + 8) & 0xc0, 0x80);

	const guidStrBuf = mem.heapAlloc(80, true);
	const cch = await callApi('ole32.dll', 'StringFromGUID2', [guidBuf, guidStrBuf, 40]);
	assert.equal(cch, 39);
	const guidText = mem.readWString(guidStrBuf);
	assert.match(guidText, /^\{[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}\}$/);

	// SysAllocString / SysStringLen / SysStringByteLen / SysFreeString
	const src = mem.allocStaticStringW('Hello BSTR!');
	const bstr = await callApi('oleaut32.dll', 'SysAllocString', [src]);
	assert.ok(bstr !== 0);
	assert.equal(mem.readWString(bstr), 'Hello BSTR!');
	assert.equal(await callApi('oleaut32.dll', 'SysStringLen', [bstr]), 11);
	assert.equal(await callApi('oleaut32.dll', 'SysStringByteLen', [bstr]), 22);
	await callApi('oleaut32.dll', 'SysFreeString', [bstr]);
	await callApi('ole32.dll', 'CoUninitialize', []);
});

test('shlwapi: PathFindFileNameA, PathFindExtensionA, PathCombineA, StrStrIA, SHSetValueA/SHGetValueA', async () => {
	const { mem, callApi } = await createHarness();

	const fullPath = mem.allocStaticStringA('C:\\Windows\\System32\\notepad.exe');
	const fileNamePtr = await callApi('shlwapi.dll', 'PathFindFileNameA', [fullPath]);
	assert.equal(mem.readCString(fileNamePtr), 'notepad.exe');

	const extPtr = await callApi('shlwapi.dll', 'PathFindExtensionA', [fullPath]);
	assert.equal(mem.readCString(extPtr), '.exe');

	const dst = mem.heapAlloc(260, true);
	const dir = mem.allocStaticStringA('C:\\Windows\\System32');
	const rel = mem.allocStaticStringA('..\\explorer.exe');
	const combRet = await callApi('shlwapi.dll', 'PathCombineA', [dst, dir, rel]);
	assert.equal(combRet, dst);
	assert.equal(mem.readCString(dst), 'C:\\Windows\\explorer.exe');

	// SHSetValueA / SHGetValueA roundtrip
	const subKey = mem.allocStaticStringA('Software\\LiberNTTest');
	const valName = mem.allocStaticStringA('Greeting');
	const valData = mem.allocStaticStringA('hi');
	assert.equal(
		await callApi('shlwapi.dll', 'SHSetValueA', [0x8000_0001, subKey, valName, 1, valData, 3]),
		0,
	);
	const outBuf = mem.heapAlloc(32, true);
	const outType = mem.heapAlloc(4, true);
	const outSize = mem.heapAlloc(4, true);
	mem.writeU32(outSize, 32);
	assert.equal(
		await callApi('shlwapi.dll', 'SHGetValueA', [0x8000_0001, subKey, valName, outType, outBuf, outSize]),
		0,
	);
	assert.equal(mem.readU32(outType), 1);
	assert.equal(mem.readCString(outBuf), 'hi');
});

test('bcrypt & crypt32: BCryptGenRandom and SHA-256 hashing', async () => {
	const { mem, callApi } = await createHarness();

	const randBuf = mem.heapAlloc(32, true);
	assert.equal(await callApi('bcrypt.dll', 'BCryptGenRandom', [0, randBuf, 32, 2]), 0);
	const bytes = mem.readBytes(randBuf, 32);
	assert.ok(bytes.some((b) => b !== 0), 'BCryptGenRandom should produce non-zero entropy');

	// Real SHA-256 of "abc" = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
	const phAlg = mem.heapAlloc(4, true);
	const algName = mem.allocStaticStringW('SHA256');
	assert.equal(await callApi('bcrypt.dll', 'BCryptOpenAlgorithmProvider', [phAlg, algName, 0, 0]), 0);
	const hAlg = mem.readU32(phAlg);

	const phHash = mem.heapAlloc(4, true);
	assert.equal(await callApi('bcrypt.dll', 'BCryptCreateHash', [hAlg, phHash, 0, 0, 0, 0, 0]), 0);
	const hHash = mem.readU32(phHash);

	const input = mem.allocStaticStringA('abc');
	assert.equal(await callApi('bcrypt.dll', 'BCryptHashData', [hHash, input, 3, 0]), 0);

	const digestBuf = mem.heapAlloc(32, true);
	assert.equal(await callApi('bcrypt.dll', 'BCryptFinishHash', [hHash, digestBuf, 32, 0]), 0);
	const hex = Array.from(mem.readBytes(digestBuf, 32))
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
	assert.equal(hex, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

	assert.equal(await callApi('bcrypt.dll', 'BCryptDestroyHash', [hHash]), 0);
	assert.equal(await callApi('bcrypt.dll', 'BCryptCloseAlgorithmProvider', [hAlg, 0]), 0);
});

test('uxtheme & version: theme queries and VS_FIXEDFILEINFO', async () => {
	const { mem, callApi } = await createHarness();

	assert.equal(await callApi('uxtheme.dll', 'IsThemeActive', []), 1);
	assert.equal(await callApi('uxtheme.dll', 'IsAppThemed', []), 1);
	const cls = mem.allocStaticStringW('BUTTON');
	const hTheme = await callApi('uxtheme.dll', 'OpenThemeData', [0x1001, cls]);
	assert.ok(hTheme !== 0);
	assert.equal(await callApi('uxtheme.dll', 'GetThemeSysColor', [hTheme, 5]), 0x00ff_ffff);
	const sizeBuf = mem.heapAlloc(8, true);
	assert.equal(await callApi('uxtheme.dll', 'GetThemePartSize', [hTheme, 0, 1, 1, 0, 1, sizeBuf]), 0);
	assert.equal(mem.readU32(sizeBuf), 16);
	assert.equal(mem.readU32(sizeBuf + 4), 16);
	assert.equal(await callApi('uxtheme.dll', 'CloseThemeData', [hTheme]), 0);

	// version.dll
	const exeName = mem.allocStaticStringA('C:\\Windows\\System32\\kernel32.dll');
	const handleOut = mem.heapAlloc(4, true);
	const infoSize = await callApi('version.dll', 'GetFileVersionInfoSizeA', [exeName, handleOut]);
	assert.ok(infoSize >= 52);
	const infoBuf = mem.heapAlloc(infoSize, true);
	assert.equal(await callApi('version.dll', 'GetFileVersionInfoA', [exeName, 0, infoSize, infoBuf]), 1);

	const rootSub = mem.allocStaticStringA('\\');
	const ppFixed = mem.heapAlloc(4, true);
	const pFixedLen = mem.heapAlloc(4, true);
	assert.equal(await callApi('version.dll', 'VerQueryValueA', [infoBuf, rootSub, ppFixed, pFixedLen]), 1);
	const fixedPtr = mem.readU32(ppFixed);
	assert.equal(mem.readU32(fixedPtr), 0xfeef_04bd);
	assert.equal(mem.readU32(pFixedLen), 52);
});

test('imm32, psapi, dbghelp, iphlpapi, powrprof, setupapi, wtsapi32', async () => {
	const { mem, callApi } = await createHarness();

	// imm32
	const himc = await callApi('imm32.dll', 'ImmGetContext', [0x2001]);
	assert.ok(himc !== 0);
	assert.equal(await callApi('imm32.dll', 'ImmSetOpenStatus', [himc, 1]), 1);
	assert.equal(await callApi('imm32.dll', 'ImmGetOpenStatus', [himc]), 1);

	// psapi
	const pids = mem.heapAlloc(64, true);
	const needed = mem.heapAlloc(4, true);
	assert.equal(await callApi('psapi.dll', 'EnumProcesses', [pids, 64, needed]), 1);
	assert.ok(mem.readU32(needed) >= 4);

	// dbghelp
	assert.equal(await callApi('dbghelp.dll', 'SymInitialize', [0xffff_ffff, 0, 1]), 1);
	assert.equal(await callApi('dbghelp.dll', 'SymCleanup', [0xffff_ffff]), 1);

	// iphlpapi
	const ifIdx = mem.heapAlloc(4, true);
	assert.equal(await callApi('iphlpapi.dll', 'GetBestInterface', [0x08080808, ifIdx]), 0);
	assert.equal(mem.readU32(ifIdx), 1);

	// powrprof
	const pwrOut = mem.heapAlloc(24 * 4, true);
	assert.equal(await callApi('powrprof.dll', 'CallNtPowerInformation', [11, 0, 0, pwrOut, 24 * 4]), 0);
	assert.equal(mem.readU32(pwrOut + 4), 3200);

	// setupapi
	const devSet = await callApi('setupapi.dll', 'SetupDiGetClassDevsA', [0, 0, 0, 0]);
	assert.ok(devSet !== 0);
	assert.equal(await callApi('setupapi.dll', 'SetupDiDestroyDeviceInfoList', [devSet]), 1);

	// wtsapi32
	const ppWts = mem.heapAlloc(4, true);
	const pWtsBytes = mem.heapAlloc(4, true);
	assert.equal(await callApi('wtsapi32.dll', 'WTSQuerySessionInformationA', [0, 0xffff_ffff, 5, ppWts, pWtsBytes]), 1);
	const wtsBuf = mem.readU32(ppWts);
	assert.equal(mem.readCString(wtsBuf), 'user');
	await callApi('wtsapi32.dll', 'WTSFreeMemory', [wtsBuf]);
});

test('NtQuerySystemInformation(5) and iphlpapi GetIfTable/GetIfEntry read live system provider', async () => {
	const { mem, pack, callApi } = await createHarness();
	const now = Date.now();
	pack.setSystemProvider({
		listProcesses: () => [
			{
				pid: 0,
				parentPid: 0,
				sessionId: 0,
				imageName: 'System Idle Process',
				windowTitle: '',
				workingSetBytes: 28 * 1024,
				cpuMs: 5000,
				startedAt: now - 10_000,
			},
			{
				pid: 1200,
				parentPid: 1024,
				sessionId: 0,
				imageName: 'notepad.exe',
				windowTitle: 'Untitled - Notepad',
				workingSetBytes: 6 * 1024 * 1024,
				cpuMs: 250,
				startedAt: now - 2000,
			},
		],
		getNetworkStats: () => ({
			inOctets: 123_456,
			outOctets: 45_678,
			inUcastPkts: 99,
			outUcastPkts: 42,
			speedBps: 100_000_000,
		}),
	});

	// Undersized buffer returns STATUS_INFO_LENGTH_MISMATCH (0xC0000004) with required size
	const retLenPtr = mem.heapAlloc(4, true);
	const smallStatus = await callApi('ntdll.dll', 'NtQuerySystemInformation', [5, 0, 0, retLenPtr]);
	assert.equal(smallStatus, 0xc000_0004);
	const needed = mem.readU32(retLenPtr);
	assert.ok(needed >= 512);

	const procBuf = mem.heapAlloc(needed, true);
	const okStatus = await callApi('ntdll.dll', 'NtQuerySystemInformation', [5, procBuf, needed, retLenPtr]);
	assert.equal(okStatus, 0);

	const names = [];
	const pids = [];
	let cur = procBuf;
	for (let guard = 0; guard < 16; guard++) {
		const nextOff = mem.readU32(cur + 0);
		const nameBuf = mem.readU32(cur + 60);
		const pid = mem.readU32(cur + 68);
		const ws = mem.readU32(cur + 104);
		names.push(mem.readWString(nameBuf));
		pids.push({ pid, ws });
		if (nextOff === 0) break;
		cur = (cur + nextOff) >>> 0;
	}
	assert.deepEqual(names, ['System Idle Process', 'notepad.exe']);
	assert.equal(pids[1].pid, 1200);
	assert.equal(pids[1].ws, 6 * 1024 * 1024);

	// iphlpapi GetIfTable + GetIfEntry
	const sizePtr = mem.heapAlloc(4, true);
	assert.equal(await callApi('iphlpapi.dll', 'GetIfTable', [0, sizePtr, 0]), 122);
	const tableSize = mem.readU32(sizePtr);
	assert.equal(tableSize, 4 + 860);
	const tableBuf = mem.heapAlloc(tableSize, true);
	assert.equal(await callApi('iphlpapi.dll', 'GetIfTable', [tableBuf, sizePtr, 0]), 0);
	assert.equal(mem.readU32(tableBuf + 0), 1);
	const row = tableBuf + 4;
	assert.equal(mem.readU32(row + 524), 100_000_000); // dwSpeed
	assert.equal(mem.readU32(row + 544), 5); // dwOperStatus
	assert.equal(mem.readU32(row + 552), 123_456); // dwInOctets
	assert.equal(mem.readU32(row + 556), 99); // dwInUcastPkts
	assert.equal(mem.readU32(row + 576), 45_678); // dwOutOctets
	assert.equal(mem.readU32(row + 580), 42); // dwOutUcastPkts

	const singleRow = mem.heapAlloc(860, true);
	mem.writeU32(singleRow + 512, 1);
	assert.equal(await callApi('iphlpapi.dll', 'GetIfEntry', [singleRow]), 0);
	assert.equal(mem.readU32(singleRow + 552), 123_456);
	assert.equal(mem.readU32(singleRow + 576), 45_678);
});

test('win32Hle: TerminateProcess closes target PID without halting caller, plus RunFileDlg/ShellExecute/SHBrowseForFolder/SHFileOperation', async () => {
	const { Win32HleSubsystem } = await import('./win32Hle.ts');
	const { HleImportRegistry } = await import('./peLoader.ts');

	const fs = createMemoryFs();
	await fs.writeFile('/home/user/source.txt', 'hello world');
	const kernel = new NtKernel(fs);
	await kernel.init();
	const mem = new GuestMemory(16, 64);
	mem.initTebPeb(0x0040_0000);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();

	const terminated = [];
	const executed = [];
	const runDialogs = [];

	const win32 = new Win32HleSubsystem(kernel, mem, imports, {
		pid: 1200,
		systemProvider: {
			listProcesses: () => [
				{
					pid: 4,
					parentPid: 0,
					sessionId: 0,
					imageName: 'System',
					windowTitle: '',
					workingSetBytes: 244 * 1024,
					cpuMs: 100,
					startedAt: Date.now(),
				},
				{
					pid: 1204,
					parentPid: 1024,
					sessionId: 0,
					imageName: 'notepad.exe',
					windowTitle: 'Notepad',
					workingSetBytes: 6 * 1024 * 1024,
					cpuMs: 50,
					startedAt: Date.now(),
				},
			],
			terminateProcess: (pid) => {
				if (pid === 1204) {
					terminated.push(pid);
					return true;
				}
				return false;
			},
		},
		callbacks: {
			onShellExecute: (req) => {
				executed.push(req);
				return true;
			},
			onRunFileDialog: (req) => {
				runDialogs.push(req);
				return 'notepad';
			},
			onBrowseFolder: async () => 'C:\\Users\\user\\Documents',
		},
	});

	const callWin32 = async (dll, fn, args) => {
		const entry = imports.register(dll, fn);
		let esp = 0x001f_f000;
		for (let i = args.length - 1; i >= 0; i--) {
			esp -= 4;
			mem.writeU32(esp, args[i] >>> 0);
		}
		esp -= 4;
		mem.writeU32(esp, 0x0040_1234);
		cpu.esp = esp;
		cpu.eip = entry.thunkAddr;
		await win32.dispatch(cpu, entry.thunkAddr);
		return cpu.eax >>> 0;
	};

	// OpenProcess + TerminateProcess on PID 1204 succeeds and does NOT halt caller (PID 1200)
	const hTarget = await callWin32('kernel32.dll', 'OpenProcess', [1, 0, 1204]);
	assert.equal(await callWin32('kernel32.dll', 'TerminateProcess', [hTarget, 0]), 1);
	assert.deepEqual(terminated, [1204]);
	assert.equal(cpu.halted, false);

	// Protected system PID 4 fails TerminateProcess without halting caller
	const hSys = await callWin32('kernel32.dll', 'OpenProcess', [1, 0, 4]);
	assert.equal(await callWin32('kernel32.dll', 'TerminateProcess', [hSys, 0]), 0);
	assert.equal(cpu.halted, false);

	// RunFileDlg (shell32 Ordinal#61)
	const titleW = mem.allocStaticStringW('Create New Task');
	const descW = mem.allocStaticStringW('Type the name of a program.');
	await callWin32('shell32.dll', 'Ordinal#61', [0, 0, 0, titleW, descW, 0]);
	assert.equal(runDialogs.length, 1);
	assert.equal(runDialogs[0].title, 'Create New Task');

	// ShellExecuteW
	const verbW = mem.allocStaticStringW('open');
	const fileW = mem.allocStaticStringW('notepad.exe');
	assert.equal(await callWin32('shell32.dll', 'ShellExecuteW', [0, verbW, fileW, 0, 0, 1]), 42);
	assert.equal(executed.length, 1);
	assert.equal(executed[0].file, 'notepad.exe');

	// SHBrowseForFolderW + SHGetPathFromIDListW
	const bi = mem.heapAlloc(32, true);
	const dispBuf = mem.heapAlloc(520, true);
	mem.writeU32(bi + 8, dispBuf);
	mem.writeU32(bi + 12, mem.allocStaticStringW('Choose Folder'));
	const pidl = await callWin32('shell32.dll', 'SHBrowseForFolderW', [bi]);
	assert.ok(pidl !== 0);
	assert.equal(mem.readWString(dispBuf), 'Documents');
	const pathOut = mem.heapAlloc(520, true);
	assert.equal(await callWin32('shell32.dll', 'SHGetPathFromIDListW', [pidl, pathOut]), 1);
	assert.equal(mem.readWString(pathOut), 'C:\\Users\\user\\Documents');

	// SHFileOperationW (FO_COPY then FO_DELETE)
	const srcWin = kernel.objectManager.posixToWindows('/home/user/source.txt');
	const dstWin = kernel.objectManager.posixToWindows('/home/user/copied.txt');
	const fromBuf = mem.heapAlloc((srcWin.length + 2) * 2, true);
	mem.writeWString(fromBuf, srcWin);
	const toBuf = mem.heapAlloc((dstWin.length + 2) * 2, true);
	mem.writeWString(toBuf, dstWin);
	const op = mem.heapAlloc(32, true);
	mem.writeU32(op + 4, 2); // FO_COPY
	mem.writeU32(op + 8, fromBuf);
	mem.writeU32(op + 12, toBuf);
	assert.equal(await callWin32('shell32.dll', 'SHFileOperationW', [op]), 0);
	assert.equal(await fs.readFile('/home/user/copied.txt'), 'hello world');

	mem.writeU32(op + 4, 3); // FO_DELETE
	mem.writeU32(op + 8, toBuf);
	assert.equal(await callWin32('shell32.dll', 'SHFileOperationW', [op]), 0);
	assert.equal(await fs.exists('/home/user/copied.txt'), false);
});
