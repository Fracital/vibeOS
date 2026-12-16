import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../ntoskrnl.ts');
const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');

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
			return b;
		},
		async writeFileBytes(p, b) {
			ensureParents(p);
			files.set(p, b);
		},
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
		async mkdir(p) {
			ensureParents(p);
			dirs.add(p);
		},
		async readdir(p) {
			const prefix = p === '/' ? '/' : p + '/';
			const out = new Set();
			for (const k of [...files.keys(), ...dirs]) {
				if (k.startsWith(prefix) && k !== p) {
					out.add(k.slice(prefix.length).split('/')[0]);
				}
			}
			return [...out];
		},
		async stat(p) {
			if (files.has(p)) return { isDirectory: () => false, isFile: () => true, size: files.get(p).length };
			if (dirs.has(p)) return { isDirectory: () => true, isFile: () => false, size: 0 };
			throw enoent(p);
		},
		async unlink(p) {
			files.delete(p);
		},
	};
}

async function createAudacityHle() {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports);

	const stackBase = mem.virtualAlloc(0x0040_0000, 0x10000);
	const baseEsp = (stackBase + 0xe000) >>> 0;
	const retAddr = 0x0001_2340;

	async function call(dll, fn, args = []) {
		const esp = (baseEsp - (args.length + 1) * 4) >>> 0;
		mem.writeU32(esp, retAddr);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32((esp + (i + 1) * 4) >>> 0, args[i] >>> 0);
		}
		cpu.esp = esp;
		cpu.eip = 0x7700_0000;
		const thunk = imports.register(dll, fn);
		await win32.dispatch(cpu, thunk.thunkAddr);
		return { eax: cpu.eax >>> 0 };
	}

	const strW = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s, s.length + 1);
		return p;
	};

	return { mem, call, strW };
}

test('winmm waveOut, waveIn, mixer, and dsound enumerate and open audio devices for Audacity/PortAudio', async () => {
	const { mem, call } = await createAudacityHle();

	assert.ok((await call('winmm.dll', 'waveOutGetNumDevs')).eax >= 1);
	assert.ok((await call('winmm.dll', 'waveInGetNumDevs')).eax >= 1);
	assert.ok((await call('winmm.dll', 'mixerGetNumDevs')).eax >= 1);

	const outCaps = mem.heapAlloc(128, true);
	assert.equal((await call('winmm.dll', 'waveOutGetDevCapsW', [0, outCaps, 84])).eax, 0);
	assert.equal(mem.readWString(outCaps + 8, 32), 'Speakers (vibeOS Audio)');
	assert.equal(mem.readU32(outCaps + 72), 0x000f_ffff);
	assert.equal(mem.readU16(outCaps + 76), 2);
	assert.equal(mem.readU32(outCaps + 80), 0x000c);

	const inCaps = mem.heapAlloc(128, true);
	assert.equal((await call('winmm.dll', 'waveInGetDevCapsW', [0, inCaps, 80])).eax, 0);
	assert.equal(mem.readWString(inCaps + 8, 32), 'Microphone (vibeOS Audio)');
	assert.equal(mem.readU32(inCaps + 72), 0x000f_ffff);
	assert.equal(mem.readU16(inCaps + 76), 2);

	// WAVEFORMATEX: PCM, 2ch, 44100Hz, 16-bit
	const wfx = mem.heapAlloc(18, true);
	mem.writeU16(wfx + 0, 1);
	mem.writeU16(wfx + 2, 2);
	mem.writeU32(wfx + 4, 44100);
	mem.writeU32(wfx + 8, 44100 * 4);
	mem.writeU16(wfx + 12, 4);
	mem.writeU16(wfx + 14, 16);

	// WAVE_FORMAT_QUERY = 1 must succeed without allocating
	assert.equal((await call('winmm.dll', 'waveOutOpen', [0, 0, wfx, 0, 0, 1])).eax, 0);
	assert.equal((await call('winmm.dll', 'waveInOpen', [0, 0, wfx, 0, 0, 1])).eax, 0);

	// Open, prepare, write/addBuffer, reset, close
	const phwo = mem.heapAlloc(4, true);
	assert.equal((await call('winmm.dll', 'waveOutOpen', [phwo, 0, wfx, 0, 0, 0])).eax, 0);
	const hwo = mem.readU32(phwo);
	assert.ok(hwo !== 0);
	assert.equal((await call('winmm.dll', 'waveOutReset', [hwo])).eax, 0);
	assert.equal((await call('winmm.dll', 'waveOutClose', [hwo])).eax, 0);

	const phwi = mem.heapAlloc(4, true);
	assert.equal((await call('winmm.dll', 'waveInOpen', [phwi, 0, wfx, 0, 0, 0])).eax, 0);
	const hwi = mem.readU32(phwi);
	assert.ok(hwi !== 0);
	const whdr = mem.heapAlloc(32, true);
	const pcmBuf = mem.heapAlloc(256, true);
	mem.writeU32(whdr + 0, pcmBuf);
	mem.writeU32(whdr + 4, 256);
	assert.equal((await call('winmm.dll', 'waveInPrepareHeader', [hwi, whdr, 32])).eax, 0);
	assert.equal((await call('winmm.dll', 'waveInAddBuffer', [hwi, whdr, 32])).eax, 0);
	assert.equal((await call('winmm.dll', 'waveInStart', [hwi])).eax, 0);
	assert.equal((await call('winmm.dll', 'waveInStop', [hwi])).eax, 0);
	assert.equal((await call('winmm.dll', 'waveInReset', [hwi])).eax, 0);
	assert.equal((await call('winmm.dll', 'waveInUnprepareHeader', [hwi, whdr, 32])).eax, 0);
	assert.equal((await call('winmm.dll', 'waveInClose', [hwi])).eax, 0);

	// Mixer open + line info + close
	const phmx = mem.heapAlloc(4, true);
	assert.equal((await call('winmm.dll', 'mixerOpen', [phmx, 0, 0, 0, 0])).eax, 0);
	const hmx = mem.readU32(phmx);
	const mxl = mem.heapAlloc(280, true);
	mem.writeU32(mxl + 0, 280);
	assert.equal((await call('winmm.dll', 'mixerGetLineInfoW', [hmx, mxl, 0])).eax, 0);
	assert.equal(mem.readU32(mxl + 28), 2); // cChannels
	assert.equal((await call('winmm.dll', 'mixerClose', [hmx])).eax, 0);

	// DirectSoundCaptureCreate succeeds
	const ppDSC = mem.heapAlloc(4, true);
	assert.equal((await call('dsound.dll', 'DirectSoundCaptureCreate', [0, ppDSC, 0])).eax, 0);
	assert.ok(mem.readU32(ppDSC) !== 0);
});

test('advapi32 registry keys for Audacity, Drivers32, and Shell Folders open, create, write, and query cleanly', async () => {
	const { mem, call, strW } = await createAudacityHle();
	const HKCU = 0x8000_0001;
	const HKLM = 0x8000_0002;
	const KEY_ALL_ACCESS = 0x000f_003f;

	// Pre-seeded HKCU\Software\Audacity\Audacity opens with or without leading backslash
	const phk = mem.heapAlloc(4, true);
	const disp = mem.heapAlloc(4, true);
	assert.equal(
		(await call('advapi32.dll', 'RegOpenKeyExW', [HKCU, strW('\\Software\\Audacity\\Audacity'), 0, KEY_ALL_ACCESS, phk])).eax,
		0
	);
	const hAud = mem.readU32(phk);
	assert.ok(hAud !== 0);

	// Write and query a string preference under HKCU\Software\Audacity\Audacity\AudioIO
	assert.equal(
		(
			await call('advapi32.dll', 'RegCreateKeyExW', [
				HKCU,
				strW('Software\\Audacity\\Audacity\\AudioIO'),
				0,
				0,
				0,
				KEY_ALL_ACCESS,
				0,
				phk,
				disp,
			])
		).eax,
		0
	);
	const hAudioIo = mem.readU32(phk);
	assert.ok(hAudioIo !== 0);
	const valStr = 'Speakers (vibeOS Audio)';
	const valPtr = strW(valStr);
	assert.equal(
		(await call('advapi32.dll', 'RegSetValueExW', [hAudioIo, strW('PlaybackDevice'), 0, 1, valPtr, (valStr.length + 1) * 2])).eax,
		0
	);
	const outBuf = mem.heapAlloc(128, true);
	const outLen = mem.heapAlloc(4, true);
	mem.writeU32(outLen, 128);
	const outType = mem.heapAlloc(4, true);
	assert.equal(
		(await call('advapi32.dll', 'RegQueryValueExW', [hAudioIo, strW('PlaybackDevice'), 0, outType, outBuf, outLen])).eax,
		0
	);
	assert.equal(mem.readU32(outType), 1);
	assert.equal(mem.readWString(outBuf, 64), valStr);

	// Pre-seeded Shell Folders AppData and Drivers32 wave exist
	assert.equal(
		(
			await call('advapi32.dll', 'RegOpenKeyExW', [
				HKCU,
				strW('Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders'),
				0,
				KEY_ALL_ACCESS,
				phk,
			])
		).eax,
		0
	);
	const hShell = mem.readU32(phk);
	mem.writeU32(outLen, 128);
	assert.equal((await call('advapi32.dll', 'RegQueryValueExW', [hShell, strW('AppData'), 0, outType, outBuf, outLen])).eax, 0);
	assert.equal(mem.readWString(outBuf, 64), 'C:\\Users\\user\\AppData\\Roaming');

	assert.equal(
		(
			await call('advapi32.dll', 'RegOpenKeyExW', [
				HKLM,
				strW('SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Drivers32'),
				0,
				KEY_ALL_ACCESS,
				phk,
			])
		).eax,
		0
	);
	const hDrv = mem.readU32(phk);
	mem.writeU32(outLen, 128);
	assert.equal((await call('advapi32.dll', 'RegQueryValueExW', [hDrv, strW('wave'), 0, outType, outBuf, outLen])).eax, 0);
	assert.equal(mem.readWString(outBuf, 64), 'wdmaud.drv');

	assert.equal((await call('advapi32.dll', 'RegCloseKey', [hAud])).eax, 0);
	assert.equal((await call('advapi32.dll', 'RegCloseKey', [hAudioIo])).eax, 0);
	assert.equal((await call('advapi32.dll', 'RegCloseKey', [hShell])).eax, 0);
	assert.equal((await call('advapi32.dll', 'RegCloseKey', [hDrv])).eax, 0);
});
