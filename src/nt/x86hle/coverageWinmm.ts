// winmm.dll exports without another handler in the Win32 HLE. audio.ts
// (Win32AudioEngine.dispatchWinmm) owns waveOut, PlaySound, timers, mixer, mciSendString
// and the mmio read calls; this pack adds what a program probes around them:
//
// - waveIn, midiIn and aux report no devices, with the MMSYSERR answers a
//   machine without capture or auxiliary hardware gives.
// - midiOut reports one software synthesizer (device 0, also reached through
//   MIDI_MAPPER). Messages are accepted without synthesis; long messages and
//   stream buffers complete at once with MHDR_DONE and the MOM_DONE
//   notification the open call asked for.
// - joysticks: 16 ports, none plugged in.
// - installable drivers load the DLL named under Drivers32 and drive its
//   DriverProc with the DRV_LOAD, DRV_ENABLE, DRV_OPEN sequence.
// - the error text calls return the standard MMSYSERR, WAVERR and MIDIERR text.

import { CoverageCall, def } from './apiCoverageCore';

const WINMM = 'winmm.dll';

const MMSYSERR_NOERROR = 0;
const MMSYSERR_BADDEVICEID = 2;
const MMSYSERR_INVALHANDLE = 5;
const MMSYSERR_NODRIVER = 6;
const MMSYSERR_NOTSUPPORTED = 8;
const MMSYSERR_BADERRNUM = 9;
const MMSYSERR_INVALFLAG = 10;
const MMSYSERR_INVALPARAM = 11;
const MIDIERR_UNPREPARED = 64;
const MIDIERR_STILLPLAYING = 65;
const JOYERR_NOERROR = 0;
const JOYERR_PARMS = 165;
const JOYERR_UNPLUGGED = 167;
const MMIOERR_CANNOTWRITE = 262;

const DEVICE_MAPPER = 0xffff_ffff;
const MHDR_DONE = 1;
const MHDR_PREPARED = 2;
const MHDR_INQUEUE = 4;
const MM_MOM_OPEN = 0x3c7;
const MM_MOM_CLOSE = 0x3c8;
const MM_MOM_DONE = 0x3c9;

const CALLBACK_TYPEMASK = 0x0007_0000;
const DCB_NULL = 0;
const DCB_WINDOW = 1;
const DCB_TASK = 2;
const DCB_FUNCTION = 3;
const DCB_EVENT = 5;

const MIDIPROP_SET = 0x8000_0000;
const MIDIPROP_GET = 0x4000_0000;
const MIDIPROP_TIMEDIV = 1;
const MIDIPROP_TEMPO = 2;
const TIME_MS = 1;
const TIME_TICKS = 0x20;
const MEVT_F_LONG = 0x8000_0000;
const MEVT_TEMPO = 1;

// offsets in MIDIHDR
const MH_DATA = 0;
const MH_LENGTH = 4;
const MH_RECORDED = 8;
const MH_FLAGS = 16;
const MH_OFFSET = 28;

const aw = (stem: string): string[] => [`${stem}A`, `${stem}W`];

// ---------------------------------------------------------------------------
// callbacks: the CALLBACK_* type of an open call is DCB_* shifted by 16

async function notify(
	c: CoverageCall,
	dcbType: number,
	target: number,
	handle: number,
	msg: number,
	instance: number,
	p1: number,
	p2: number
): Promise<boolean> {
	if (target === 0) return dcbType === DCB_NULL;
	switch (dcbType) {
		case DCB_WINDOW:
			return (await c.callHle('user32.dll', 'PostMessageW', [target, msg, handle, p1])) !== 0;
		case DCB_TASK:
			return (await c.callHle('user32.dll', 'PostThreadMessageW', [target, msg, handle, p1])) !== 0;
		case DCB_EVENT:
			return (await c.callHle('kernel32.dll', 'SetEvent', [target])) !== 0;
		case DCB_FUNCTION:
			await c.callGuest(target, [handle, msg, instance, p1, p2]);
			return true;
		default:
			return dcbType === DCB_NULL;
	}
}

// DriverCallback(dwCallback, uFlags, hDevice, uMsg, dwUser, dwParam1, dwParam2)
def(WINMM, 'DriverCallback', 7, async (c) => {
	const flags = c.arg(1) & 7;
	const ok = await notify(c, flags, c.arg(0), c.arg(2), c.arg(3), c.arg(4), c.arg(5), c.arg(6));
	c.ret(ok ? 1 : 0);
});

// ---------------------------------------------------------------------------
// error text

const MMSYSERR_TEXT: Record<number, string> = {
	0: 'The specified command was carried out.',
	1: 'Undefined external error.',
	2: 'A device ID has been used that is out of range for your system.',
	3: 'The driver was not enabled.',
	4: 'The specified device is already in use. Wait until it is free, and then try again.',
	5: 'The specified device handle is invalid.',
	6: 'There is no driver installed on your system.',
	7: 'There is not enough memory available for this task. Quit one or more applications to increase available memory, and then try again.',
	8: 'This function is not supported. Use the Capabilities function to determine which functions and messages the driver supports.',
	9: 'An error number was specified that is not defined in the system.',
	10: 'An invalid flag was passed to a system function.',
	11: 'An invalid parameter was passed to a system function.',
	12: 'The specified device is in use by another thread. Wait until it is free, and then try again.',
	13: 'The specified alias was not found.',
	14: 'The registry database is corrupt.',
	15: 'The specified registry key was not found.',
	16: 'The registry could not be opened or could not be read.',
	17: 'The registry could not be written to.',
	18: 'The specified registry key could not be deleted.',
	19: 'The specified registry key value could not be found.',
	20: 'The driver did not generate a valid OPEN callback.',
	21: 'More data is available.',
};
const WAVERR_TEXT: Record<number, string> = {
	32: 'The specified format is not supported or cannot be translated. Use the Capabilities function to determine the supported formats.',
	33: 'Cannot perform this operation while media data is still playing. Reset the device, or wait until the data is finished playing.',
	34: 'The wave header was not prepared. Use the Prepare function to prepare the header, and then try again.',
	35: 'Cannot open the device without using the WAVE_ALLOWSYNC flag. Use the flag, and then try again.',
};
const MIDIERR_TEXT: Record<number, string> = {
	64: 'The MIDI header was not prepared. Use the Prepare function to prepare the header, and then try again.',
	65: 'Cannot perform this operation while media data is still playing. Reset the device, or wait until the data is finished playing.',
	66: 'A MIDI map was not found. There may be a problem with the driver, or the MIDIMAP.CFG file may be corrupt or missing.',
	67: 'The port is transmitting data to the device. Wait until the data has been transmitted, and then try again.',
	68: 'The current MIDI Mapper setup refers to a MIDI device that is not installed on the system.',
	69: 'The current MIDI setup is damaged. Copy the original MIDIMAP.CFG file to the Windows SYSTEM directory, and then try again.',
	70: 'The MIDI device cannot be opened in the requested mode.',
	71: 'The MIDI callback asked to stop sending further data.',
};

export function mmErrorText(err: number, family: 'wave' | 'midi'): string | null {
	return MMSYSERR_TEXT[err] ?? (family === 'wave' ? WAVERR_TEXT[err] : MIDIERR_TEXT[err]) ?? null;
}

for (const [stem, family] of [
	['waveOutGetErrorText', 'wave'],
	['waveInGetErrorText', 'wave'],
	['midiOutGetErrorText', 'midi'],
	['midiInGetErrorText', 'midi'],
] as const) {
	// (mmrError, pszText, cchText)
	def(WINMM, aw(stem), 3, (c) => {
		const [err, buf, cch] = [c.arg(0), c.arg(1), c.arg(2)];
		if (buf === 0) return c.ret(MMSYSERR_INVALPARAM);
		if (cch === 0) return c.ret(MMSYSERR_NOERROR);
		const text = mmErrorText(err, family);
		if (text === null) return c.ret(MMSYSERR_BADERRNUM);
		c.putStr(buf, text, cch);
		c.ret(MMSYSERR_NOERROR);
	});
}

// ---------------------------------------------------------------------------
// shared caps layout: wMid, wPid, vDriverVersion, szPname[32]; returns the
// offset of the first field after the name

function writeCapsHead(
	c: CoverageCall,
	p: number,
	cb: number,
	wide: boolean,
	mid: number,
	pid: number,
	name: string
): number {
	c.mem.zero(p, cb);
	const nameEnd = 8 + (wide ? 64 : 32);
	if (cb >= 2) c.mem.writeU16(p, mid);
	if (cb >= 4) c.mem.writeU16(p + 2, pid);
	if (cb >= 8) c.mem.writeU32(p + 4, 0x0500);
	if (cb >= nameEnd) c.putStr(p + 8, name, 32, wide);
	return nameEnd;
}

// ---------------------------------------------------------------------------
// waveIn, midiIn, aux: no devices of these kinds exist

def(WINMM, ['waveInGetNumDevs', 'midiInGetNumDevs', 'auxGetNumDevs'], 0, (c) => c.ret(0));

// waveInOpen(phwi, uDeviceID, pwfx, dwCallback, dwInstance, fdwOpen)
def(WINMM, 'waveInOpen', 6, (c) => {
	if (c.arg(0) !== 0) c.mem.writeU32(c.arg(0), 0);
	// the wave mapper exists but has no capture driver to map to
	c.ret(c.arg(1) === DEVICE_MAPPER ? MMSYSERR_NODRIVER : MMSYSERR_BADDEVICEID);
});
def(WINMM, aw('waveInGetDevCaps'), 3, (c) => {
	if (c.arg(1) === 0) return c.ret(MMSYSERR_INVALPARAM);
	c.ret(c.arg(0) === DEVICE_MAPPER ? MMSYSERR_NODRIVER : MMSYSERR_BADDEVICEID);
});
def(WINMM, ['waveInClose', 'waveInStart', 'waveInStop', 'waveInReset'], 1, (c) => c.ret(MMSYSERR_INVALHANDLE));
def(WINMM, ['waveInPrepareHeader', 'waveInUnprepareHeader', 'waveInAddBuffer', 'waveInGetPosition'], 3, (c) =>
	c.ret(MMSYSERR_INVALHANDLE)
);
def(WINMM, 'waveInGetID', 2, (c) => c.ret(c.arg(1) === 0 ? MMSYSERR_INVALPARAM : MMSYSERR_INVALHANDLE));
def(WINMM, 'waveInMessage', 4, (c) => c.ret(MMSYSERR_INVALHANDLE));

// midiInOpen(phmi, uDeviceID, dwCallback, dwInstance, fdwOpen)
def(WINMM, 'midiInOpen', 5, (c) => {
	if (c.arg(0) !== 0) c.mem.writeU32(c.arg(0), 0);
	c.ret(MMSYSERR_BADDEVICEID);
});
def(WINMM, aw('midiInGetDevCaps'), 3, (c) => c.ret(c.arg(1) === 0 ? MMSYSERR_INVALPARAM : MMSYSERR_BADDEVICEID));
def(WINMM, ['midiInClose', 'midiInStart', 'midiInStop', 'midiInReset'], 1, (c) => c.ret(MMSYSERR_INVALHANDLE));
def(WINMM, ['midiInPrepareHeader', 'midiInUnprepareHeader', 'midiInAddBuffer'], 3, (c) => c.ret(MMSYSERR_INVALHANDLE));
def(WINMM, 'midiInGetID', 2, (c) => c.ret(c.arg(1) === 0 ? MMSYSERR_INVALPARAM : MMSYSERR_INVALHANDLE));
def(WINMM, 'midiInMessage', 4, (c) => c.ret(MMSYSERR_INVALHANDLE));

def(WINMM, aw('auxGetDevCaps'), 3, (c) => c.ret(c.arg(1) === 0 ? MMSYSERR_INVALPARAM : MMSYSERR_BADDEVICEID));
def(WINMM, ['auxGetVolume', 'auxSetVolume'], 2, (c) => c.ret(MMSYSERR_BADDEVICEID));
def(WINMM, 'auxOutMessage', 4, (c) => c.ret(MMSYSERR_BADDEVICEID));

// waveOutGetID(hwo, puDeviceID): the handles come from Win32AudioEngine
def(WINMM, 'waveOutGetID', 2, (c) => {
	const [hwo, out] = [c.arg(0), c.arg(1)];
	if (out === 0) return c.ret(MMSYSERR_INVALPARAM);
	const audio = (c.host as unknown as { audio?: { waveOutDevs?: Map<number, unknown> } }).audio;
	const devs = audio?.waveOutDevs;
	if (devs instanceof Map && !devs.has(hwo)) return c.ret(MMSYSERR_INVALHANDLE);
	c.mem.writeU32(out, 0);
	c.ret(MMSYSERR_NOERROR);
});

// ---------------------------------------------------------------------------
// midiOut: one software synth, device 0

interface MidiOut {
	handle: number;
	stream: boolean;
	dcbType: number;
	callback: number;
	instance: number;
	paused: boolean;
	queue: number[];
	draining: boolean;
	timeDiv: number;
	tempo: number;
	ticksDone: number;
	msDone: number;
}

const midiOuts = new Map<number, MidiOut>();
let nextMidiOut = 0x4d4f_0010;
// MIDICAPS_VOLUME | MIDICAPS_LRVOLUME, both channels at full scale until set
let synthVolume = 0xffff_ffff;
const SYNTH_NAME = 'Microsoft GS Wavetable SW Synth';
const MAPPER_NAME = 'Microsoft MIDI Mapper';
// stream buffers completed per call: a callback that queues the next buffer
// from inside MOM_DONE would otherwise keep the call looping forever
const MAX_DRAIN = 64;

def(WINMM, 'midiOutGetNumDevs', 0, (c) => c.ret(1));

// midiOutGetDevCaps(uDeviceID or HMIDIOUT, pmoc, cbmoc)
def(WINMM, aw('midiOutGetDevCaps'), 3, (c) => {
	const [id, p, cb] = [c.arg(0), c.arg(1), c.arg(2)];
	if (p === 0) return c.ret(MMSYSERR_INVALPARAM);
	const mapper = id === DEVICE_MAPPER;
	if (!mapper && id !== 0 && !midiOuts.has(id)) return c.ret(MMSYSERR_BADDEVICEID);
	const off = writeCapsHead(
		c,
		p,
		cb,
		c.wide,
		1, // MM_MICROSOFT
		mapper ? 1 : 27, // MM_MIDI_MAPPER, MM_MSFT_GENERIC_MIDISYNTH
		mapper ? MAPPER_NAME : SYNTH_NAME
	);
	// wTechnology, wVoices, wNotes, wChannelMask, dwSupport
	if (cb >= off + 2) c.mem.writeU16(p + off, mapper ? 5 : 7); // MOD_MAPPER, MOD_SWSYNTH
	if (cb >= off + 4) c.mem.writeU16(p + off + 2, 32);
	if (cb >= off + 6) c.mem.writeU16(p + off + 4, 32);
	if (cb >= off + 8) c.mem.writeU16(p + off + 6, 0xffff);
	if (cb >= off + 12) c.mem.writeU32(p + off + 8, mapper ? 0x8 : 0x1 | 0x2 | 0x8);
	c.ret(MMSYSERR_NOERROR);
});

async function openMidi(
	c: CoverageCall,
	stream: boolean,
	phmo: number,
	devId: number,
	cb: number,
	inst: number,
	flags: number
): Promise<void> {
	if (phmo === 0) return c.ret(MMSYSERR_INVALPARAM);
	c.mem.writeU32(phmo, 0);
	if (devId !== 0 && devId !== DEVICE_MAPPER) return c.ret(MMSYSERR_BADDEVICEID);
	const dcbType = (flags & CALLBACK_TYPEMASK) >>> 16;
	if (
		dcbType !== DCB_NULL &&
		dcbType !== DCB_WINDOW &&
		dcbType !== DCB_TASK &&
		dcbType !== DCB_FUNCTION &&
		dcbType !== DCB_EVENT
	)
		return c.ret(MMSYSERR_INVALFLAG);
	const handle = nextMidiOut;
	nextMidiOut += 4;
	const m: MidiOut = {
		handle,
		stream,
		dcbType,
		callback: cb,
		instance: inst,
		// a stream starts paused until midiStreamRestart
		paused: stream,
		queue: [],
		draining: false,
		timeDiv: 96,
		tempo: 500000,
		ticksDone: 0,
		msDone: 0,
	};
	midiOuts.set(handle, m);
	c.mem.writeU32(phmo, handle);
	await notify(c, dcbType, cb, handle, MM_MOM_OPEN, inst, 0, 0);
	c.ret(MMSYSERR_NOERROR);
}

// midiOutOpen(phmo, uDeviceID, dwCallback, dwInstance, fdwOpen)
def(WINMM, 'midiOutOpen', 5, (c) => openMidi(c, false, c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)));

// midiStreamOpen(phms, puDeviceID, cMidi, dwCallback, dwInstance, fdwOpen)
def(WINMM, 'midiStreamOpen', 6, (c) => {
	const pid = c.arg(1);
	if (pid === 0 || c.arg(2) !== 1) return c.ret(MMSYSERR_INVALPARAM);
	return openMidi(c, true, c.arg(0), c.mem.readU32(pid), c.arg(3), c.arg(4), c.arg(5));
});

async function closeMidi(c: CoverageCall, wantStream: boolean | null): Promise<void> {
	const m = midiOuts.get(c.arg(0));
	if (!m || (wantStream !== null && m.stream !== wantStream)) return c.ret(MMSYSERR_INVALHANDLE);
	if (m.queue.length > 0) {
		if (!m.stream) return c.ret(MIDIERR_STILLPLAYING);
		await completeAll(c, m);
	}
	midiOuts.delete(m.handle);
	await notify(c, m.dcbType, m.callback, m.handle, MM_MOM_CLOSE, m.instance, 0, 0);
	c.ret(MMSYSERR_NOERROR);
}

def(WINMM, 'midiOutClose', 1, (c) => closeMidi(c, null));
def(WINMM, 'midiStreamClose', 1, (c) => closeMidi(c, true));

// header checks shared by prepare, unprepare, long messages and stream output
function headerOk(c: CoverageCall, hdr: number, cb: number): boolean {
	return hdr !== 0 && cb >= MH_OFFSET;
}

def(WINMM, 'midiOutPrepareHeader', 3, (c) => {
	const [h, hdr, cb] = [c.arg(0), c.arg(1), c.arg(2)];
	if (!midiOuts.has(h)) return c.ret(MMSYSERR_INVALHANDLE);
	if (!headerOk(c, hdr, cb)) return c.ret(MMSYSERR_INVALPARAM);
	const f = c.mem.readU32(hdr + MH_FLAGS);
	c.mem.writeU32(hdr + MH_FLAGS, ((f | MHDR_PREPARED) & ~MHDR_INQUEUE) >>> 0);
	c.ret(MMSYSERR_NOERROR);
});

def(WINMM, 'midiOutUnprepareHeader', 3, (c) => {
	const [h, hdr, cb] = [c.arg(0), c.arg(1), c.arg(2)];
	if (!midiOuts.has(h)) return c.ret(MMSYSERR_INVALHANDLE);
	if (!headerOk(c, hdr, cb)) return c.ret(MMSYSERR_INVALPARAM);
	const f = c.mem.readU32(hdr + MH_FLAGS);
	if (f & MHDR_INQUEUE) return c.ret(MIDIERR_STILLPLAYING);
	c.mem.writeU32(hdr + MH_FLAGS, (f & ~MHDR_PREPARED) >>> 0);
	c.ret(MMSYSERR_NOERROR);
});

async function completeHeader(c: CoverageCall, m: MidiOut, hdr: number): Promise<void> {
	const f = c.mem.readU32(hdr + MH_FLAGS);
	c.mem.writeU32(hdr + MH_FLAGS, ((f | MHDR_DONE) & ~MHDR_INQUEUE) >>> 0);
	await notify(c, m.dcbType, m.callback, m.handle, MM_MOM_DONE, m.instance, hdr, 0);
}

def(WINMM, 'midiOutShortMsg', 2, (c) => c.ret(midiOuts.has(c.arg(0)) ? MMSYSERR_NOERROR : MMSYSERR_INVALHANDLE));

def(WINMM, 'midiOutLongMsg', 3, async (c) => {
	const [h, hdr, cb] = [c.arg(0), c.arg(1), c.arg(2)];
	const m = midiOuts.get(h);
	if (!m) return c.ret(MMSYSERR_INVALHANDLE);
	if (!headerOk(c, hdr, cb)) return c.ret(MMSYSERR_INVALPARAM);
	const f = c.mem.readU32(hdr + MH_FLAGS);
	if (!(f & MHDR_PREPARED)) return c.ret(MIDIERR_UNPREPARED);
	if (f & MHDR_INQUEUE) return c.ret(MIDIERR_STILLPLAYING);
	c.mem.writeU32(hdr + MH_FLAGS, (f & ~MHDR_DONE) >>> 0);
	await completeHeader(c, m, hdr);
	c.ret(MMSYSERR_NOERROR);
});

// buffer length in ticks and milliseconds from its MIDIEVENT records
// (dwDeltaTime, dwStreamID, dwEvent[, parms]); tempo events update m.tempo
function measureBuffer(c: CoverageCall, m: MidiOut, hdr: number): void {
	const data = c.mem.readU32(hdr + MH_DATA);
	const len = c.mem.readU32(hdr + MH_RECORDED) || c.mem.readU32(hdr + MH_LENGTH);
	let off = 0;
	while (data !== 0 && off + 12 <= len) {
		const delta = c.mem.readU32(data + off);
		const ev = c.mem.readU32(data + off + 8);
		m.ticksDone += delta;
		if (m.timeDiv & 0x8000) {
			// SMPTE division: frames per second times ticks per frame
			const fps = 256 - ((m.timeDiv >> 8) & 0xff);
			m.msDone += (delta * 1000) / Math.max(1, fps * (m.timeDiv & 0xff));
		} else {
			m.msDone += (delta * m.tempo) / 1000 / Math.max(1, m.timeDiv & 0x7fff);
		}
		if (((ev >>> 24) & 0x7f) === MEVT_TEMPO && !(ev & MEVT_F_LONG)) m.tempo = ev & 0x00ff_ffff || m.tempo;
		off += 12;
		if (ev & MEVT_F_LONG) off += ((ev & 0x00ff_ffff) + 3) & ~3;
	}
}

async function drain(c: CoverageCall, m: MidiOut, all: boolean): Promise<void> {
	if (m.draining) return;
	m.draining = true;
	try {
		let n = 0;
		while (m.queue.length > 0 && (all || (!m.paused && n < MAX_DRAIN))) {
			const hdr = m.queue.shift() as number;
			if (!all) measureBuffer(c, m, hdr);
			await completeHeader(c, m, hdr);
			n++;
		}
	} finally {
		m.draining = false;
	}
}

const completeAll = (c: CoverageCall, m: MidiOut): Promise<void> => drain(c, m, true);

def(WINMM, 'midiStreamOut', 3, async (c) => {
	const [h, hdr, cb] = [c.arg(0), c.arg(1), c.arg(2)];
	const m = midiOuts.get(h);
	if (!m || !m.stream) return c.ret(MMSYSERR_INVALHANDLE);
	if (!headerOk(c, hdr, cb)) return c.ret(MMSYSERR_INVALPARAM);
	const f = c.mem.readU32(hdr + MH_FLAGS);
	if (!(f & MHDR_PREPARED)) return c.ret(MIDIERR_UNPREPARED);
	if (f & MHDR_INQUEUE) return c.ret(MIDIERR_STILLPLAYING);
	c.mem.writeU32(hdr + MH_FLAGS, ((f | MHDR_INQUEUE) & ~MHDR_DONE) >>> 0);
	m.queue.push(hdr);
	await drain(c, m, false);
	c.ret(MMSYSERR_NOERROR);
});

def(WINMM, 'midiStreamRestart', 1, async (c) => {
	const m = midiOuts.get(c.arg(0));
	if (!m || !m.stream) return c.ret(MMSYSERR_INVALHANDLE);
	m.paused = false;
	await drain(c, m, false);
	c.ret(MMSYSERR_NOERROR);
});

def(WINMM, 'midiStreamPause', 1, (c) => {
	const m = midiOuts.get(c.arg(0));
	if (!m || !m.stream) return c.ret(MMSYSERR_INVALHANDLE);
	m.paused = true;
	c.ret(MMSYSERR_NOERROR);
});

// stop returns every queued buffer marked done and rewinds the position
def(WINMM, 'midiStreamStop', 1, async (c) => {
	const m = midiOuts.get(c.arg(0));
	if (!m || !m.stream) return c.ret(MMSYSERR_INVALHANDLE);
	m.paused = true;
	await completeAll(c, m);
	m.ticksDone = 0;
	m.msDone = 0;
	c.ret(MMSYSERR_NOERROR);
});

def(WINMM, 'midiOutReset', 1, async (c) => {
	const m = midiOuts.get(c.arg(0));
	if (!m) return c.ret(MMSYSERR_INVALHANDLE);
	await completeAll(c, m);
	c.ret(MMSYSERR_NOERROR);
});

// midiStreamProperty(hms, lppropdata, dwProperty): MIDIPROPTIMEDIV and
// MIDIPROPTEMPO are both { cbStruct, value }
def(WINMM, 'midiStreamProperty', 3, (c) => {
	const [h, p, prop] = [c.arg(0), c.arg(1), c.arg(2)];
	const m = midiOuts.get(h);
	if (!m || !m.stream) return c.ret(MMSYSERR_INVALHANDLE);
	const get = (prop & MIDIPROP_GET) !== 0;
	const set = (prop & MIDIPROP_SET) !== 0;
	const which = prop & 0x3fff_ffff;
	if (get === set || p === 0 || (which !== MIDIPROP_TIMEDIV && which !== MIDIPROP_TEMPO))
		return c.ret(MMSYSERR_INVALPARAM);
	if (c.mem.readU32(p) < 8) return c.ret(MMSYSERR_INVALPARAM);
	if (get) {
		c.mem.writeU32(p + 4, which === MIDIPROP_TEMPO ? m.tempo : m.timeDiv);
	} else if (which === MIDIPROP_TEMPO) {
		m.tempo = c.mem.readU32(p + 4);
	} else {
		// the time division may only change while the stream is stopped
		if (!m.paused) return c.ret(MMSYSERR_INVALPARAM);
		m.timeDiv = c.mem.readU32(p + 4);
	}
	c.ret(MMSYSERR_NOERROR);
});

// midiStreamPosition(hms, lpmmt, cbmmt): ticks and milliseconds played
def(WINMM, 'midiStreamPosition', 3, (c) => {
	const [h, p, cb] = [c.arg(0), c.arg(1), c.arg(2)];
	const m = midiOuts.get(h);
	if (!m || !m.stream) return c.ret(MMSYSERR_INVALHANDLE);
	if (p === 0 || cb < 8) return c.ret(MMSYSERR_INVALPARAM);
	const type = c.mem.readU32(p) === TIME_TICKS ? TIME_TICKS : TIME_MS;
	c.mem.writeU32(p, type);
	c.mem.writeU32(p + 4, type === TIME_TICKS ? m.ticksDone >>> 0 : Math.floor(m.msDone) >>> 0);
	c.ret(MMSYSERR_NOERROR);
});

// volume is per device: a device ID or an open handle both reach the synth
const midiTarget = (h: number): boolean => h === 0 || h === DEVICE_MAPPER || midiOuts.has(h);

def(WINMM, 'midiOutGetVolume', 2, (c) => {
	const [h, p] = [c.arg(0), c.arg(1)];
	if (p === 0) return c.ret(MMSYSERR_INVALPARAM);
	if (!midiTarget(h)) return c.ret(MMSYSERR_INVALHANDLE);
	c.mem.writeU32(p, synthVolume);
	c.ret(MMSYSERR_NOERROR);
});

def(WINMM, 'midiOutSetVolume', 2, (c) => {
	if (!midiTarget(c.arg(0))) return c.ret(MMSYSERR_INVALHANDLE);
	synthVolume = c.arg(1);
	c.ret(MMSYSERR_NOERROR);
});

def(WINMM, 'midiOutGetID', 2, (c) => {
	const [h, p] = [c.arg(0), c.arg(1)];
	if (p === 0) return c.ret(MMSYSERR_INVALPARAM);
	if (!midiOuts.has(h)) return c.ret(MMSYSERR_INVALHANDLE);
	c.mem.writeU32(p, 0);
	c.ret(MMSYSERR_NOERROR);
});

// the synth has no driver-specific messages and no patch cache
def(WINMM, 'midiOutMessage', 4, (c) => c.ret(midiTarget(c.arg(0)) ? MMSYSERR_NOTSUPPORTED : MMSYSERR_INVALHANDLE));
def(WINMM, ['midiOutCachePatches', 'midiOutCacheDrumPatches'], 4, (c) =>
	c.ret(midiOuts.has(c.arg(0)) ? MMSYSERR_NOTSUPPORTED : MMSYSERR_INVALHANDLE)
);

// ---------------------------------------------------------------------------
// joysticks: 16 ports, nothing plugged in

const JOY_PORTS = 16;
def(WINMM, 'joyGetNumDevs', 0, (c) => c.ret(JOY_PORTS));
def(WINMM, aw('joyGetDevCaps'), 3, (c) => {
	const [id, p] = [c.arg(0), c.arg(1)];
	if (p === 0 || (id >= JOY_PORTS && id !== DEVICE_MAPPER)) return c.ret(JOYERR_PARMS);
	c.ret(JOYERR_UNPLUGGED);
});
def(WINMM, ['joyGetPos', 'joyGetPosEx'], 2, (c) => {
	const [id, p] = [c.arg(0), c.arg(1)];
	if (p === 0 || id >= JOY_PORTS) return c.ret(JOYERR_PARMS);
	c.ret(JOYERR_UNPLUGGED);
});
def(WINMM, 'joyConfigChanged', 1, (c) => c.ret(JOYERR_NOERROR));

// ---------------------------------------------------------------------------
// mmio writes. mmioOpen in audio.ts never hands out a handle, so every HMMIO a
// caller holds here is invalid: mmioWrite fails with -1 and mmioCreateChunk
// with MMIOERR_CANNOTWRITE for a null one, MMSYSERR_INVALHANDLE otherwise.

def(WINMM, 'mmioWrite', 3, (c) => c.ret(0xffff_ffff));
def(WINMM, 'mmioCreateChunk', 3, (c) => c.ret(c.arg(1) === 0 ? MMIOERR_CANNOTWRITE : MMSYSERR_INVALHANDLE));

// ---------------------------------------------------------------------------
// installable drivers

interface Driver {
	handle: number;
	module: number;
	proc: number;
	id: number;
}

const drivers = new Map<number, Driver>();
let nextDriver = 0x4452_0010;
const DRV_LOAD = 1;
const DRV_ENABLE = 2;
const DRV_OPEN = 3;
const DRV_CLOSE = 4;
const DRV_DISABLE = 5;
const DRV_FREE = 6;
const DRV_INSTALL = 9;
const DRV_REMOVE = 10;
const HKEY_LOCAL_MACHINE = 0x8000_0002;
const KEY_READ = 0x2_0019;

async function regString(c: CoverageCall, subkey: string, value: string): Promise<string | null> {
	const buf = c.scratch(1024);
	const key = c.allocStr(subkey, true);
	const name = c.allocStr(value, true);
	try {
		const r = await c.callHle('advapi32.dll', 'RegOpenKeyExW', [HKEY_LOCAL_MACHINE, key, 0, KEY_READ, buf]);
		if (r !== 0) return null;
		const hkey = c.mem.readU32(buf);
		c.mem.writeU32(buf + 4, 1000);
		const q = await c.callHle('advapi32.dll', 'RegQueryValueExW', [hkey, name, 0, 0, buf + 8, buf + 4]);
		await c.callHle('advapi32.dll', 'RegCloseKey', [hkey]);
		return q === 0 ? c.mem.readWString(buf + 8, 500) : null;
	} finally {
		c.mem.heapFree(name);
		c.mem.heapFree(key);
		c.mem.heapFree(buf);
	}
}

async function driverFileExists(c: CoverageCall, file: string): Promise<boolean> {
	if (/^[a-zA-Z]:\\|^\\\\/.test(file)) return c.exists(file);
	const windir = c.host.env.get('WINDIR') ?? c.host.env.get('windir') ?? 'C:\\Windows';
	for (const dir of [`${windir}\\System32`, windir, c.host.currentDir || 'C:\\']) {
		if (await c.exists(`${dir.replace(/\\$/, '')}\\${file}`)) return true;
	}
	return false;
}

function callDriverProc(c: CoverageCall, d: Driver, msg: number, p1: number, p2: number): Promise<number> {
	return c.callGuest(d.proc, [d.id, d.handle, msg, p1, p2]);
}

// OpenDriver(szDriverName, szSectionName, lParam2): the name is a value under
// the section (Drivers32 by default) or a module file name
def(WINMM, 'OpenDriver', 3, async (c) => {
	const name = c.argStr(0, true);
	const section = c.argStr(1, true) || 'Drivers32';
	if (name === '') return c.ret(0);
	let file = await regString(c, `Software\\Microsoft\\Windows NT\\CurrentVersion\\${section}`, name);
	if (file === null && /\.(dll|drv|acm)$/i.test(name)) file = name;
	if (file === null || file === '') return c.ret(0);
	// LoadLibrary hands out stand-in modules for names it cannot find, and a
	// stand-in DriverProc has no code to run
	if (!(await driverFileExists(c, file))) return c.ret(0);
	const pFile = c.allocStr(file, true);
	const module = await c.callHle('kernel32.dll', 'LoadLibraryW', [pFile]);
	c.mem.heapFree(pFile);
	if (module === 0) return c.ret(0);
	const pProc = c.allocStr('DriverProc', false);
	const proc = await c.callHle('kernel32.dll', 'GetProcAddress', [module, pProc]);
	c.mem.heapFree(pProc);
	if (proc === 0 || c.mem.isHleThunk(proc)) {
		await c.callHle('kernel32.dll', 'FreeLibrary', [module]);
		return c.ret(0);
	}
	const d: Driver = { handle: nextDriver, module, proc, id: 0 };
	nextDriver += 4;
	const firstOfModule = ![...drivers.values()].some((o) => o.module === module);
	if (firstOfModule) {
		if ((await callDriverProc(c, d, DRV_LOAD, 0, 0)) === 0) {
			await c.callHle('kernel32.dll', 'FreeLibrary', [module]);
			return c.ret(0);
		}
		await callDriverProc(c, d, DRV_ENABLE, 0, 0);
	}
	const id = await callDriverProc(c, d, DRV_OPEN, c.arg(1), c.arg(2));
	if (id === 0) {
		if (firstOfModule) {
			await callDriverProc(c, d, DRV_DISABLE, 0, 0);
			await callDriverProc(c, d, DRV_FREE, 0, 0);
		}
		await c.callHle('kernel32.dll', 'FreeLibrary', [module]);
		return c.ret(0);
	}
	d.id = id;
	drivers.set(d.handle, d);
	c.ret(d.handle);
});

// CloseDriver(hDriver, lParam1, lParam2)
def(WINMM, 'CloseDriver', 3, async (c) => {
	const d = drivers.get(c.arg(0));
	if (!d) return c.ret(0);
	const r = await callDriverProc(c, d, DRV_CLOSE, c.arg(1), c.arg(2));
	drivers.delete(d.handle);
	if (![...drivers.values()].some((o) => o.module === d.module)) {
		await callDriverProc(c, d, DRV_DISABLE, 0, 0);
		await callDriverProc(c, d, DRV_FREE, 0, 0);
	}
	await c.callHle('kernel32.dll', 'FreeLibrary', [d.module]);
	c.ret(r);
});

// SendDriverMessage(hDriver, uMsg, lParam1, lParam2)
def(WINMM, 'SendDriverMessage', 4, async (c) => {
	const d = drivers.get(c.arg(0));
	if (!d) return c.ret(0);
	c.ret(await callDriverProc(c, d, c.arg(1), c.arg(2), c.arg(3)));
});

def(WINMM, ['DrvGetModuleHandle', 'GetDriverModuleHandle'], 1, (c) => c.ret(drivers.get(c.arg(0))?.module ?? 0));

// DefDriverProc(dwDriverId, hDriver, uMsg, lParam1, lParam2)
def(WINMM, 'DefDriverProc', 5, (c) => {
	switch (c.arg(2)) {
		case DRV_LOAD:
		case DRV_FREE:
		case DRV_ENABLE:
		case DRV_DISABLE:
		case DRV_INSTALL:
		case DRV_REMOVE:
			return c.ret(1);
		default:
			return c.ret(0);
	}
});
