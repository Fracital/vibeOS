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
const { Win32HleSubsystem } = await import('./win32Hle.ts');
await import('./apiCoverage.ts');
const { def } = await import('./apiCoverageCore.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user']);
	const ensureParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return dec.decode(b);
		},
		async writeFile(p, d) {
			ensureParents(p);
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			ensureParents(p);
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			const prefix = p === '/' ? '/' : p + '/';
			const names = new Set();
			for (const d of dirs) if (d !== p && d.startsWith(prefix)) names.add(d.slice(prefix.length).split('/')[0]);
			for (const f of files.keys()) if (f.startsWith(prefix)) names.add(f.slice(prefix.length).split('/')[0]);
			return [...names].filter(Boolean);
		},
		async mkdir(p, o) {
			if (o?.recursive) ensureParents(p + '/x');
			dirs.add(p);
		},
		async rename(a, b) {
			if (files.has(a)) {
				files.set(b, files.get(a));
				files.delete(a);
			}
		},
		async rm(p) {
			files.delete(p);
			dirs.delete(p);
		},
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 1_700_000_000_000 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 1_700_000_000_000 };
			throw enoent(p);
		},
	};
}

async function createSubsystem() {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1200, 1204);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, {});
	const stackBase = mem.heapAlloc(1 << 18, true);
	const stackTop = (stackBase + (1 << 18) - 0x100) >>> 0;
	cpu.esp = stackTop;

	async function call(dll, fn, args = []) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		const espBefore = cpu.esp;
		await win32.dispatch(cpu, imports.register(dll, fn).thunkAddr);
		assert.equal(cpu.eip >>> 0, 0xdead_beef, `${fn} returns to caller`);
		return { eax: cpu.eax >>> 0, edx: cpu.edx >>> 0, popped: (cpu.esp - espBefore - 4) >>> 0 };
	}
	async function callThunk(thunk, args = []) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		await win32.dispatch(cpu, thunk);
		assert.equal(cpu.eip >>> 0, 0xdead_beef);
		return cpu.eax >>> 0;
	}
	// method `slot` of a COM object, `this` first
	const comCall = (obj, slot, args = []) => callThunk(mem.readU32(mem.readU32(obj) + slot * 4), [obj, ...args]);
	const strA = (s) => {
		const p = mem.heapAlloc(s.length + 1, true);
		mem.writeCString(p, s, s.length + 1);
		return p;
	};
	const strW = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s, s.length + 1);
		return p;
	};
	// UNICODE_STRING over a fresh copy of s
	const us = (s) => {
		const p = mem.heapAlloc(8, true);
		mem.writeU16(p, s.length * 2);
		mem.writeU16(p + 2, (s.length + 1) * 2);
		mem.writeU32(p + 4, strW(s));
		return p;
	};
	// x86 machine code in guest memory, for guest callbacks
	const code = (bytes) => {
		const p = mem.heapAlloc(bytes.length + 16, true);
		mem.writeBytes(p, new Uint8Array(bytes));
		return p;
	};
	return { kernel, mem, cpu, win32, imports, call, callThunk, comCall, strA, strW, us, code };
}

const PP = 'powrprof.dll';
const POLICY_SIZE = 144;
const GLOBAL_SIZE = 192;

test('powrprof: the six XP schemes are in the registry and EnumPwrSchemes walks them', async () => {
	const { call, mem, imports, strW } = await createSubsystem();
	const seen = [];
	def('vibetest.dll', 'EnumScheme', 7, (c) => {
		const pp = c.mem.readBytes(c.arg(5), POLICY_SIZE);
		seen.push({
			id: c.arg(0),
			nameSize: c.arg(1),
			name: c.mem.readWString(c.arg(2)),
			desc: c.arg(4) ? c.mem.readWString(c.arg(4)) : null,
			userRev: pp[0],
			videoAc: pp[56] | (pp[57] << 8),
			lParam: c.arg(6),
		});
		c.ret(1);
	});
	const cb = imports.register('vibetest.dll', 'EnumScheme').thunkAddr;
	const r = await call(PP, 'EnumPwrSchemes', [cb, 0x1234]);
	assert.equal(r.popped, 8);
	assert.equal(r.eax & 0xff, 1);
	assert.deepEqual(
		seen.map((s) => s.name),
		['Home/Office Desk', 'Portable/Laptop', 'Presentation', 'Always On', 'Minimal Power Management', 'Max Battery']
	);
	assert.deepEqual(
		seen.map((s) => s.id),
		[0, 1, 2, 3, 4, 5]
	);
	assert.equal(seen[0].nameSize, ('Home/Office Desk'.length + 1) * 2);
	assert.equal(seen[0].videoAc, 1200, 'Home/Office Desk turns the monitor off after 20 minutes on AC');
	assert.equal(seen[2].videoAc, 0, 'Presentation never turns it off');
	assert.ok(seen.every((s) => s.userRev === 1 && s.lParam === 0x1234));

	// the same data through the registry API, where XP keeps it
	const hk = mem.heapAlloc(4, true);
	assert.equal((await call('advapi32.dll', 'RegOpenKeyExW', [0x8000_0001, strW('Control Panel\\PowerCfg'), 0, 0xf003f, hk])).eax, 0);
	const buf = mem.heapAlloc(64, true);
	const cb2 = mem.heapAlloc(4, true);
	mem.writeU32(cb2, 64);
	assert.equal((await call('advapi32.dll', 'RegQueryValueExW', [mem.readU32(hk), strW('CurrentPowerPolicy'), 0, 0, buf, cb2])).eax, 0);
	assert.equal(mem.readWString(buf), '0');
	assert.equal((await call('advapi32.dll', 'RegOpenKeyExW', [0x8000_0002, strW('SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Controls Folder\\PowerCfg\\PowerPolicies\\5'), 0, 0xf003f, hk])).eax, 0);
	mem.writeU32(cb2, 64);
	assert.equal((await call('advapi32.dll', 'RegQueryValueExW', [mem.readU32(hk), strW('Policies'), 0, 0, buf, cb2])).eax, 0);
	assert.equal(mem.readU32(cb2), 64, 'MACHINE_POWER_POLICY is 64 bytes');

	// a callback that stops the walk at the first scheme: FALSE, ERROR_NOT_ENOUGH_MEMORY
	def('vibetest.dll', 'EnumStop', 7, (c) => c.ret(0));
	const stop = await call(PP, 'EnumPwrSchemes', [imports.register('vibetest.dll', 'EnumStop').thunkAddr, 0]);
	assert.equal(stop.eax & 0xff, 0);
	assert.equal(mem.getLastError(), 8);
	assert.equal((await call(PP, 'EnumPwrSchemes', [0, 0])).eax & 0xff, 0);
	assert.equal(mem.getLastError(), 87);
});

test('powrprof: write, read, delete and activate schemes', async () => {
	const { call, mem, strW } = await createSubsystem();
	const pid = mem.heapAlloc(4, true);
	assert.equal((await call(PP, 'GetActivePwrScheme', [pid])).eax & 0xff, 1);
	assert.equal(mem.readU32(pid), 0);

	const pp = mem.heapAlloc(POLICY_SIZE, true);
	assert.equal((await call(PP, 'ReadPwrScheme', [1, pp])).eax & 0xff, 1);
	mem.writeU32(pp + 56, 777); // VideoTimeoutAc
	mem.writeU32(pid, 0xffff_ffff); // NEWSCHEME
	const w = await call(PP, 'WritePwrScheme', [pid, strW('Mine'), strW('my scheme'), pp]);
	assert.equal(w.popped, 16);
	assert.equal(w.eax & 0xff, 1);
	assert.equal(mem.readU32(pid), 6, 'a new scheme takes LastID + 1');
	const back = mem.heapAlloc(POLICY_SIZE, true);
	assert.equal((await call(PP, 'ReadPwrScheme', [6, back])).eax & 0xff, 1);
	assert.equal(mem.readU32(back + 56), 777);
	assert.equal(mem.readU32(back + 8 + 0), mem.readU32(pp + 8));

	// a bad revision is refused before anything is written
	mem.writeU32(pp, 2);
	assert.equal((await call(PP, 'WritePwrScheme', [pid, 0, 0, pp])).eax & 0xff, 0);
	assert.equal(mem.getLastError(), 1306);
	mem.writeU32(pp, 1);

	// the active scheme cannot be deleted; another one can, once
	assert.equal((await call(PP, 'DeletePwrScheme', [0])).eax & 0xff, 0);
	assert.equal(mem.getLastError(), 5);
	assert.equal((await call(PP, 'DeletePwrScheme', [6])).eax & 0xff, 1);
	assert.equal((await call(PP, 'ReadPwrScheme', [6, back])).eax & 0xff, 0);
	assert.equal(mem.getLastError(), 2);

	// activation stores the id and applies the policy, checked against the capabilities:
	// this machine reports no sleep states, so idle sleep becomes no action
	const s = await call(PP, 'SetActivePwrScheme', [3, 0, 0]);
	assert.equal(s.popped, 12);
	assert.equal(s.eax & 0xff, 1);
	assert.equal((await call(PP, 'GetActivePwrScheme', [pid])).eax & 0xff, 1);
	assert.equal(mem.readU32(pid), 3);
	const gpp = mem.heapAlloc(GLOBAL_SIZE, true);
	const cur = mem.heapAlloc(POLICY_SIZE, true);
	assert.equal((await call(PP, 'GetCurrentPowerPolicies', [gpp, cur])).eax & 0xff, 1);
	assert.equal(mem.readU32(cur + 4), 0, 'IdleAc.Action: PowerActionNone');
	assert.equal(mem.readU32(cur + 28), 0, 'IdleTimeoutAc cleared with the action');
	assert.equal(mem.readU32(cur + 80 + 4), 1, 'MinSleepAc: PowerSystemWorking');
	assert.equal(mem.readU32(cur + 56), 1200, 'Always On: VideoTimeoutAc 20 minutes');
	assert.equal(mem.readU32(gpp + 4), 4, 'PowerButtonAc ShutdownOff becomes Shutdown without S5');
	assert.equal(mem.readU32(gpp + 176), 1, 'global machine revision');

	// ValidatePowerPolicies adjusts the caller's copy the same way
	const mine = mem.heapAlloc(POLICY_SIZE, true);
	assert.equal((await call(PP, 'ReadPwrScheme', [0, mine])).eax & 0xff, 1);
	assert.equal(mem.readU32(mine + 16), 2, 'IdleDc is Sleep in the store');
	assert.equal((await call(PP, 'ValidatePowerPolicies', [0, mine])).eax & 0xff, 1);
	assert.equal(mem.readU32(mine + 16), 0);
	mem.writeU32(mine + 80, 7);
	assert.equal((await call(PP, 'ValidatePowerPolicies', [0, mine])).eax & 0xff, 0);
	assert.equal(mem.getLastError(), 1306);

	const glob = mem.heapAlloc(GLOBAL_SIZE, true);
	assert.equal((await call(PP, 'ReadGlobalPwrPolicy', [glob])).eax & 0xff, 1);
	assert.equal(mem.readU32(glob + 172), 0x16, 'GlobalFlags of an XP desktop');
	mem.writeU32(glob + 172, 0x17);
	assert.equal((await call(PP, 'WriteGlobalPwrPolicy', [glob])).eax & 0xff, 1);
	mem.writeU32(glob + 172, 0);
	assert.equal((await call(PP, 'ReadGlobalPwrPolicy', [glob])).eax & 0xff, 1);
	assert.equal(mem.readU32(glob + 172), 0x17);
});

test('powrprof: machine queries', async () => {
	const { call, mem } = await createSubsystem();
	const a = mem.heapAlloc(8, true);
	assert.equal((await call(PP, 'GetPwrDiskSpindownRange', [a, a + 4])).eax & 0xff, 1);
	assert.deepEqual([mem.readU32(a), mem.readU32(a + 4)], [3600, 3]);
	assert.equal((await call(PP, 'GetPwrDiskSpindownRange', [0, a])).eax & 0xff, 0);
	assert.equal((await call(PP, 'CanUserWritePwrScheme', [])).eax & 0xff, 1);
	assert.equal((await call(PP, 'IsAdminOverrideActive', [a])).eax & 0xff, 0);
	const caps = mem.heapAlloc(76, true);
	await call(PP, 'GetPwrCapabilities', [caps]);
	const r = await call(PP, 'IsPwrShutdownAllowed', []);
	assert.equal(r.popped, 0);
	assert.equal(r.eax & 0xff, mem.readU8(caps + 7), 'IsPwrShutdownAllowed follows SystemS5');
});

test('powrprof: Vista power scheme API', async () => {
	const { call, mem } = await createSubsystem();
	const pp = mem.heapAlloc(4, true);
	const r = await call(PP, 'PowerGetActiveScheme', [0, pp]);
	assert.equal(r.popped, 8);
	assert.equal(r.eax, 0);
	const g = mem.readU32(pp);
	assert.equal(mem.readU32(g), 0x381b4222, 'Balanced');
	assert.equal((await call('kernel32.dll', 'LocalFree', [g])).eax, 0);

	const guids = [];
	const buf = mem.heapAlloc(16, true);
	const size = mem.heapAlloc(4, true);
	for (let i = 0; ; i++) {
		mem.writeU32(size, 16);
		const e = await call(PP, 'PowerEnumerate', [0, 0, 0, 16, i, buf, size]);
		assert.equal(e.popped, 28);
		if (e.eax === 259) break;
		assert.equal(e.eax, 0);
		guids.push(mem.readU32(buf));
	}
	assert.deepEqual(guids, [0x381b4222, 0x8c5e7fda, 0xa1841308]);

	// GUIDs for the calls below, in guest memory
	const guid = (s) => {
		const p = mem.heapAlloc(16, true);
		const h = s.replace(/-/g, '');
		mem.writeU32(p, parseInt(h.slice(0, 8), 16));
		mem.writeU16(p + 4, parseInt(h.slice(8, 12), 16));
		mem.writeU16(p + 6, parseInt(h.slice(12, 16), 16));
		for (let i = 0; i < 8; i++) mem.writeU8(p + 8 + i, parseInt(h.slice(16 + i * 2, 18 + i * 2), 16));
		return p;
	};
	const high = guid('8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c');
	const video = guid('7516b95f-f776-4464-8c53-06167f40cc99');
	const off = guid('3c0bc021-c8a8-4e07-a973-6b14cbcb2b7e');
	const v = mem.heapAlloc(4, true);
	assert.equal((await call(PP, 'PowerReadACValueIndex', [0, high, video, off, v])).eax, 0);
	assert.equal(mem.readU32(v), 900);
	assert.equal((await call(PP, 'PowerReadDCValueIndex', [0, high, video, off, v])).eax, 0);
	assert.equal(mem.readU32(v), 600);
	assert.equal((await call(PP, 'PowerWriteACValueIndex', [0, high, video, off, 1234])).eax, 0);
	assert.equal((await call(PP, 'PowerReadACValueIndex', [0, high, video, off, v])).eax, 0);
	assert.equal(mem.readU32(v), 1234, 'a written value wins over the default');

	// a NULL buffer asks for the size; a short one gets ERROR_MORE_DATA
	mem.writeU32(size, 0);
	assert.equal((await call(PP, 'PowerReadFriendlyName', [0, high, video, off, 0, size])).eax, 0);
	assert.equal(mem.readU32(size), ('Turn off display after'.length + 1) * 2);
	const name = mem.heapAlloc(128, true);
	mem.writeU32(size, 4);
	assert.equal((await call(PP, 'PowerReadFriendlyName', [0, high, video, off, name, size])).eax, 234);
	mem.writeU32(size, 128);
	assert.equal((await call(PP, 'PowerReadFriendlyName', [0, high, 0, 0, name, size])).eax, 0);
	assert.equal(mem.readWString(name), 'High performance');
	mem.writeU32(size, 128);
	assert.equal((await call(PP, 'PowerReadValueUnitsSpecifier', [0, video, off, name, size])).eax, 0);
	assert.equal(mem.readWString(name), 'Seconds');
	assert.equal((await call(PP, 'PowerReadValueMax', [0, video, off, v])).eax, 0);
	assert.equal(mem.readU32(v), 0xffff_ffff);

	const sleep = guid('238c9fa8-0aad-41ed-83f4-97be242c8f20');
	const hybrid = guid('94ac6d29-73ce-41a6-809f-6363ba21b47e');
	mem.writeU32(size, 128);
	assert.equal((await call(PP, 'PowerReadPossibleFriendlyName', [0, sleep, hybrid, 1, name, size])).eax, 0);
	assert.equal(mem.readWString(name), 'On');
	mem.writeU32(size, 4);
	assert.equal((await call(PP, 'PowerReadPossibleValue', [0, sleep, hybrid, 0, 2, v, size])).eax, 2);
	const t = mem.heapAlloc(4, true);
	mem.writeU32(size, 4);
	assert.equal((await call(PP, 'PowerReadACValue', [0, high, sleep, hybrid, t, v, size])).eax, 0);
	assert.deepEqual([mem.readU32(t), mem.readU32(v)], [4, 1]);
});
