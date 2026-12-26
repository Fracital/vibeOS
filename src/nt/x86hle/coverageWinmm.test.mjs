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
const { mmErrorText } = await import('./coverageWinmm.ts');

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

async function createSubsystem(callbacks = {}) {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1200, 1204);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, { callbacks });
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
	const strW = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s, s.length + 1);
		return p;
	};
	return { kernel, mem, cpu, win32, imports, call, strW };
}

const W = 'winmm.dll';
const MAPPER = 0xffff_ffff;
const CALLBACK_EVENT = 0x0005_0000;

test('winmm coverage: virtual capture device plus no MIDI input, aux or joystick hardware', async () => {
	const { call, mem } = await createSubsystem();
	assert.equal((await call(W, 'waveInGetNumDevs')).eax, 1);
	assert.equal((await call(W, 'midiInGetNumDevs')).eax, 0);
	assert.equal((await call(W, 'auxGetNumDevs')).eax, 0);
	const ph = mem.heapAlloc(4, true);
	mem.writeU32(ph, 0x1234);
	const fmt = mem.heapAlloc(18, true);
	const r = await call(W, 'waveInOpen', [ph, 0, fmt, 0, 0, 0]);
	assert.equal(r.popped, 24);
	assert.equal(r.eax, 0); // MMSYSERR_NOERROR
	const hwi = mem.readU32(ph);
	assert.ok(hwi !== 0);
	assert.equal((await call(W, 'waveInClose', [hwi])).eax, 0);
	assert.equal((await call(W, 'waveInOpen', [ph, 1, fmt, 0, 0, 0])).eax, 2); // MMSYSERR_BADDEVICEID
	assert.equal(mem.readU32(ph), 0);
	assert.equal((await call(W, 'waveInOpen', [ph, MAPPER, fmt, 0, 0, 1])).eax, 0); // WAVE_FORMAT_QUERY
	const caps = mem.heapAlloc(128, true);
	assert.equal((await call(W, 'waveInGetDevCapsA', [0, caps, 48])).eax, 0);
	assert.equal((await call(W, 'waveInGetDevCapsA', [1, caps, 48])).eax, 2);
	assert.equal((await call(W, 'waveInClose', [0x99])).eax, 5);
	assert.equal((await call(W, 'midiInOpen', [ph, 0, 0, 0, 0])).eax, 2);
	assert.equal((await call(W, 'auxGetDevCapsW', [0, caps, 80])).eax, 2);
	assert.equal((await call(W, 'joyGetNumDevs')).eax, 16);
	assert.equal((await call(W, 'joyGetPosEx', [0, caps])).eax, 167); // JOYERR_UNPLUGGED
	assert.equal((await call(W, 'joyGetDevCapsA', [3, caps, 404])).eax, 167);
	assert.equal((await call(W, 'joyGetPos', [16, caps])).eax, 165); // JOYERR_PARMS
});

test('winmm coverage: error text for MMSYSERR, WAVERR and MIDIERR codes', async () => {
	assert.equal(mmErrorText(2, 'wave'), 'A device ID has been used that is out of range for your system.');
	assert.equal(mmErrorText(64, 'wave'), null);
	assert.match(mmErrorText(64, 'midi'), /^The MIDI header was not prepared/);
	const { call, mem } = await createSubsystem();
	const buf = mem.heapAlloc(512, true);
	assert.equal((await call(W, 'waveOutGetErrorTextA', [5, buf, 256])).eax, 0);
	assert.equal(mem.readCString(buf), 'The specified device handle is invalid.');
	assert.equal((await call(W, 'midiInGetErrorTextW', [6, buf, 10])).eax, 0);
	assert.equal(mem.readWString(buf), 'There is ');
	assert.equal((await call(W, 'waveInGetErrorTextA', [999, buf, 256])).eax, 9); // MMSYSERR_BADERRNUM
	assert.equal((await call(W, 'waveOutGetErrorTextA', [0, 0, 256])).eax, 11);
});

test('winmm coverage: midiOut software synth, headers, volume, event callbacks', async () => {
	const { call, mem } = await createSubsystem();
	assert.equal((await call(W, 'midiOutGetNumDevs')).eax, 1);
	const caps = mem.heapAlloc(128, true);
	assert.equal((await call(W, 'midiOutGetDevCapsW', [0, caps, 84])).eax, 0);
	assert.equal(mem.readWString(caps + 8), 'Microsoft GS Wavetable SW Synth');
	assert.equal(mem.readU16(caps + 72), 7); // MOD_SWSYNTH
	assert.equal(mem.readU32(caps + 80) & 1, 1); // MIDICAPS_VOLUME
	assert.equal((await call(W, 'midiOutGetDevCapsA', [1, caps, 52])).eax, 2);

	const ev = (await call('kernel32.dll', 'CreateEventW', [0, 0, 0, 0])).eax;
	assert.ok(ev !== 0);
	const ph = mem.heapAlloc(4, true);
	assert.equal((await call(W, 'midiOutOpen', [ph, MAPPER, ev, 0, CALLBACK_EVENT])).eax, 0);
	const hmo = mem.readU32(ph);
	assert.ok(hmo !== 0);
	// MOM_OPEN signalled the auto-reset event
	assert.equal((await call('kernel32.dll', 'WaitForSingleObject', [ev, 0])).eax, 0);
	assert.equal((await call('kernel32.dll', 'WaitForSingleObject', [ev, 0])).eax, 0x102);

	assert.equal((await call(W, 'midiOutShortMsg', [hmo, 0x007f3c90])).eax, 0);
	const hdr = mem.heapAlloc(64, true);
	const sysex = mem.heapAlloc(8, true);
	mem.writeBytes(sysex, new Uint8Array([0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7]));
	mem.writeU32(hdr, sysex);
	mem.writeU32(hdr + 4, 6);
	assert.equal((await call(W, 'midiOutLongMsg', [hmo, hdr, 64])).eax, 64); // MIDIERR_UNPREPARED
	assert.equal((await call(W, 'midiOutPrepareHeader', [hmo, hdr, 64])).eax, 0);
	assert.equal(mem.readU32(hdr + 16), 2); // MHDR_PREPARED
	assert.equal((await call(W, 'midiOutLongMsg', [hmo, hdr, 64])).eax, 0);
	assert.equal(mem.readU32(hdr + 16), 3); // MHDR_PREPARED | MHDR_DONE
	assert.equal((await call('kernel32.dll', 'WaitForSingleObject', [ev, 0])).eax, 0);
	assert.equal((await call(W, 'midiOutUnprepareHeader', [hmo, hdr, 64])).eax, 0);
	assert.equal(mem.readU32(hdr + 16), 1);

	const vol = mem.heapAlloc(4, true);
	assert.equal((await call(W, 'midiOutSetVolume', [hmo, 0x8000_4000])).eax, 0);
	assert.equal((await call(W, 'midiOutGetVolume', [0, vol])).eax, 0);
	assert.equal(mem.readU32(vol), 0x8000_4000);
	assert.equal((await call(W, 'midiOutGetID', [hmo, vol])).eax, 0);
	assert.equal(mem.readU32(vol), 0);
	assert.equal((await call(W, 'midiOutClose', [hmo])).eax, 0);
	assert.equal((await call(W, 'midiOutClose', [hmo])).eax, 5);
});

test('winmm coverage: MIDI streams queue while paused and complete on restart', async () => {
	const { call, mem } = await createSubsystem();
	const ev = (await call('kernel32.dll', 'CreateEventW', [0, 1, 0, 0])).eax;
	const ph = mem.heapAlloc(4, true);
	const pid = mem.heapAlloc(4, true);
	mem.writeU32(pid, 0);
	const r = await call(W, 'midiStreamOpen', [ph, pid, 1, ev, 0, CALLBACK_EVENT]);
	assert.equal(r.popped, 24);
	assert.equal(r.eax, 0);
	const hms = mem.readU32(ph);
	await call('kernel32.dll', 'ResetEvent', [ev]);

	const prop = mem.heapAlloc(8, true);
	mem.writeU32(prop, 8);
	mem.writeU32(prop + 4, 480);
	assert.equal((await call(W, 'midiStreamProperty', [hms, prop, 0x8000_0001])).eax, 0);
	mem.writeU32(prop + 4, 0);
	assert.equal((await call(W, 'midiStreamProperty', [hms, prop, 0x4000_0001])).eax, 0);
	assert.equal(mem.readU32(prop + 4), 480);

	// two short events of 240 and 480 ticks at 500000 us per quarter note
	const data = mem.heapAlloc(24, true);
	mem.writeU32(data, 240);
	mem.writeU32(data + 8, 0x007f3c90);
	mem.writeU32(data + 12, 480);
	mem.writeU32(data + 20, 0x00003c80);
	const hdr = mem.heapAlloc(64, true);
	mem.writeU32(hdr, data);
	mem.writeU32(hdr + 4, 24);
	mem.writeU32(hdr + 8, 24);
	assert.equal((await call(W, 'midiOutPrepareHeader', [hms, hdr, 64])).eax, 0);
	assert.equal((await call(W, 'midiStreamOut', [hms, hdr, 64])).eax, 0);
	assert.equal(mem.readU32(hdr + 16), 2 | 4); // queued while the stream is paused
	assert.equal((await call(W, 'midiOutUnprepareHeader', [hms, hdr, 64])).eax, 65);
	assert.equal((await call(W, 'midiStreamRestart', [hms])).eax, 0);
	assert.equal(mem.readU32(hdr + 16), 2 | 1);
	assert.equal((await call('kernel32.dll', 'WaitForSingleObject', [ev, 0])).eax, 0);

	const mmt = mem.heapAlloc(12, true);
	mem.writeU32(mmt, 0x20); // TIME_TICKS
	assert.equal((await call(W, 'midiStreamPosition', [hms, mmt, 12])).eax, 0);
	assert.equal(mem.readU32(mmt + 4), 720);
	mem.writeU32(mmt, 1); // TIME_MS
	await call(W, 'midiStreamPosition', [hms, mmt, 12]);
	assert.equal(mem.readU32(mmt + 4), 750);
	assert.equal((await call(W, 'midiStreamStop', [hms])).eax, 0);
	assert.equal((await call(W, 'midiStreamClose', [hms])).eax, 0);
});

test('winmm coverage: drivers, DefDriverProc and DriverCallback', async () => {
	const { call, mem, strW } = await createSubsystem();
	assert.equal((await call(W, 'OpenDriver', [strW('nosuch.drv'), 0, 0])).eax, 0);
	assert.equal((await call(W, 'SendDriverMessage', [0x1234, 1, 0, 0])).eax, 0);
	const r = await call(W, 'DefDriverProc', [0, 0, 1, 0, 0]);
	assert.equal(r.popped, 20);
	assert.equal(r.eax, 1);
	assert.equal((await call(W, 'DefDriverProc', [0, 0, 7, 0, 0])).eax, 0);
	const ev = (await call('kernel32.dll', 'CreateEventW', [0, 1, 0, 0])).eax;
	const cb = await call(W, 'DriverCallback', [ev, 5, 0, 0x3c9, 0, 0, 0]);
	assert.equal(cb.popped, 28);
	assert.equal(cb.eax, 1);
	assert.equal((await call('kernel32.dll', 'WaitForSingleObject', [ev, 0])).eax, 0);
	const id = mem.heapAlloc(4, true);
	assert.equal((await call(W, 'waveOutGetID', [0x4242, id])).eax, 5);
});

test('winmm timeSetEvent and timeKillEvent schedule, fire event timers, and validate args', async () => {
	const { call, win32 } = await createSubsystem();
	const TIME_ONESHOT = 0x0000;
	const TIME_PERIODIC = 0x0001;
	const TIME_CALLBACK_EVENT_SET = 0x0010;
	const MMSYSERR_INVALPARAM = 11;

	// Null callback and invalid callback type return 0
	assert.equal((await call(W, 'timeSetEvent', [10, 1, 0, 0, TIME_ONESHOT])).eax, 0);
	assert.equal((await call(W, 'timeSetEvent', [10, 1, 0x1234, 0, 0x0030])).eax, 0);

	const ev = (await call('kernel32.dll', 'CreateEventW', [0, 1, 0, 0])).eax;
	assert.equal((await call('kernel32.dll', 'WaitForSingleObject', [ev, 0])).eax, 258); // WAIT_TIMEOUT

	const t1 = (await call(W, 'timeSetEvent', [10, 1, ev, 0x42, TIME_ONESHOT | TIME_CALLBACK_EVENT_SET])).eax;
	const t2 = (await call(W, 'timeSetEvent', [20, 1, ev, 0x43, TIME_PERIODIC | TIME_CALLBACK_EVENT_SET])).eax;
	assert.ok(t1 > 0);
	assert.ok(t2 > 0 && t2 !== t1);
	assert.equal(win32.audio.getActiveTimerCount(), 2);

	// Advance virtual time so t1 expires and signals the event
	win32.audio.advanceVirtualTime(15);
	const due = win32.audio.drainDueTimers(undefined, true);
	assert.equal(due.length, 1);
	assert.equal(due[0].id, t1);
	assert.equal(win32.audio.getActiveTimerCount(), 1); // oneshot removed

	// Kill remaining periodic timer; killing again returns MMSYSERR_INVALPARAM
	assert.equal((await call(W, 'timeKillEvent', [t2])).eax, 0);
	assert.equal((await call(W, 'timeKillEvent', [t2])).eax, MMSYSERR_INVALPARAM);
	assert.equal(win32.audio.getActiveTimerCount(), 0);
});

test('winmm timeKillEvent from an earlier callback skips later killed timers in the same batch', async () => {
	const invoked = [];
	const killResults = [];
	let tKilledOneshot = 0;
	let tKilledPeriodic = 0;
	let callFn = null;

	const { call, win32 } = await createSubsystem({
		onInvokeStdcall: async (addr, args) => {
			invoked.push({ addr, id: args[0], user: args[2] });
			if (args[2] === 1) {
				killResults.push((await callFn(W, 'timeKillEvent', [tKilledOneshot])).eax);
				killResults.push((await callFn(W, 'timeKillEvent', [tKilledPeriodic])).eax);
			}
			return 0;
		},
	});
	callFn = call;

	const TIME_ONESHOT = 0x0000;
	const TIME_PERIODIC = 0x0001;
	const TIME_CALLBACK_FUNCTION = 0x0000;

	const tFirst = (await call(W, 'timeSetEvent', [10, 1, 0x1001, 1, TIME_ONESHOT | TIME_CALLBACK_FUNCTION])).eax;
	tKilledOneshot = (await call(W, 'timeSetEvent', [10, 1, 0x1002, 2, TIME_ONESHOT | TIME_CALLBACK_FUNCTION])).eax;
	tKilledPeriodic = (await call(W, 'timeSetEvent', [10, 1, 0x1003, 3, TIME_PERIODIC | TIME_CALLBACK_FUNCTION])).eax;
	const tSurvivor = (await call(W, 'timeSetEvent', [10, 1, 0x1004, 4, TIME_ONESHOT | TIME_CALLBACK_FUNCTION])).eax;

	win32.audio.advanceVirtualTime(20);
	win32.virtualTimeOffsetMs += 20;
	await win32.pumpMultimediaCallbackTimers();

	assert.deepEqual(killResults, [0, 0]);
	assert.deepEqual(invoked, [
		{ addr: 0x1001, id: tFirst, user: 1 },
		{ addr: 0x1004, id: tSurvivor, user: 4 },
	]);
	assert.equal(win32.audio.getActiveTimerCount(), 0);
	assert.equal(win32.audio.isTimerActive(tKilledOneshot), false);
	assert.equal(win32.audio.isTimerActive(tKilledPeriodic), false);
});

test('winmm timeSetEvent does not reuse an ID held by a pending oneshot timer', async () => {
	const invoked = [];
	let tPending = 0;
	let tNew = 0;
	let callFn = null;
	let audio = null;

	const { call, win32 } = await createSubsystem({
		onInvokeStdcall: async (addr, args) => {
			invoked.push({ addr, id: args[0], user: args[2] });
			if (args[2] === 1) {
				// Simulate nextTimerId wrapping back onto the pending oneshot ID.
				audio.nextTimerId = tPending;
				tNew = (await callFn(W, 'timeSetEvent', [100, 1, 0x2003, 3, 0])).eax;
			}
			return 0;
		},
	});
	callFn = call;
	audio = win32.audio;

	const TIME_ONESHOT = 0x0000;
	const TIME_CALLBACK_FUNCTION = 0x0000;

	const tFirst = (await call(W, 'timeSetEvent', [10, 1, 0x2001, 1, TIME_ONESHOT | TIME_CALLBACK_FUNCTION])).eax;
	tPending = (await call(W, 'timeSetEvent', [10, 1, 0x2002, 2, TIME_ONESHOT | TIME_CALLBACK_FUNCTION])).eax;

	win32.audio.advanceVirtualTime(20);
	win32.virtualTimeOffsetMs += 20;
	await win32.pumpMultimediaCallbackTimers();

	assert.ok(tNew > 0);
	assert.notEqual(tNew, tPending);
	assert.deepEqual(invoked, [
		{ addr: 0x2001, id: tFirst, user: 1 },
		{ addr: 0x2002, id: tPending, user: 2 },
	]);
	assert.equal(win32.audio.isTimerActive(tPending), false);
	assert.equal(win32.audio.isTimerActive(tNew), true);
	assert.equal((await call(W, 'timeKillEvent', [tNew])).eax, 0);
});
