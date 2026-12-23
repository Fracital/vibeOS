import assert from 'node:assert/strict';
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

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { Win32HleSubsystem, WIN32_COMPAT_PROFILES } = await import('./win32Hle.ts');

function createDummyFs() {
	return {
		async readFile() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
		async writeFile() {},
		async readFileBytes() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
		async writeFileBytes() {},
		async readdir() { return []; },
		async mkdir() {},
		async stat() { return null; },
		async unlink() {},
		async rmdir() {},
	};
}

async function createSubsystem(options = {}) {
	const kernel = new NtKernel(createDummyFs());
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, options);
	const stackBase = mem.heapAlloc(65536, true);
	cpu.esp = (stackBase + 65536 - 0x100) >>> 0;

	async function callApi(dll, fn, args = []) {
		const retAddr = 0xdead_beef;
		cpu.esp = (cpu.esp - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, retAddr);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		}
		const stub = imports.register(dll, fn).thunkAddr;
		await win32.dispatch(cpu, stub);
		return cpu.eax >>> 0;
	}

	return { mem, cpu, win32, callApi };
}

test('Win32HleSubsystem defaults to WinXP SP3 and respects all 6 Win32CompatProfile modes', async () => {
	const expected = [
		['win95', 4, 0, 950, 1],
		['win98', 4, 10, 2222, 1],
		['winme', 4, 90, 3000, 1],
		['winnt4', 4, 0, 1381, 2],
		['win2k', 5, 0, 2195, 2],
		['winxp', 5, 1, 2600, 2],
	];

	// Default profile is winxp
	const def = await createSubsystem();
	assert.equal(def.win32.compatProfile, 'winxp');

	for (const [profile, maj, min, build, plat] of expected) {
		const { mem, callApi } = await createSubsystem({ compatProfile: profile });

		// GetVersion
		const gv = await callApi('kernel32.dll', 'GetVersion', []);
		assert.equal(gv & 0xff, maj, `${profile} GetVersion major`);
		assert.equal((gv >>> 8) & 0xff, min, `${profile} GetVersion minor`);
		assert.equal((gv >>> 16) & 0x7fff, build, `${profile} GetVersion build`);
		if (plat === 1) {
			assert.notEqual(gv & 0x8000_0000, 0, `${profile} GetVersion high bit set for Win9x`);
		} else {
			assert.equal(gv & 0x8000_0000, 0, `${profile} GetVersion high bit clear for NT`);
		}

		// GetVersionExW (OSVERSIONINFOEXW = 284 bytes)
		const exW = mem.heapAlloc(284, true);
		mem.writeU32(exW, 284);
		assert.equal(await callApi('kernel32.dll', 'GetVersionExW', [exW]), 1);
		assert.equal(mem.readU32(exW + 4), maj);
		assert.equal(mem.readU32(exW + 8), min);
		assert.equal(mem.readU32(exW + 12), build);
		assert.equal(mem.readU32(exW + 16), plat);
		if (profile === 'winxp') {
			assert.equal(mem.readU16(exW + 276), 3, 'WinXP SP3 major');
			assert.equal(mem.readWString(exW + 20), 'Service Pack 3');
		}

		// GetVersionExA (OSVERSIONINFOEXA = 156 bytes)
		const exA = mem.heapAlloc(156, true);
		mem.writeU32(exA, 156);
		assert.equal(await callApi('kernel32.dll', 'GetVersionExA', [exA]), 1);
		assert.equal(mem.readU32(exA + 4), maj);
		assert.equal(mem.readU32(exA + 8), min);
		assert.equal(mem.readU32(exA + 12), build);
		assert.equal(mem.readU32(exA + 16), plat);

		// ntdll.dll!RtlGetVersion
		const rtl = mem.heapAlloc(284, true);
		mem.writeU32(rtl, 284);
		assert.equal(await callApi('ntdll.dll', 'RtlGetVersion', [rtl]), 0);
		assert.equal(mem.readU32(rtl + 4), maj);
		assert.equal(mem.readU32(rtl + 8), min);
		assert.equal(mem.readU32(rtl + 12), build);
		assert.equal(mem.readU32(rtl + 16), plat);

		// GlobalMemoryStatus & GlobalMemoryStatusEx reflect profile totalPhysMb
		const expectedBytes = BigInt(WIN32_COMPAT_PROFILES[profile].totalPhysMb) * 1024n * 1024n;
		const ms = mem.heapAlloc(32, true);
		await callApi('kernel32.dll', 'GlobalMemoryStatus', [ms]);
		assert.equal(mem.readU32(ms + 0), 32);
		assert.equal(BigInt(mem.readU32(ms + 8)), expectedBytes);

		const msEx = mem.heapAlloc(64, true);
		mem.writeU32(msEx, 64);
		assert.equal(await callApi('kernel32.dll', 'GlobalMemoryStatusEx', [msEx]), 1);
		assert.equal(mem.readU64(msEx + 8), expectedBytes);
	}
});

test('VerifyVersionInfoW and GetSystemInfo report compat checks and multi-CPU count', async () => {
	const { mem, callApi } = await createSubsystem({ compatProfile: 'winxp', cpuCount: 6 });

	// GetSystemInfo
	const sysInfo = mem.heapAlloc(36, true);
	await callApi('kernel32.dll', 'GetSystemInfo', [sysInfo]);
	assert.equal(mem.readU32(sysInfo + 4), 4096); // dwPageSize
	assert.equal(mem.readU32(sysInfo + 16), 0x3f); // 6 CPUs active mask
	assert.equal(mem.readU32(sysInfo + 20), 6); // dwNumberOfProcessors

	// VerifyVersionInfoW: WinXP (5.1) >= 5.0 passes, >= 6.0 fails
	const vi = mem.heapAlloc(284, true);
	mem.writeU32(vi, 284);
	mem.writeU32(vi + 4, 5);
	mem.writeU32(vi + 8, 0);
	// condMask: VER_GREATER_EQUAL (3) for MAJOR (bit 1 -> shift 3) and MINOR (bit 0 -> shift 0)
	const condGe = (3 << 3) | 3;
	assert.equal(await callApi('kernel32.dll', 'VerifyVersionInfoW', [vi, 0x03, condGe, 0]), 1);

	mem.writeU32(vi + 4, 6);
	mem.writeU32(vi + 8, 0);
	assert.equal(await callApi('kernel32.dll', 'VerifyVersionInfoW', [vi, 0x03, condGe, 0]), 0);
});

test('VerifyVersionInfoW handles lexicographical SP/build checks under win11 and WaitForMultipleObjects handles 0-count waits', async () => {
	const { mem, callApi } = await createSubsystem({ compatProfile: 'win11' });

	// Win11 (10.0.22631 SP0) >= Win7 SP1 (6.1 SP1) must pass (major 10 > 6 short-circuits minor & SP).
	const vi = mem.heapAlloc(284, true);
	mem.writeU32(vi, 284);
	mem.writeU32(vi + 4, 6); // dwMajorVersion
	mem.writeU32(vi + 8, 1); // dwMinorVersion
	mem.writeU16(vi + 276, 1); // wServicePackMajor
	// VER_MAJORVERSION (bit 1 -> shift 3), VER_MINORVERSION (bit 0 -> shift 0), VER_SERVICEPACKMAJOR (bit 5 -> shift 15)
	const condMask = (3 << 15) | (3 << 3) | 3;
	assert.equal(await callApi('kernel32.dll', 'VerifyVersionInfoW', [vi, 0x23, condMask, 0]), 1);

	// WaitForMultipleObjects(0, validPtr, TRUE, 60000) returns WAIT_OBJECT_0 (0), not WAIT_FAILED (0xffffffff).
	const handleBuf = mem.heapAlloc(16, true);
	assert.equal(await callApi('kernel32.dll', 'WaitForMultipleObjects', [0, handleBuf, 1, 60000]), 0);
	assert.equal(await callApi('kernel32.dll', 'WaitForMultipleObjectsEx', [0, handleBuf, 1, 60000, 0]), 0);
	assert.equal(await callApi('kernel32.dll', 'WaitForMultipleObjects', [0, 0, 1, 60000]), 0xffff_ffff);
});

test('owned top-level window keeps screen origin (0, 0) instead of inheriting owner border offset', async () => {
	const { mem, callApi } = await createSubsystem({ compatProfile: 'win11' });

	const writeWide = (str) => {
		const ptr = mem.heapAlloc((str.length + 1) * 2, true);
		for (let i = 0; i < str.length; i++) mem.writeU16(ptr + i * 2, str.charCodeAt(i));
		return ptr;
	};

	const WS_VISIBLE = 0x1000_0000;
	const WS_POPUP = 0x8000_0000;
	const WS_BORDER = 0x0080_0000;
	const WS_CHILD = 0x4000_0000;

	const cls = writeWide('STATIC');
	const title = writeWide('');

	// Owner window at (0, 0) with 1px WS_BORDER (outer 1024x708, client 1022x706 at screen (1, 1)).
	const owner = await callApi('user32.dll', 'CreateWindowExW', [
		0, cls, title, (WS_POPUP | WS_BORDER | WS_VISIBLE) >>> 0,
		0, 0, 1024, 708, 0, 0, 0, 0,
	]);
	assert.ok(owner !== 0);

	// Owned top-level window (non-WS_CHILD) with owner passed as hWndParent.
	const ownedPopup = await callApi('user32.dll', 'CreateWindowExW', [
		0, cls, title, (WS_POPUP | WS_VISIBLE) >>> 0,
		0, 0, 1022, 706, owner, 0, 0, 0,
	]);
	assert.ok(ownedPopup !== 0);
	assert.equal(await callApi('user32.dll', 'SetWindowPos', [ownedPopup, 0, 0, 0, 1022, 706, 0x0004]), 1);

	const rc = mem.heapAlloc(16, true);
	assert.equal(await callApi('user32.dll', 'GetWindowRect', [ownedPopup, rc]), 1);
	assert.equal(mem.readI32(rc + 0), 0);
	assert.equal(mem.readI32(rc + 4), 0);
	assert.equal(mem.readI32(rc + 8), 1022);
	assert.equal(mem.readI32(rc + 12), 706);

	// Real WS_CHILD window still positions relative to parent client origin (1, 1).
	const child = await callApi('user32.dll', 'CreateWindowExW', [
		0, cls, title, (WS_CHILD | WS_VISIBLE) >>> 0,
		0, 0, 1022, 706, owner, 0, 0, 0,
	]);
	assert.ok(child !== 0);
	assert.equal(await callApi('user32.dll', 'GetWindowRect', [child, rc]), 1);
	assert.equal(mem.readI32(rc + 0), 1);
	assert.equal(mem.readI32(rc + 4), 1);
	assert.equal(mem.readI32(rc + 8), 1023);
	assert.equal(mem.readI32(rc + 12), 707);

	// Owned top-level window with WS_BORDER also computes its own NC insets on SetWindowPos.
	const ownedBordered = await callApi('user32.dll', 'CreateWindowExW', [
		0, cls, title, (WS_POPUP | WS_BORDER | WS_VISIBLE) >>> 0,
		0, 0, 200, 100, owner, 0, 0, 0,
	]);
	assert.ok(ownedBordered !== 0);
	assert.equal(await callApi('user32.dll', 'SetWindowPos', [ownedBordered, 0, 0, 0, 200, 100, 0x0004]), 1);
	assert.equal(await callApi('user32.dll', 'GetWindowRect', [ownedBordered, rc]), 1);
	assert.equal(mem.readI32(rc + 0), 0);
	assert.equal(mem.readI32(rc + 4), 0);
	assert.equal(mem.readI32(rc + 8), 200);
	assert.equal(mem.readI32(rc + 12), 100);
});
