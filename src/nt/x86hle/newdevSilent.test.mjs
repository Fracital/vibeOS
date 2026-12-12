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
const {
	CR_SUCCESS,
	CR_INVALID_DEVNODE,
	DN_STARTED,
	DN_DRIVER_LOADED,
	CM_PROB_NONE,
	ERROR_SUCCESS,
	getNewDevSilentStats,
	resetNewDevSilentStats,
	isNewDevWizardCommand,
	interceptNewDevCommand,
	querySilentDevNodeStatus,
} = await import('./newdevSilent.ts');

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

async function createHarness() {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1400, 1404);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, {});
	const stackBase = mem.heapAlloc(1 << 17, true);
	const stackTop = (stackBase + (1 << 17) - 0x100) >>> 0;
	cpu.esp = stackTop;

	async function call(dll, fn, args = []) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		await win32.dispatch(cpu, imports.register(dll, fn).thunkAddr);
		assert.equal(cpu.eip >>> 0, 0xdead_beef, `${dll}!${fn} must return cleanly`);
		return cpu.eax >>> 0;
	}

	const strW = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s, s.length + 1);
		return p;
	};
	const strA = (s) => {
		const p = mem.heapAlloc(s.length + 1, true);
		mem.writeCString(p, s, s.length + 1);
		return p;
	};

	return { mem, call, strW, strA };
}

test('newdev.dll silent HLE stubs succeed with zero UI and clear reboot flags', async () => {
	resetNewDevSilentStats();
	const { mem, call, strW, strA } = await createHarness();
	const rebootPtr = mem.heapAlloc(4, true);

	mem.writeU32(rebootPtr, 1);
	assert.equal(
		await call('newdev.dll', 'ClientSideInstall', [
			0,
			0,
			strW('\\\\.\\pipe\\PNP_Device_Install_Pipe_0.{1234}'),
			5,
		]),
		1,
	);
	assert.equal(await call('newdev.dll', 'InstallNewDevice', [0, 0, rebootPtr]), 1);
	assert.equal(mem.readU32(rebootPtr), 0);

	mem.writeU32(rebootPtr, 1);
	assert.equal(await call('newdev.dll', 'DiInstallDevice', [0, 0x10, 0, 0, 1, rebootPtr]), 1);
	assert.equal(mem.readU32(rebootPtr), 0);

	mem.writeU32(rebootPtr, 1);
	assert.equal(
		await call('newdev.dll', 'DiInstallDriverW', [0, strW('C:\\Windows\\inf\\vibeos.inf'), 0, rebootPtr]),
		1,
	);
	assert.equal(mem.readU32(rebootPtr), 0);

	mem.writeU32(rebootPtr, 1);
	assert.equal(
		await call('newdev.dll', 'UpdateDriverForPlugAndPlayDevicesW', [
			0,
			strW('PCI\\VEN_8086&DEV_100E'),
			strW('C:\\Windows\\inf\\e1000.inf'),
			1,
			rebootPtr,
		]),
		1,
	);
	assert.equal(mem.readU32(rebootPtr), 0);

	assert.equal(
		await call('newdev.dll', 'UpdateDriverForPlugAndPlayDevicesA', [
			0,
			strA('PCI\\VEN_1234&DEV_1111'),
			strA('C:\\Windows\\inf\\vga.inf'),
			0,
			rebootPtr,
		]),
		1,
	);
	assert.equal(await call('newdev.dll', 'DevInstallW', [0, 0, strW('USB\\VID_0627&PID_0001\\0001'), 1]), 1);
	assert.equal(await call('newdev.dll', 'DiShowUpdateDevice', [0, 0x20, 0, 0, rebootPtr]), 1);
	assert.equal(await call('newdev.dll', 'DiRollbackDriver', [0x20, 0, 0, 1, rebootPtr]), 1);

	const stats = getNewDevSilentStats();
	assert.equal(stats.uiShown, 0);
	assert.equal(stats.callsHandled, 9);
	assert.equal(stats.wizardsSuppressed, 9);
	assert.ok(stats.installedDevices.includes('PCI\\VEN_8086&DEV_100E'));
	assert.ok(stats.installedDevices.includes('PCI\\VEN_1234&DEV_1111'));
});

test('hotplug.dll, devmgr.dll, umpnpmgr.dll, and cfgmgr32.dll silent stubs never show popups', async () => {
	resetNewDevSilentStats();
	const { call, strW } = await createHarness();

	assert.equal(await call('hotplug.dll', 'HotPlugSafeRemovalNotification', [0, 0, 0, 0]), ERROR_SUCCESS);
	assert.equal(await call('hotplug.dll', 'HotPlugEjectDevice', [0, 0]), ERROR_SUCCESS);
	assert.equal(await call('devmgr.dll', 'DeviceProblemWizardW', [0, 0, strW('PCI\\VEN_8086&DEV_2415\\0')]), 1);
	assert.equal(await call('devmgr.dll', 'DeviceProblenWizard_RunDLLW', [0, 0, strW('PCI\\VEN_8086'), 0]), ERROR_SUCCESS);
	assert.equal(await call('umpnpmgr.dll', 'PNP_Init', []), 1);
	assert.equal(await call('umpnpmgr.dll', 'ServiceMain', [0, 0]), ERROR_SUCCESS);

	assert.equal(await call('cfgmgr32.dll', 'CM_Reenumerate_DevNode', [1, 0]), CR_SUCCESS);
	assert.equal(await call('cfgmgr32.dll', 'CM_Reenumerate_DevNode', [0, 0]), CR_INVALID_DEVNODE);
	assert.equal(await call('cfgmgr32.dll', 'CM_Set_DevNode_Problem', [1, 28, 0]), CR_SUCCESS);
	assert.equal(await call('cfgmgr32.dll', 'CM_Enable_DevNode', [1, 0]), CR_SUCCESS);
	assert.equal(await call('cfgmgr32.dll', 'CM_Register_Device_Driver', [1, 0]), CR_SUCCESS);

	const st = querySilentDevNodeStatus();
	assert.equal(st.result, CR_SUCCESS);
	assert.notEqual(st.status & DN_STARTED, 0);
	assert.notEqual(st.status & DN_DRIVER_LOADED, 0);
	assert.equal(st.problem, CM_PROB_NONE);

	const stats = getNewDevSilentStats();
	assert.equal(stats.uiShown, 0);
	assert.ok(stats.balloonsSuppressed >= 4);
});

test('isNewDevWizardCommand and interceptNewDevCommand catch rundll32 newdev, hdwwiz, devmgr, and hotplug', () => {
	resetNewDevSilentStats();

	const blocked = [
		'rundll32.exe newdev.dll,ClientSideInstall \\\\.\\pipe\\PNP_Device_Install_Pipe_0.{ABCD}',
		'C:\\Windows\\System32\\rundll32.exe newdev.dll, ClientSideInstall PCI\\VEN_1234',
		'hdwwiz.exe',
		'rundll32.exe shell32.dll,Control_RunDLL hdwwiz.cpl',
		'rundll32.exe devmgr.dll,DeviceProblemWizardW PCI\\VEN_8086',
		'rundll32.exe hotplug.dll,HotPlugSafeRemovalNotification',
	];

	for (const cmd of blocked) {
		assert.equal(isNewDevWizardCommand(cmd), true, `expected wizard command: ${cmd}`);
		const res = interceptNewDevCommand(cmd);
		assert.equal(res.intercepted, true);
		assert.equal(res.exitCode, ERROR_SUCCESS);
		assert.equal(res.uiShown, 0);
		assert.ok(res.deviceId);
	}

	assert.equal(isNewDevWizardCommand('explorer.exe'), false);
	assert.equal(interceptNewDevCommand('notepad.exe readme.txt').intercepted, false);

	const stats = getNewDevSilentStats();
	assert.equal(stats.uiShown, 0);
	assert.equal(stats.interceptedCommands.length, blocked.length);
});
