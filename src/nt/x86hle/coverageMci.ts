// winmm MCI command interface (mciSendCommandA/W) for 32- and 64-bit callers: the installed
// device list, opening devices by type or by file, device capabilities, product names,
// time formats, status and the MM_MCINOTIFY notification. Wave files play through
// the audio engine; the other devices open and answer queries but make no sound.
//
// The installed devices are the values under Windows NT\CurrentVersion\MCI32 on NT eras
// and the [mci] section of system.ini (then the drivers registered under MediaResources\mci)
// on Windows 9x; when the prefix has none of them (no registry hives loaded), the set a fresh
// install of the era lists is used. Media Player builds its Device menu from MCI_SYSINFO and
// closes with "There are no MCI device drivers installed" when the count is 0. Nothing here
// calls another export through callHle, so the pack runs for x64 callers too.

import { CoverageCall, defBoth } from './apiCoverageCore';
import { listKeys, readValue } from './coverageProfile';

const WINMM = 'winmm.dll';

const MCIERR_BASE = 256;
const MCIERR_INVALID_DEVICE_ID = MCIERR_BASE + 1;
const MCIERR_UNRECOGNIZED_COMMAND = MCIERR_BASE + 5;
const MCIERR_INVALID_DEVICE_NAME = MCIERR_BASE + 7;
const MCIERR_PARAM_OVERFLOW = MCIERR_BASE + 12;
const MCIERR_MISSING_PARAMETER = MCIERR_BASE + 17;
const MCIERR_UNSUPPORTED_FUNCTION = MCIERR_BASE + 18;
const MCIERR_FILE_NOT_FOUND = MCIERR_BASE + 19;
const MCIERR_EXTENSION_NOT_FOUND = MCIERR_BASE + 25;
const MCIERR_OUTOFRANGE = MCIERR_BASE + 26;
const MCIERR_DUPLICATE_ALIAS = MCIERR_BASE + 33;
const MCIERR_BAD_TIME_FORMAT = MCIERR_BASE + 37;
const MCIERR_NULL_PARAMETER_BLOCK = MCIERR_BASE + 41;
const MCIERR_DEVICE_NOT_INSTALLED = MCIERR_BASE + 50;

const MCI_OPEN = 0x803;
const MCI_CLOSE = 0x804;
const MCI_PLAY = 0x806;
const MCI_SEEK = 0x807;
const MCI_STOP = 0x808;
const MCI_PAUSE = 0x809;
const MCI_INFO = 0x80a;
const MCI_GETDEVCAPS = 0x80b;
const MCI_SET = 0x80d;
const MCI_SYSINFO = 0x810;
const MCI_BREAK = 0x811;
const MCI_STATUS = 0x814;
const MCI_RESUME = 0x855;

const MCI_ALL_DEVICE_ID = 0xffff_ffff;
const MCI_NOTIFY = 0x1;
const MCI_TO = 0x8;
const MCI_OPEN_ELEMENT = 0x200;
const MCI_OPEN_ALIAS = 0x400;
const MCI_OPEN_TYPE_ID = 0x1000;
const MCI_OPEN_TYPE = 0x2000;
const MCI_SYSINFO_QUANTITY = 0x100;
const MCI_SYSINFO_OPEN = 0x200;
const MCI_SYSINFO_NAME = 0x400;
const MCI_SYSINFO_INSTALLNAME = 0x800;
const MCI_INFO_PRODUCT = 0x100;
const MCI_INFO_FILE = 0x200;
const MCI_GETDEVCAPS_ITEM = 0x100;
const MCI_STATUS_ITEM = 0x100;
const MCI_SET_TIME_FORMAT = 0x400;

const MCI_MODE_STOP = 525;
const MCI_MODE_PLAY = 526;
const MCI_MODE_PAUSE = 529;
const MCI_MODE_OPEN = 530;
const MCI_FORMAT_MILLISECONDS = 0;
const MM_MCINOTIFY = 0x3b9;
const MCI_NOTIFY_SUCCESSFUL = 1;
const MCI_NOTIFY_ABORTED = 4;


interface DeviceKind {
	devType: number;
	product: string;
	compound: boolean;
	files: boolean;
	record: boolean;
	video: boolean;
	eject: boolean;
	formats: number[];
}

// capabilities and MCI_INFO_PRODUCT strings of the stock drivers (mciwave, mciseq, mcicda,
// mciavi); a device without an entry opens with the "other" profile and no product name
const KINDS: Record<string, DeviceKind> = {
	waveaudio: { devType: 522, product: 'Sound', compound: true, files: true, record: true, video: false, eject: false, formats: [0, 8, 9] },
	sequencer: { devType: 523, product: 'MIDI Sequencer', compound: true, files: true, record: false, video: false, eject: false, formats: [0, 4, 5, 6, 7, 0x4001] },
	cdaudio: { devType: 516, product: 'CD Audio', compound: false, files: false, record: false, video: false, eject: true, formats: [0, 2, 10] },
	avivideo: { devType: 520, product: 'Video for Windows', compound: true, files: true, record: false, video: true, eject: false, formats: [0, 3] },
};
const OTHER: DeviceKind = { devType: 521, product: '', compound: true, files: true, record: false, video: false, eject: false, formats: [0] };

// what a fresh install lists, for prefixes without registry hives or system.ini
function defaultDevices(profile: string): string[] {
	if (profile === 'win95' || profile === 'win98' || profile === 'winme') return ['WaveAudio', 'Sequencer', 'CDAudio', 'AVIVideo'];
	if (profile === 'winnt31') return ['WaveAudio', 'Sequencer', 'CDAudio'];
	if (profile === 'winnt351' || profile === 'winnt4') return ['AVIVideo', 'CDAudio', 'Sequencer', 'WaveAudio'];
	return ['AVIVideo', 'CDAudio', 'MPEGVideo', 'Sequencer', 'WaveAudio'];
}

interface OpenDevice {
	id: number;
	type: string;
	alias: string;
	element: string;
	timeFormat: number;
	lengthMs: number;
	positionMs: number;
	mode: number;
	playStarted: number;
	notifyHwnd: number;
	bytes: Uint8Array | null;
}


// per process (one Win32HleSubsystem each), so two programs never share device ids
interface MciState {
	installed: string[] | null;
	open: Map<number, OpenDevice>;
	nextId: number;
}
const states = new WeakMap<object, MciState>();
function stateOf(c: CoverageCall): MciState {
	let st = states.get(c.host);
	if (!st) {
		st = { installed: null, open: new Map(), nextId: 1 };
		states.set(c.host, st);
	}
	return st;
}

async function installedDevices(c: CoverageCall): Promise<string[]> {
	const st = stateOf(c);
	if (st.installed) return st.installed;
	const reg = c.host.kernel.registry;
	const profile = c.host.compatProfile;
	const nineX = profile === 'win95' || profile === 'win98' || profile === 'winme';
	let found: string[] = [];
	if (!nineX) found = (reg.enumValues('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\MCI32') ?? []).map((v) => v.name).filter(Boolean);
	if (found.length === 0) found = (await listKeys(c, 'system.ini', 'mci')).map((e) => e.name).filter(Boolean);
	// the drivers Windows 9x registered under MediaResources\mci
	if (found.length === 0 && nineX) found = reg.enumSubKeys('HKLM\\System\\CurrentControlSet\\Control\\MediaResources\\mci') ?? [];
	st.installed = found.length > 0 ? found : defaultDevices(profile);
	return st.installed;
}

const kindOf = (type: string): DeviceKind => KINDS[type.toLowerCase()] ?? OTHER;

// the device of a file: its extension under [MCI Extensions] in win.ini, then the stock map
async function deviceForFile(c: CoverageCall, path: string): Promise<string | null> {
	const ext = /\.([^.\\/]+)$/.exec(path)?.[1]?.toLowerCase();
	if (!ext) return null;
	const fromIni = await readValue(c, 'win.ini', 'MCI Extensions', ext);
	if (fromIni) return fromIni;
	const stock: Record<string, string> = { wav: 'waveaudio', mid: 'sequencer', rmi: 'sequencer', midi: 'sequencer', avi: 'avivideo', cda: 'cdaudio' };
	return stock[ext] ?? null;
}

async function readFile(c: CoverageCall, winPath: string): Promise<Uint8Array | null> {
	try {
		return await c.host.kernel.fs.readFileBytes(c.winToPosix(c.fullPath(winPath)));
	} catch {
		return null;
	}
}

// RIFF WAVE length in milliseconds from the fmt and data chunks
function waveLengthMs(bytes: Uint8Array): number {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.byteLength < 12 || dv.getUint32(0, false) !== 0x5249_4646 || dv.getUint32(8, false) !== 0x5741_5645) return 0;
	let avg = 0;
	let off = 12;
	while (off + 8 <= bytes.byteLength) {
		const id = dv.getUint32(off, false);
		const size = dv.getUint32(off + 4, true);
		if (id === 0x666d_7420 && off + 16 <= bytes.byteLength) avg = dv.getUint32(off + 16, true);
		if (id === 0x6461_7461) return avg > 0 ? Math.round((Math.min(size, bytes.byteLength - off - 8) * 1000) / avg) : 0;
		off += 8 + size + (size & 1);
	}
	return 0;
}

function lookup(c: CoverageCall, id: number): OpenDevice | undefined {
	return stateOf(c).open.get(id >>> 0);
}

function postNotify(c: CoverageCall, hwnd: number, status: number, id: number): void {
	if (hwnd === 0) return;
	const host = c.host as unknown as { postMessage?: (m: { hwnd: number; message: number; wParam: number; lParam: number; time: number; ptX: number; ptY: number }) => void };
	host.postMessage?.({ hwnd, message: MM_MCINOTIFY, wParam: status, lParam: id, time: 0, ptX: 0, ptY: 0 });
}

// the position a playing device has reached
function position(d: OpenDevice): number {
	if (d.mode !== MCI_MODE_PLAY) return d.positionMs;
	const at = d.positionMs + (Date.now() - d.playStarted);
	if (d.lengthMs > 0 && at >= d.lengthMs) {
		d.mode = MCI_MODE_STOP;
		d.positionMs = d.lengthMs;
	}
	return Math.min(at, d.lengthMs || at);
}


async function sendCommand(c: CoverageCall, idArg: number, msg: number, flags: number, p: number): Promise<number> {
	const st = stateOf(c);
	const open = st.open;
	// the parameter blocks start with a DWORD_PTR callback and hold pointers, so x64 callers
	// have the later fields at other offsets; w is the pointer width
	const w = c.x64 ? 8 : 4;
	const callback = p !== 0 ? c.mem.readU32(p) & 0xffff : 0;
	const done = (id: number): number => {
		if ((flags & MCI_NOTIFY) !== 0) postNotify(c, callback, MCI_NOTIFY_SUCCESSFUL, id);
		return 0;
	};
	switch (msg) {
		case MCI_SYSINFO: {
			if (p === 0) return MCIERR_NULL_PARAMETER_BLOCK;
			const lpReturn = c.mem.readU32(p + w);
			const retSize = c.mem.readU32(p + 2 * w);
			const number = c.mem.readU32(p + 2 * w + 4);
			const wantType = c.mem.readU32(p + 2 * w + 8);
			const installed = await installedDevices(c);
			const list =
				(flags & MCI_SYSINFO_OPEN) !== 0
					? [...open.values()].filter((d) => wantType === MCI_ALL_DEVICE_ID || kindOf(d.type).devType === wantType).map((d) => d.alias)
					: installed.filter((n) => wantType === MCI_ALL_DEVICE_ID || kindOf(n).devType === wantType);
			if ((flags & MCI_SYSINFO_QUANTITY) !== 0) {
				if (lpReturn === 0) return MCIERR_PARAM_OVERFLOW;
				c.mem.writeU32(lpReturn, list.length);
				return done(0);
			}
			if ((flags & MCI_SYSINFO_NAME) !== 0) {
				if (number < 1 || number > list.length) return MCIERR_OUTOFRANGE;
				const name = list[number - 1];
				if (lpReturn === 0 || retSize <= name.length) return MCIERR_PARAM_OVERFLOW;
				c.putStr(lpReturn, name, retSize);
				return done(0);
			}
			if ((flags & MCI_SYSINFO_INSTALLNAME) !== 0) {
				const d = lookup(c, idArg);
				if (!d) return MCIERR_INVALID_DEVICE_ID;
				if (lpReturn === 0 || retSize <= d.type.length) return MCIERR_PARAM_OVERFLOW;
				c.putStr(lpReturn, d.type, retSize);
				return done(0);
			}
			return MCIERR_MISSING_PARAMETER;
		}
		case MCI_OPEN: {
			if (p === 0) return MCIERR_NULL_PARAMETER_BLOCK;
			const pType = c.mem.readU32(p + 2 * w);
			const pElement = c.mem.readU32(p + 3 * w);
			const pAlias = c.mem.readU32(p + 4 * w);
			const installed = await installedDevices(c);
			let element = (flags & MCI_OPEN_ELEMENT) !== 0 && pElement !== 0 ? c.str(pElement) : '';
			let type = '';
			if ((flags & MCI_OPEN_TYPE) !== 0) {
				if ((flags & MCI_OPEN_TYPE_ID) !== 0) {
					const devType = pType & 0xffff;
					type = installed.find((n) => kindOf(n).devType === devType) ?? '';
				} else if (pType !== 0) {
					type = c.str(pType);
					// "waveaudio!file.wav" names the device and the element together
					const bang = type.indexOf('!');
					if (bang > 0) {
						element = type.slice(bang + 1);
						type = type.slice(0, bang);
					}
				}
			} else if (element) {
				type = (await deviceForFile(c, element)) ?? '';
				if (!type) return MCIERR_EXTENSION_NOT_FOUND;
			}
			if (!type) return MCIERR_INVALID_DEVICE_NAME;
			const installedName = installed.find((n) => n.toLowerCase() === type.toLowerCase());
			if (!installedName) return MCIERR_DEVICE_NOT_INSTALLED;
			const alias = (flags & MCI_OPEN_ALIAS) !== 0 && pAlias !== 0 ? c.str(pAlias) : element || installedName;
			if ([...open.values()].some((d) => d.alias.toLowerCase() === alias.toLowerCase())) return MCIERR_DUPLICATE_ALIAS;
			let lengthMs = 0;
			let bytes: Uint8Array | null = null;
			if (element) {
				bytes = await readFile(c, element);
				if (!bytes) return MCIERR_FILE_NOT_FOUND;
				if (kindOf(installedName) === KINDS.waveaudio) lengthMs = waveLengthMs(bytes);
				element = c.fullPath(element);
			}
			const id = st.nextId++;
			open.set(id, { id, type: installedName, alias, element, timeFormat: MCI_FORMAT_MILLISECONDS, lengthMs, positionMs: 0, mode: MCI_MODE_STOP, playStarted: 0, notifyHwnd: 0, bytes });
			c.mem.writeU32(p + w, id);
			return done(id);
		}
		case MCI_CLOSE: {
			const ids = idArg === MCI_ALL_DEVICE_ID ? [...open.keys()] : [idArg >>> 0];
			for (const id of ids) {
				const d = open.get(id);
				if (!d) return MCIERR_INVALID_DEVICE_ID;
								if (d.notifyHwnd !== 0) postNotify(c, d.notifyHwnd, MCI_NOTIFY_ABORTED, d.id);
				open.delete(id);
			}
			return done(idArg);
		}
	}
	const d = lookup(c, idArg);
	if (!d) return MCIERR_INVALID_DEVICE_ID;
	const kind = kindOf(d.type);
	switch (msg) {
		case MCI_GETDEVCAPS: {
			if (p === 0) return MCIERR_NULL_PARAMETER_BLOCK;
			if ((flags & MCI_GETDEVCAPS_ITEM) === 0) return MCIERR_MISSING_PARAMETER;
			const item = c.mem.readU32(p + w + 4);
			const caps: Record<number, number> = {
				1: kind.record ? 1 : 0,
				2: 1,
				3: kind.video ? 1 : 0,
				4: kind.devType,
				5: kind.files ? 1 : 0,
				6: kind.compound ? 1 : 0,
				7: kind.eject ? 1 : 0,
				8: 1,
				9: kind.record ? 1 : 0,
			};
			if (caps[item] === undefined) return MCIERR_UNSUPPORTED_FUNCTION;
			c.mem.writeU32(p + w, caps[item]);
			return done(d.id);
		}
		case MCI_INFO: {
			if (p === 0) return MCIERR_NULL_PARAMETER_BLOCK;
			const lpReturn = c.mem.readU32(p + w);
			const retSize = c.mem.readU32(p + 2 * w);
			let text: string | null = null;
			if ((flags & MCI_INFO_PRODUCT) !== 0) text = kind.product || null;
			else if ((flags & MCI_INFO_FILE) !== 0) text = kind.files ? d.element : null;
			if (text === null) return MCIERR_UNSUPPORTED_FUNCTION;
			if (lpReturn === 0 || retSize <= text.length) return MCIERR_PARAM_OVERFLOW;
			c.putStr(lpReturn, text, retSize);
			return done(d.id);
		}
		case MCI_SET: {
			if (p !== 0 && (flags & MCI_SET_TIME_FORMAT) !== 0) {
				const fmt = c.mem.readU32(p + w);
				if (!kind.formats.includes(fmt)) return MCIERR_BAD_TIME_FORMAT;
				d.timeFormat = fmt;
			}
			return done(d.id);
		}
		case MCI_STATUS: {
			if (p === 0) return MCIERR_NULL_PARAMETER_BLOCK;
			if ((flags & MCI_STATUS_ITEM) === 0) return MCIERR_MISSING_PARAMETER;
			const item = c.mem.readU32(p + 2 * w);
			const hasMedia = kind.files ? d.element !== '' : false;
			let value: number;
			switch (item) {
				case 1: value = d.lengthMs; break; // MCI_STATUS_LENGTH
				case 2: value = position(d); break; // MCI_STATUS_POSITION
				case 3: value = kind === KINDS.cdaudio ? 0 : 1; break; // MCI_STATUS_NUMBER_OF_TRACKS
				case 4: value = kind === KINDS.cdaudio ? MCI_MODE_OPEN : (position(d), d.mode); break; // MCI_STATUS_MODE
				case 5: value = hasMedia ? 1 : 0; break; // MCI_STATUS_MEDIA_PRESENT
				case 6: value = d.timeFormat; break; // MCI_STATUS_TIME_FORMAT
				case 7: value = 1; break; // MCI_STATUS_READY
				case 8: value = 1; break; // MCI_STATUS_CURRENT_TRACK
				default: return MCIERR_UNSUPPORTED_FUNCTION;
			}
			c.mem.writeU32(p + w, value >>> 0);
			if (w === 8) c.mem.writeU32(p + 12, 0);
			return done(d.id);
		}
		case MCI_PLAY: {
			if (kind.files && !d.element) return MCIERR_UNSUPPORTED_FUNCTION;
			if (kind === KINDS.waveaudio && d.bytes) {
				const audio = (c.host as unknown as { audio?: { playWaveBytes(bytes: Uint8Array): boolean } }).audio;
				audio?.playWaveBytes(d.bytes);
			}
			d.positionMs = position(d) >= d.lengthMs ? 0 : position(d);
			d.mode = MCI_MODE_PLAY;
			d.playStarted = Date.now();
			if ((flags & MCI_NOTIFY) !== 0 && callback !== 0) {
				// MM_MCINOTIFY arrives when the media ends, as from the real drivers
				d.notifyHwnd = callback;
				const remaining = Math.max(0, d.lengthMs - d.positionMs);
				setTimeout(() => {
					if (open.get(d.id) === d && d.notifyHwnd === callback && position(d) >= d.lengthMs) {
						d.notifyHwnd = 0;
						postNotify(c, callback, MCI_NOTIFY_SUCCESSFUL, d.id);
					}
				}, remaining);
			}
			return 0;
		}
		case MCI_STOP:
		case MCI_PAUSE: {
			d.positionMs = position(d);
						d.mode = msg === MCI_PAUSE ? MCI_MODE_PAUSE : MCI_MODE_STOP;
			if (d.notifyHwnd !== 0) postNotify(c, d.notifyHwnd, MCI_NOTIFY_ABORTED, d.id);
			d.notifyHwnd = 0;
			return done(d.id);
		}
		case MCI_RESUME:
			if (d.mode === MCI_MODE_PAUSE) {
				d.mode = MCI_MODE_PLAY;
				d.playStarted = Date.now();
			}
			return done(d.id);
		case MCI_SEEK: {
						const to = p !== 0 && (flags & MCI_TO) !== 0 ? c.mem.readU32(p + w) : (flags & 0x100) !== 0 ? 0 : d.lengthMs;
			if (d.lengthMs > 0 && to > d.lengthMs) return MCIERR_OUTOFRANGE;
			d.positionMs = to;
			d.mode = MCI_MODE_STOP;
			return done(d.id);
		}
		case MCI_BREAK:
			return done(d.id);
	}
	return msg >= 0x800 && msg < 0x900 ? MCIERR_UNSUPPORTED_FUNCTION : MCIERR_UNRECOGNIZED_COMMAND;
}

// mciSendCommand(IDDevice, uMsg, fdwCommand, dwParam)
defBoth(WINMM, ['mciSendCommandA', 'mciSendCommandW'], 4, async (c) => {
	c.ret(await sendCommand(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3)));
});

// mciGetDeviceID(pszDevice): the open device with that alias, 0 when none
defBoth(WINMM, ['mciGetDeviceIDA', 'mciGetDeviceIDW'], 1, (c) => {
	const name = c.argStr(0).toLowerCase();
	if (name === 'all') return c.ret(MCI_ALL_DEVICE_ID);
	c.ret([...stateOf(c).open.values()].find((d) => d.alias.toLowerCase() === name)?.id ?? 0);
});
