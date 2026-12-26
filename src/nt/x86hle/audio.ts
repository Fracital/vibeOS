// Win32 Multimedia (winmm.dll), DirectSound (dsound.dll), MMCSS (avrt.dll),
// and WASAPI (mmdevapi.dll) HLE audio subsystem.
// Parses RIFF/WAVE PCM (8-bit unsigned & 16-bit signed, mono/stereo), implements
// PlaySoundA/W, waveOut*, timeGetTime, DirectSound8 COM vtables, Avrt thread priority,
// and WASAPI IMMDeviceEnumerator/IMMDevice/IAudioClient/IAudioRenderClient COM vtables,
// emitting typed Float32Array PCM events for WebAudio.

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';
import type { HleImportRegistry } from './peLoader';

export type OnAudioPlayCallback = (pcm: Float32Array, sampleRate: number, channels: number) => void;
export type OnAudioStopCallback = () => void;

export interface ParsedWavePcm {
	pcm: Float32Array;
	sampleRate: number;
	channels: number;
	bitsPerSample: number;
}

export interface AudioResourceResolver {
	findWaveResource?: (hModule: number, name: number | string) => Uint8Array | null;
	readWaveFile?: (path: string) => Promise<Uint8Array | null>;
}

// PlaySound flags
export const SND_SYNC = 0x0000;
export const SND_ASYNC = 0x0001;
export const SND_NODEFAULT = 0x0002;
export const SND_MEMORY = 0x0004;
export const SND_LOOP = 0x0008;
export const SND_NOSTOP = 0x0010;
export const SND_PURGE = 0x0040;
export const SND_ALIAS = 0x0001_0000;
export const SND_FILENAME = 0x0002_0000;
export const SND_RESOURCE = 0x0004_0004;

// WAVEHDR flags
const WHDR_DONE = 0x0000_0001;
const WHDR_PREPARED = 0x0000_0002;

// DirectSound / COM return codes
const DS_OK = 0;
const S_OK = 0;
const E_NOTIMPL = 0x8000_4001;
const E_NOINTERFACE = 0x8000_4002;
const E_POINTER = 0x8000_4003;
const DSERR_INVALIDPARAM = 0x8007_0057;
const DSERR_GENERIC = 0x8000_4005;
const DSERR_OBJECTNOTFOUND = 0x8878_0078;

// MMTIME wType constants
const TIME_MS = 0x0001;
const TIME_SAMPLES = 0x0002;
const TIME_BYTES = 0x0004;

// timeSetEvent fuEvent flags
export const TIME_ONESHOT = 0x0000;
export const TIME_PERIODIC = 0x0001;
export const TIME_CALLBACK_FUNCTION = 0x0000;
export const TIME_CALLBACK_EVENT_SET = 0x0010;
export const TIME_CALLBACK_EVENT_PULSE = 0x0020;
const TIME_CALLBACK_TYPEMASK = 0x0030;
const TIMERR_NOERROR = 0;

export interface MultimediaTimerEntry {
	id: number;
	delayMs: number;
	resolutionMs: number;
	callback: number;
	user: number;
	flags: number;
	periodic: boolean;
	callbackType: number;
	nextFireMs: number;
	firing: boolean;
}

// WASAPI constants and GUIDs (canonical lowercase strings for ole32 CoCreateInstance)
export const CLSID_MMDeviceEnumerator = 'bcde0395-e52f-467c-8e3d-c4579291692e';
export const IID_IMMDeviceEnumerator = 'a95664d2-9614-4f35-a746-de8db63617e6';
export const IID_IMMDevice = 'd666063f-1587-4e43-81f1-b948e807363f';
export const IID_IAudioClient = '1cb9ad4c-dbfa-4c32-b178-c2f568a703b2';
export const IID_IAudioRenderClient = 'f294acfc-3146-4483-a7bf-addca7c260e2';

const AUDCLNT_BUFFERFLAGS_SILENT = 0x2;
const WAVE_FORMAT_PCM = 1;
const WAVE_FORMAT_IEEE_FLOAT = 3;
const WAVE_FORMAT_EXTENSIBLE = 0xfffe;
const WAVE_FORMAT_QUERY = 0x0001;
const WAVE_MAPPER = 0xffff_ffff;
const ALL_WAVE_FORMATS = 0x000f_ffff;
const WAVECAPS_VOLUME = 0x0004;
const WAVECAPS_LRVOLUME = 0x0008;
const MMSYSERR_NOERROR = 0;
const MMSYSERR_BADDEVICEID = 2;
const MMSYSERR_INVALHANDLE = 5;
const MMSYSERR_INVALPARAM = 11;
const WAVERR_BADFORMAT = 32;

interface WaveOutDevice {
	handle: number;
	channels: number;
	sampleRate: number;
	bitsPerSample: number;
	volume: number;
	paused: boolean;
	bytesWritten: number;
	dwCallback: number;
	dwInstance: number;
	fdwOpen: number;
}

interface WaveInDevice {
	handle: number;
	channels: number;
	sampleRate: number;
	bitsPerSample: number;
	recording: boolean;
	bytesRecorded: number;
	dwCallback: number;
	dwInstance: number;
	fdwOpen: number;
}

interface AvrtTaskHandle {
	handle: number;
	taskName: string;
	priority: number;
}

interface WasapiComObject {
	objAddr: number;
	refCount: number;
}

interface WasapiAudioClientObject extends WasapiComObject {
	channels: number;
	sampleRate: number;
	bitsPerSample: number;
	isFloat: boolean;
	blockAlign: number;
	bufferFrames: number;
	renderBufAddr: number;
	renderBufBytes: number;
	started: boolean;
	eventHandle: number;
}

interface WasapiRenderClientObject extends WasapiComObject {
	clientAddr: number;
}

interface DirectSoundObject {
	objAddr: number;
	refCount: number;
	hwnd: number;
	coopLevel: number;
}

interface DirectSoundBufferObject {
	objAddr: number;
	refCount: number;
	pcmAddr: number;
	bufferBytes: number;
	channels: number;
	sampleRate: number;
	bitsPerSample: number;
	playing: boolean;
	volume: number;
	pan: number;
	playCursor: number;
}

export function pcmBytesToFloat32(
	bytes: Uint8Array,
	bitsPerSample: number,
	isFloat = false,
): Float32Array {
	if (bitsPerSample === 8) {
		const out = new Float32Array(bytes.length);
		for (let i = 0; i < bytes.length; i++) {
			out[i] = (bytes[i] - 128) / 128;
		}
		return out;
	}
	if (bitsPerSample === 16) {
		const count = bytes.length >>> 1;
		const out = new Float32Array(count);
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		for (let i = 0; i < count; i++) {
			out[i] = view.getInt16(i * 2, true) / 32768;
		}
		return out;
	}
	if (bitsPerSample === 32 && isFloat) {
		const count = bytes.length >>> 2;
		const out = new Float32Array(count);
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		for (let i = 0; i < count; i++) {
			out[i] = view.getFloat32(i * 4, true);
		}
		return out;
	}
	return new Float32Array(0);
}

export function parseWavePcm(bytes: Uint8Array): ParsedWavePcm | null {
	if (bytes.length < 44) return null;
	// Check 'RIFF' and 'WAVE'
	if (
		bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
		bytes[8] !== 0x57 || bytes[9] !== 0x41 || bytes[10] !== 0x56 || bytes[11] !== 0x45
	) {
		return null;
	}

	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let audioFormat = 0;
	let channels = 1;
	let sampleRate = 22050;
	let bitsPerSample = 8;
	let dataOffset = -1;
	let dataSize = 0;

	let pos = 12;
	while (pos + 8 <= bytes.length) {
		const c0 = bytes[pos];
		const c1 = bytes[pos + 1];
		const c2 = bytes[pos + 2];
		const c3 = bytes[pos + 3];
		const chunkSize = view.getUint32(pos + 4, true);
		const bodyStart = pos + 8;

		// 'fmt '
		if (c0 === 0x66 && c1 === 0x6d && c2 === 0x74 && c3 === 0x20 && bodyStart + 16 <= bytes.length) {
			audioFormat = view.getUint16(bodyStart + 0, true);
			channels = view.getUint16(bodyStart + 2, true);
			sampleRate = view.getUint32(bodyStart + 4, true);
			bitsPerSample = view.getUint16(bodyStart + 14, true);
		}
		// 'data'
		if (c0 === 0x64 && c1 === 0x61 && c2 === 0x74 && c3 === 0x61) {
			dataOffset = bodyStart;
			dataSize = Math.min(chunkSize, bytes.length - bodyStart);
			break;
		}

		// Chunks are word-aligned
		pos = bodyStart + chunkSize + (chunkSize & 1);
	}

	if (audioFormat !== 1 || dataOffset < 0 || dataSize <= 0) {
		return null;
	}
	if (bitsPerSample !== 8 && bitsPerSample !== 16) {
		return null;
	}

	const rawPcm = bytes.subarray(dataOffset, dataOffset + dataSize);
	const pcm = pcmBytesToFloat32(rawPcm, bitsPerSample);
	return {
		pcm,
		sampleRate: sampleRate || 22050,
		channels: Math.max(1, channels),
		bitsPerSample,
	};
}

export class Win32AudioEngine {
	private readonly mem: GuestMemory;
	private readonly imports: HleImportRegistry;
	private onAudioPlay?: OnAudioPlayCallback;
	private onAudioStop?: OnAudioStopCallback;
	private disposed = false;
	private readonly startTimeMs: number;
	private virtualTimeOffsetMs = 0;

	advanceVirtualTime(ms: number): void {
		if (ms > 0) {
			this.virtualTimeOffsetMs += Math.min(ms, 60_000);
		}
	}

	private nextWaveOutHandle = 0x0007_0010;
	private readonly waveOutDevs = new Map<number, WaveOutDevice>();
	private nextWaveInHandle = 0x0007_8010;
	private readonly waveInDevs = new Map<number, WaveInDevice>();

	private dsVtableAddr = 0;
	private dsbVtableAddr = 0;
	private dscVtableAddr = 0;
	private readonly dsObjects = new Map<number, DirectSoundObject>();
	private readonly dsbObjects = new Map<number, DirectSoundBufferObject>();
	private readonly dscObjects = new Map<number, DirectSoundObject>();

	private nextAvrtHandle = 0x0008_0010;
	private readonly avrtTasks = new Map<number, AvrtTaskHandle>();

	private nextTimerId = 1;
	private readonly mmTimers = new Map<number, MultimediaTimerEntry>();
	private readonly pendingOneshotTimers = new Set<number>();

	getActiveTimerCount(): number {
		return this.mmTimers.size;
	}

	isTimerActive(id: number): boolean {
		return this.mmTimers.has(id) || this.pendingOneshotTimers.has(id);
	}

	beginPendingTimer(id: number): void {
		this.pendingOneshotTimers.add(id);
	}

	endPendingTimer(id: number): void {
		this.pendingOneshotTimers.delete(id);
	}

	/**
	 * Collect and advance all due multimedia timers matching the requested callback kinds.
	 * Periodic timers are rescheduled relative to `now`; oneshot timers are removed.
	 */
	drainDueTimers(nowMs?: number, eventOnly = false): MultimediaTimerEntry[] {
		if (this.mmTimers.size === 0) return [];
		const now = nowMs ?? (Date.now() + this.virtualTimeOffsetMs);
		const due: MultimediaTimerEntry[] = [];
		for (const [id, entry] of [...this.mmTimers.entries()]) {
			if (entry.firing) continue;
			if (eventOnly && entry.callbackType === TIME_CALLBACK_FUNCTION) continue;
			if (now < entry.nextFireMs) continue;
			due.push({ ...entry });
			if (entry.periodic) {
				entry.nextFireMs = now + entry.delayMs;
			} else {
				this.mmTimers.delete(id);
			}
		}
		return due;
	}

	private mmEnumVtableAddr = 0;
	private mmDeviceVtableAddr = 0;
	private audioClientVtableAddr = 0;
	private audioRenderVtableAddr = 0;
	private readonly mmEnumObjects = new Map<number, WasapiComObject>();
	private readonly mmDeviceObjects = new Map<number, WasapiComObject>();
	private readonly audioClientObjects = new Map<number, WasapiAudioClientObject>();
	private readonly audioRenderObjects = new Map<number, WasapiRenderClientObject>();

	constructor(
		mem: GuestMemory,
		imports: HleImportRegistry,
		options: { onAudioPlay?: OnAudioPlayCallback; onAudioStop?: OnAudioStopCallback; startTimeMs?: number } = {},
	) {
		this.mem = mem;
		this.imports = imports;
		this.onAudioPlay = options.onAudioPlay;
		this.onAudioStop = options.onAudioStop;
		this.startTimeMs = options.startTimeMs ?? Date.now();
	}

	stopAll(): void {
		for (const dev of this.waveOutDevs.values()) {
			dev.paused = true;
		}
		for (const dev of this.waveInDevs.values()) {
			dev.recording = false;
		}
		for (const dsb of this.dsbObjects.values()) {
			dsb.playing = false;
		}
		for (const client of this.audioClientObjects.values()) {
			client.started = false;
		}
		this.onAudioStop?.();
	}

	dispose(): void {
		if (this.disposed) return;
		this.stopAll();
		this.mmTimers.clear();
		this.pendingOneshotTimers.clear();
		this.disposed = true;
		this.onAudioPlay = undefined;
		this.onAudioStop = undefined;
		for (const dsb of this.dsbObjects.values()) {
			try {
				if (dsb.pcmAddr !== 0) this.mem.heapFree(dsb.pcmAddr);
				this.mem.heapFree(dsb.objAddr);
			} catch {
				// Guest memory may already be torn down on process close.
			}
		}
		for (const ds of this.dsObjects.values()) {
			try {
				this.mem.heapFree(ds.objAddr);
			} catch {
				// Ignore teardown errors.
			}
		}
		for (const client of this.audioClientObjects.values()) {
			try {
				if (client.renderBufAddr !== 0) this.mem.heapFree(client.renderBufAddr);
				this.mem.heapFree(client.objAddr);
			} catch {
				// Ignore teardown errors.
			}
		}
		for (const render of this.audioRenderObjects.values()) {
			try {
				this.mem.heapFree(render.objAddr);
			} catch {
				// Ignore teardown errors.
			}
		}
		for (const dev of this.mmDeviceObjects.values()) {
			try {
				this.mem.heapFree(dev.objAddr);
			} catch {
				// Ignore teardown errors.
			}
		}
		for (const en of this.mmEnumObjects.values()) {
			try {
				this.mem.heapFree(en.objAddr);
			} catch {
				// Ignore teardown errors.
			}
		}
		this.waveOutDevs.clear();
		this.waveInDevs.clear();
		this.dscObjects.clear();
		this.dsObjects.clear();
		this.dsbObjects.clear();
		this.avrtTasks.clear();
		this.mmEnumObjects.clear();
		this.mmDeviceObjects.clear();
		this.audioClientObjects.clear();
		this.audioRenderObjects.clear();
	}

	private readArg(cpu: X86Cpu, index: number): number {
		const x64 = cpu as unknown as { isX64?: boolean; readArg?: (i: number) => number };
		if (x64.isX64 && x64.readArg) return x64.readArg(index);
		return this.mem.readU32((cpu.esp + 4 + index * 4) >>> 0);
	}

	private returnStdcall(cpu: X86Cpu, retVal: number, argCount: number): void {
		const x64 = cpu as unknown as { isX64?: boolean; returnX64?: (v: number) => void };
		if (x64.isX64 && x64.returnX64) {
			x64.returnX64(retVal);
			return;
		}
		const retAddr = this.mem.readU32(cpu.esp);
		cpu.esp = (cpu.esp + 4 + argCount * 4) >>> 0;
		cpu.eax = retVal >>> 0;
		cpu.eip = retAddr;
	}

	playWaveBytes(bytes: Uint8Array): boolean {
		if (this.disposed) return false;
		const parsed = parseWavePcm(bytes);
		if (!parsed) return false;
		if (this.onAudioPlay && parsed.pcm.length > 0) {
			this.onAudioPlay(parsed.pcm, parsed.sampleRate, parsed.channels);
		}
		return true;
	}

	playTone(freqHz: number, durationMs: number): void {
		if (this.disposed || !this.onAudioPlay) return;
		const sampleRate = 22050;
		const clampedMs = Math.max(10, Math.min(2000, durationMs));
		const samples = Math.floor((sampleRate * clampedMs) / 1000);
		const pcm = new Float32Array(samples);
		const freq = Math.max(60, Math.min(8000, freqHz));
		const omega = (2 * Math.PI * freq) / sampleRate;
		for (let i = 0; i < samples; i++) {
			const env = i < 100 ? i / 100 : i > samples - 100 ? (samples - i) / 100 : 1;
			pcm[i] = Math.sin(i * omega) * 0.25 * env;
		}
		this.onAudioPlay(pcm, sampleRate, 1);
	}

	// -------------------------------------------------------------------------
	// winmm.dll
	// -------------------------------------------------------------------------
	async dispatchWinmm(cpu: X86Cpu, fn: string, resolver?: AudioResourceResolver): Promise<boolean> {
		switch (fn) {
			case 'PlaySoundA':
			case 'PlaySoundW': {
				const pszSound = this.readArg(cpu, 0);
				const hmod = this.readArg(cpu, 1);
				const fdwSound = this.readArg(cpu, 2);
				const ok = await this.handlePlaySound(pszSound, hmod, fdwSound, fn === 'PlaySoundW', resolver);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return true;
			}

			case 'sndPlaySoundA':
			case 'sndPlaySoundW': {
				const pszSound = this.readArg(cpu, 0);
				const fuSound = this.readArg(cpu, 1);
				const ok = await this.handlePlaySound(pszSound, 0, fuSound, fn === 'sndPlaySoundW', resolver);
				this.returnStdcall(cpu, ok ? 1 : 0, 2);
				return true;
			}

			case 'timeGetTime': {
				const elapsed = (Date.now() - this.startTimeMs + this.virtualTimeOffsetMs) >>> 0;
				this.returnStdcall(cpu, elapsed, 0);
				return true;
			}

			case 'timeBeginPeriod':
			case 'timeEndPeriod': {
				this.returnStdcall(cpu, 0, 1); // TIMERR_NOERROR
				return true;
			}

			case 'timeGetDevCaps': {
				const ptc = this.readArg(cpu, 0);
				const cbtc = this.readArg(cpu, 1);
				if (ptc !== 0 && cbtc >= 8) {
					this.mem.writeU32(ptc + 0, 1); // wPeriodMin = 1ms
					this.mem.writeU32(ptc + 4, 1_000_000); // wPeriodMax
				}
				this.returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'waveOutGetNumDevs': {
				this.returnStdcall(cpu, 1, 0);
				return true;
			}

			case 'waveOutOpen': {
				const phwo = this.readArg(cpu, 0);
				const uDeviceID = this.readArg(cpu, 1) >>> 0;
				const pwfx = this.readArg(cpu, 2);
				const dwCallback = this.readArg(cpu, 3) >>> 0;
				const dwInstance = this.readArg(cpu, 4) >>> 0;
				const fdwOpen = this.readArg(cpu, 5) >>> 0;
				if (uDeviceID !== 0 && uDeviceID !== WAVE_MAPPER) {
					if (phwo !== 0) this.mem.writeU32(phwo, 0);
					this.returnStdcall(cpu, MMSYSERR_BADDEVICEID, 6);
					return true;
				}
				let formatTag = WAVE_FORMAT_PCM;
				let channels = 2;
				let sampleRate = 44100;
				let bitsPerSample = 16;
				if (pwfx !== 0) {
					formatTag = this.mem.readU16(pwfx + 0) || WAVE_FORMAT_PCM;
					channels = this.mem.readU16(pwfx + 2) || 2;
					sampleRate = this.mem.readU32(pwfx + 4) || 44100;
					bitsPerSample = this.mem.readU16(pwfx + 14) || 16;
				}
				if (
					formatTag !== WAVE_FORMAT_PCM &&
					formatTag !== WAVE_FORMAT_IEEE_FLOAT &&
					formatTag !== WAVE_FORMAT_EXTENSIBLE
				) {
					this.returnStdcall(cpu, WAVERR_BADFORMAT, 6);
					return true;
				}
				if ((fdwOpen & WAVE_FORMAT_QUERY) !== 0) {
					this.returnStdcall(cpu, MMSYSERR_NOERROR, 6);
					return true;
				}
				const handle = this.nextWaveOutHandle;
				this.nextWaveOutHandle += 4;
				this.waveOutDevs.set(handle, {
					handle,
					channels,
					sampleRate,
					bitsPerSample,
					volume: 0xffff_ffff,
					paused: false,
					bytesWritten: 0,
					dwCallback,
					dwInstance,
					fdwOpen,
				});
				if (phwo !== 0) {
					this.mem.writeU32(phwo, handle);
				}
				this.returnStdcall(cpu, MMSYSERR_NOERROR, 6);
				return true;
			}

			case 'waveOutPrepareHeader': {
				const hwo = this.readArg(cpu, 0);
				const pwh = this.readArg(cpu, 1);
				// arg 2 = cbwh
				if (!this.waveOutDevs.has(hwo) || pwh === 0) {
					this.returnStdcall(cpu, 5, 3); // MMSYSERR_INVALHANDLE
					return true;
				}
				const flags = this.mem.readU32(pwh + 16);
				this.mem.writeU32(pwh + 16, (flags | WHDR_PREPARED) >>> 0);
				this.returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'waveOutWrite': {
				const hwo = this.readArg(cpu, 0);
				const pwh = this.readArg(cpu, 1);
				// arg 2 = cbwh
				const dev = this.waveOutDevs.get(hwo);
				if (!dev || pwh === 0) {
					this.returnStdcall(cpu, 5, 3);
					return true;
				}
				const lpData = this.mem.readU32(pwh + 0);
				const dwBufferLength = this.mem.readU32(pwh + 4);
				if (lpData !== 0 && dwBufferLength > 0 && !dev.paused) {
					const raw = this.mem.readBytes(lpData, dwBufferLength);
					const pcm = pcmBytesToFloat32(raw, dev.bitsPerSample);
					dev.bytesWritten = (dev.bytesWritten + dwBufferLength) >>> 0;
					if (!this.disposed && this.onAudioPlay && pcm.length > 0) {
						this.onAudioPlay(pcm, dev.sampleRate, dev.channels);
					}
				}
				const flags = this.mem.readU32(pwh + 16);
				this.mem.writeU32(pwh + 16, (flags | WHDR_DONE) >>> 0);
				this.returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'waveOutUnprepareHeader': {
				const hwo = this.readArg(cpu, 0);
				const pwh = this.readArg(cpu, 1);
				if (!this.waveOutDevs.has(hwo) || pwh === 0) {
					this.returnStdcall(cpu, 5, 3);
					return true;
				}
				const flags = this.mem.readU32(pwh + 16);
				this.mem.writeU32(pwh + 16, (flags & ~WHDR_PREPARED) >>> 0);
				this.returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'waveOutClose': {
				const hwo = this.readArg(cpu, 0);
				const existed = this.waveOutDevs.delete(hwo);
				this.returnStdcall(cpu, existed ? 0 : 5, 1);
				return true;
			}

			case 'waveOutReset': {
				const hwo = this.readArg(cpu, 0);
				const dev = this.waveOutDevs.get(hwo);
				if (dev) dev.bytesWritten = 0;
				this.returnStdcall(cpu, dev ? 0 : 5, 1);
				return true;
			}

			case 'waveOutPause': {
				const hwo = this.readArg(cpu, 0);
				const dev = this.waveOutDevs.get(hwo);
				if (dev) dev.paused = true;
				this.returnStdcall(cpu, dev ? 0 : 5, 1);
				return true;
			}

			case 'waveOutRestart': {
				const hwo = this.readArg(cpu, 0);
				const dev = this.waveOutDevs.get(hwo);
				if (dev) dev.paused = false;
				this.returnStdcall(cpu, dev ? 0 : 5, 1);
				return true;
			}

			case 'waveOutSetVolume': {
				const hwo = this.readArg(cpu, 0);
				const vol = this.readArg(cpu, 1);
				const dev = this.waveOutDevs.get(hwo);
				if (dev) dev.volume = vol;
				this.returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'waveOutGetVolume': {
				const hwo = this.readArg(cpu, 0);
				const pdwVol = this.readArg(cpu, 1);
				const dev = this.waveOutDevs.get(hwo);
				if (pdwVol !== 0) this.mem.writeU32(pdwVol, dev ? dev.volume : 0xffff_ffff);
				this.returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'waveOutMessage': {
				// (hwo, uMsg, dw1, dw2)
				this.returnStdcall(cpu, 0, 4);
				return true;
			}

			case 'waveOutGetDevCapsA':
			case 'waveOutGetDevCapsW': {
				// (uDeviceID, pwoc, cbwoc)
				const uDeviceID = this.readArg(cpu, 0) >>> 0;
				const pwoc = this.readArg(cpu, 1);
				const cbwoc = this.readArg(cpu, 2) >>> 0;
				const isWide = fn === 'waveOutGetDevCapsW';
				if (uDeviceID !== 0 && uDeviceID !== WAVE_MAPPER && !this.waveOutDevs.has(uDeviceID)) {
					this.returnStdcall(cpu, MMSYSERR_BADDEVICEID, 3);
					return true;
				}
				if (pwoc !== 0 && cbwoc >= 8) {
					this.mem.zero(pwoc, cbwoc);
					this.mem.writeU16(pwoc + 0, 1); // wMid
					this.mem.writeU16(pwoc + 2, 1); // wPid
					this.mem.writeU32(pwoc + 4, 0x0100); // vDriverVersion
					if (cbwoc >= (isWide ? 72 : 40)) {
						if (isWide) {
							this.mem.writeWString(pwoc + 8, 'Speakers (vibeOS Audio)', 32);
						} else {
							this.mem.writeCString(pwoc + 8, 'Speakers (vibeOS Audio)', 32);
						}
					}
					const fmtOff = isWide ? 72 : 40;
					if (cbwoc >= fmtOff + 12) {
						this.mem.writeU32(pwoc + fmtOff, ALL_WAVE_FORMATS); // 11kHz-96kHz 8/16-bit mono/stereo
						this.mem.writeU16(pwoc + fmtOff + 4, 2); // wChannels = stereo
						this.mem.writeU32(pwoc + fmtOff + 8, WAVECAPS_VOLUME | WAVECAPS_LRVOLUME);
					}
				}
				this.returnStdcall(cpu, MMSYSERR_NOERROR, 3);
				return true;
			}

			case 'waveInGetNumDevs': {
				this.returnStdcall(cpu, 1, 0);
				return true;
			}

			case 'waveInGetDevCapsA':
			case 'waveInGetDevCapsW': {
				const uDeviceID = this.readArg(cpu, 0) >>> 0;
				const pwic = this.readArg(cpu, 1);
				const cbwic = this.readArg(cpu, 2) >>> 0;
				const isWide = fn === 'waveInGetDevCapsW';
				if (uDeviceID !== 0 && uDeviceID !== WAVE_MAPPER && !this.waveInDevs.has(uDeviceID)) {
					this.returnStdcall(cpu, MMSYSERR_BADDEVICEID, 3);
					return true;
				}
				if (pwic !== 0 && cbwic >= 8) {
					this.mem.zero(pwic, cbwic);
					this.mem.writeU16(pwic + 0, 1); // wMid
					this.mem.writeU16(pwic + 2, 2); // wPid
					this.mem.writeU32(pwic + 4, 0x0100); // vDriverVersion
					if (cbwic >= (isWide ? 72 : 40)) {
						if (isWide) {
							this.mem.writeWString(pwic + 8, 'Microphone (vibeOS Audio)', 32);
						} else {
							this.mem.writeCString(pwic + 8, 'Microphone (vibeOS Audio)', 32);
						}
					}
					const fmtOff = isWide ? 72 : 40;
					if (cbwic >= fmtOff + 6) {
						this.mem.writeU32(pwic + fmtOff, ALL_WAVE_FORMATS);
						this.mem.writeU16(pwic + fmtOff + 4, 2); // wChannels = stereo
					}
				}
				this.returnStdcall(cpu, MMSYSERR_NOERROR, 3);
				return true;
			}

			case 'waveInOpen': {
				const phwi = this.readArg(cpu, 0);
				const uDeviceID = this.readArg(cpu, 1) >>> 0;
				const pwfx = this.readArg(cpu, 2);
				const dwCallback = this.readArg(cpu, 3) >>> 0;
				const dwInstance = this.readArg(cpu, 4) >>> 0;
				const fdwOpen = this.readArg(cpu, 5) >>> 0;
				if (uDeviceID !== 0 && uDeviceID !== WAVE_MAPPER) {
					if (phwi !== 0) this.mem.writeU32(phwi, 0);
					this.returnStdcall(cpu, MMSYSERR_BADDEVICEID, 6);
					return true;
				}
				let formatTag = WAVE_FORMAT_PCM;
				let channels = 2;
				let sampleRate = 44100;
				let bitsPerSample = 16;
				if (pwfx !== 0) {
					formatTag = this.mem.readU16(pwfx + 0) || WAVE_FORMAT_PCM;
					channels = this.mem.readU16(pwfx + 2) || 2;
					sampleRate = this.mem.readU32(pwfx + 4) || 44100;
					bitsPerSample = this.mem.readU16(pwfx + 14) || 16;
				}
				if (
					formatTag !== WAVE_FORMAT_PCM &&
					formatTag !== WAVE_FORMAT_IEEE_FLOAT &&
					formatTag !== WAVE_FORMAT_EXTENSIBLE
				) {
					this.returnStdcall(cpu, WAVERR_BADFORMAT, 6);
					return true;
				}
				if ((fdwOpen & WAVE_FORMAT_QUERY) !== 0) {
					this.returnStdcall(cpu, MMSYSERR_NOERROR, 6);
					return true;
				}
				const handle = this.nextWaveInHandle;
				this.nextWaveInHandle += 4;
				this.waveInDevs.set(handle, {
					handle,
					channels,
					sampleRate,
					bitsPerSample,
					recording: false,
					bytesRecorded: 0,
					dwCallback,
					dwInstance,
					fdwOpen,
				});
				if (phwi !== 0) this.mem.writeU32(phwi, handle);
				this.returnStdcall(cpu, MMSYSERR_NOERROR, 6);
				return true;
			}

			case 'waveInPrepareHeader': {
				const hwi = this.readArg(cpu, 0);
				const pwh = this.readArg(cpu, 1);
				if (!this.waveInDevs.has(hwi) || pwh === 0) {
					this.returnStdcall(cpu, MMSYSERR_INVALHANDLE, 3);
					return true;
				}
				const flags = this.mem.readU32(pwh + 16);
				this.mem.writeU32(pwh + 16, (flags | WHDR_PREPARED) >>> 0);
				this.returnStdcall(cpu, MMSYSERR_NOERROR, 3);
				return true;
			}

			case 'waveInUnprepareHeader': {
				const hwi = this.readArg(cpu, 0);
				const pwh = this.readArg(cpu, 1);
				if (!this.waveInDevs.has(hwi) || pwh === 0) {
					this.returnStdcall(cpu, MMSYSERR_INVALHANDLE, 3);
					return true;
				}
				const flags = this.mem.readU32(pwh + 16);
				this.mem.writeU32(pwh + 16, (flags & ~WHDR_PREPARED) >>> 0);
				this.returnStdcall(cpu, MMSYSERR_NOERROR, 3);
				return true;
			}

			case 'waveInAddBuffer': {
				const hwi = this.readArg(cpu, 0);
				const pwh = this.readArg(cpu, 1);
				const dev = this.waveInDevs.get(hwi);
				if (!dev || pwh === 0) {
					this.returnStdcall(cpu, MMSYSERR_INVALHANDLE, 3);
					return true;
				}
				const lpData = this.mem.readU32(pwh + 0);
				const dwBufferLength = this.mem.readU32(pwh + 4);
				if (lpData !== 0 && dwBufferLength > 0) {
					this.mem.zero(lpData, dwBufferLength);
				}
				this.mem.writeU32(pwh + 8, dwBufferLength); // dwBytesRecorded
				const flags = this.mem.readU32(pwh + 16);
				this.mem.writeU32(pwh + 16, (flags | WHDR_DONE) >>> 0);
				dev.bytesRecorded = (dev.bytesRecorded + dwBufferLength) >>> 0;
				this.returnStdcall(cpu, MMSYSERR_NOERROR, 3);
				return true;
			}

			case 'waveInStart': {
				const hwi = this.readArg(cpu, 0);
				const dev = this.waveInDevs.get(hwi);
				if (dev) dev.recording = true;
				this.returnStdcall(cpu, dev ? MMSYSERR_NOERROR : MMSYSERR_INVALHANDLE, 1);
				return true;
			}

			case 'waveInStop': {
				const hwi = this.readArg(cpu, 0);
				const dev = this.waveInDevs.get(hwi);
				if (dev) dev.recording = false;
				this.returnStdcall(cpu, dev ? MMSYSERR_NOERROR : MMSYSERR_INVALHANDLE, 1);
				return true;
			}

			case 'waveInReset': {
				const hwi = this.readArg(cpu, 0);
				const dev = this.waveInDevs.get(hwi);
				if (dev) {
					dev.recording = false;
					dev.bytesRecorded = 0;
				}
				this.returnStdcall(cpu, dev ? MMSYSERR_NOERROR : MMSYSERR_INVALHANDLE, 1);
				return true;
			}

			case 'waveInClose': {
				const hwi = this.readArg(cpu, 0);
				const existed = this.waveInDevs.delete(hwi);
				this.returnStdcall(cpu, existed ? MMSYSERR_NOERROR : MMSYSERR_INVALHANDLE, 1);
				return true;
			}

			case 'waveInGetPosition': {
				const hwi = this.readArg(cpu, 0);
				const pmmt = this.readArg(cpu, 1);
				const cbmmt = this.readArg(cpu, 2) >>> 0;
				const dev = this.waveInDevs.get(hwi);
				if (!dev) {
					this.returnStdcall(cpu, MMSYSERR_INVALHANDLE, 3);
					return true;
				}
				if (pmmt !== 0 && cbmmt >= 8) {
					const reqType = this.mem.readU32(pmmt);
					this.mem.zero(pmmt, cbmmt);
					const bytesPerSample = Math.max(1, (dev.bitsPerSample >>> 3) * dev.channels);
					if (reqType === TIME_SAMPLES) {
						this.mem.writeU32(pmmt + 0, TIME_SAMPLES);
						this.mem.writeU32(pmmt + 4, Math.floor(dev.bytesRecorded / bytesPerSample) >>> 0);
					} else if (reqType === TIME_MS) {
						const samples = dev.bytesRecorded / bytesPerSample;
						const ms = Math.floor((samples * 1000) / Math.max(1, dev.sampleRate));
						this.mem.writeU32(pmmt + 0, TIME_MS);
						this.mem.writeU32(pmmt + 4, ms >>> 0);
					} else {
						this.mem.writeU32(pmmt + 0, TIME_BYTES);
						this.mem.writeU32(pmmt + 4, dev.bytesRecorded >>> 0);
					}
				}
				this.returnStdcall(cpu, MMSYSERR_NOERROR, 3);
				return true;
			}

			case 'waveInGetID': {
				const hwi = this.readArg(cpu, 0);
				const puDeviceID = this.readArg(cpu, 1);
				if (puDeviceID === 0) {
					this.returnStdcall(cpu, MMSYSERR_INVALPARAM, 2);
					return true;
				}
				if (!this.waveInDevs.has(hwi)) {
					this.returnStdcall(cpu, MMSYSERR_INVALHANDLE, 2);
					return true;
				}
				this.mem.writeU32(puDeviceID, 0);
				this.returnStdcall(cpu, MMSYSERR_NOERROR, 2);
				return true;
			}

			case 'waveInMessage': {
				this.returnStdcall(cpu, MMSYSERR_NOERROR, 4);
				return true;
			}

			case 'mixerGetNumDevs': {
				this.returnStdcall(cpu, 1, 0);
				return true;
			}

			case 'mixerOpen': {
				const phmx = this.readArg(cpu, 0);
				if (phmx !== 0) this.mem.writeU32(phmx, 0x5500_0001);
				this.returnStdcall(cpu, 0, 5);
				return true;
			}

			case 'mixerClose': {
				this.returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'mixerGetDevCapsA':
			case 'mixerGetDevCapsW': {
				const pmxcaps = this.readArg(cpu, 1);
				const cbmxcaps = this.readArg(cpu, 2) >>> 0;
				const isWide = fn === 'mixerGetDevCapsW';
				if (pmxcaps !== 0 && cbmxcaps >= 8) {
					this.mem.zero(pmxcaps, cbmxcaps);
					this.mem.writeU16(pmxcaps + 0, 1);
					this.mem.writeU16(pmxcaps + 2, 1);
					this.mem.writeU32(pmxcaps + 4, 0x0100);
					if (cbmxcaps >= (isWide ? 72 : 40)) {
						if (isWide) this.mem.writeWString(pmxcaps + 8, 'vibeOS Mixer', 32);
						else this.mem.writeCString(pmxcaps + 8, 'vibeOS Mixer', 32);
					}
					const destOff = isWide ? 76 : 44;
					if (cbmxcaps >= destOff + 4) {
						this.mem.writeU32(pmxcaps + destOff, 1); // cDestinations = 1
					}
				}
				this.returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'mixerGetLineInfoA':
			case 'mixerGetLineInfoW': {
				const pmxl = this.readArg(cpu, 1);
				if (pmxl !== 0) {
					const cbStruct = this.mem.readU32(pmxl);
					if (cbStruct >= 40) {
						const isWide = fn === 'mixerGetLineInfoW';
						this.mem.writeU32(pmxl + 4, 0); // dwDestination
						this.mem.writeU32(pmxl + 8, 0); // dwSource
						this.mem.writeU32(pmxl + 12, 0xffff_0000); // dwLineID
						this.mem.writeU32(pmxl + 16, 0x0000_0001); // fdwLine = MIXERLINE_LINEF_ACTIVE
						this.mem.writeU32(pmxl + 24, 4); // dwComponentType = MIXERLINE_COMPONENTTYPE_DST_SPEAKERS
						this.mem.writeU32(pmxl + 28, 2); // cChannels
						this.mem.writeU32(pmxl + 32, 1); // cConnections
						this.mem.writeU32(pmxl + 36, 1); // cControls
						if (isWide && cbStruct >= 40 + 32 + 128) {
							this.mem.writeWString(pmxl + 40, 'Speakers', 16);
							this.mem.writeWString(pmxl + 72, 'Speakers (vibeOS Audio)', 64);
						} else if (!isWide && cbStruct >= 40 + 16 + 64) {
							this.mem.writeCString(pmxl + 40, 'Speakers', 16);
							this.mem.writeCString(pmxl + 56, 'Speakers (vibeOS Audio)', 64);
						}
					}
				}
				this.returnStdcall(cpu, MMSYSERR_NOERROR, 3);
				return true;
			}

			case 'mixerGetLineControlsA':
			case 'mixerGetLineControlsW':
			case 'mixerGetControlDetailsA':
			case 'mixerGetControlDetailsW':
			case 'mixerSetControlDetails': {
				this.returnStdcall(cpu, MMSYSERR_NOERROR, 3);
				return true;
			}

			case 'mixerMessage': {
				this.returnStdcall(cpu, 0, 4);
				return true;
			}

			case 'mixerGetID': {
				const puMxId = this.readArg(cpu, 1);
				if (puMxId !== 0) this.mem.writeU32(puMxId, 0);
				this.returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'waveOutGetPosition': {
				const hwo = this.readArg(cpu, 0);
				const pmmt = this.readArg(cpu, 1);
				const cbmmt = this.readArg(cpu, 2) >>> 0;
				const dev = this.waveOutDevs.get(hwo);
				if (!dev) {
					this.returnStdcall(cpu, 5, 3);
					return true;
				}
				if (pmmt !== 0 && cbmmt >= 8) {
					const reqType = this.mem.readU32(pmmt);
					this.mem.zero(pmmt, cbmmt);
					const bytesPerSample = Math.max(1, (dev.bitsPerSample >>> 3) * dev.channels);
					if (reqType === TIME_SAMPLES) {
						this.mem.writeU32(pmmt + 0, TIME_SAMPLES);
						this.mem.writeU32(pmmt + 4, Math.floor(dev.bytesWritten / bytesPerSample) >>> 0);
					} else if (reqType === TIME_MS) {
						const samples = dev.bytesWritten / bytesPerSample;
						const ms = Math.floor((samples * 1000) / Math.max(1, dev.sampleRate));
						this.mem.writeU32(pmmt + 0, TIME_MS);
						this.mem.writeU32(pmmt + 4, ms >>> 0);
					} else {
						this.mem.writeU32(pmmt + 0, TIME_BYTES);
						this.mem.writeU32(pmmt + 4, dev.bytesWritten >>> 0);
					}
				}
				this.returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'mciSendStringA':
			case 'mciSendStringW': {
				const retBuf = this.readArg(cpu, 1);
				const retLen = this.readArg(cpu, 2) >>> 0;
				if (retBuf !== 0 && retLen > 0) {
					if (fn === 'mciSendStringW') {
						this.mem.writeU16(retBuf, 0);
					} else {
						this.mem.writeU8(retBuf, 0);
					}
				}
				this.returnStdcall(cpu, 0, 4);
				return true;
			}

			case 'mciGetErrorStringA':
			case 'mciGetErrorStringW': {
				this.returnStdcall(cpu, 1, 3);
				return true;
			}

			case 'timeSetEvent': {
				const uDelay = this.readArg(cpu, 0) >>> 0;
				const uResolution = this.readArg(cpu, 1) >>> 0;
				const lpTimeProc = this.readArg(cpu, 2) >>> 0;
				const dwUser = this.readArg(cpu, 3) >>> 0;
				const fuEvent = this.readArg(cpu, 4) >>> 0;
				if (lpTimeProc === 0) {
					this.returnStdcall(cpu, 0, 5);
					return true;
				}
				const callbackType = fuEvent & TIME_CALLBACK_TYPEMASK;
				if (
					callbackType !== TIME_CALLBACK_FUNCTION &&
					callbackType !== TIME_CALLBACK_EVENT_SET &&
					callbackType !== TIME_CALLBACK_EVENT_PULSE
				) {
					this.returnStdcall(cpu, 0, 5);
					return true;
				}
				const periodic = (fuEvent & TIME_PERIODIC) !== 0;
				const delayMs = Math.max(1, uDelay);
				let id = this.nextTimerId++;
				if (this.nextTimerId > 0x7fff_ffff) this.nextTimerId = 1;
				while (id === 0 || this.mmTimers.has(id) || this.pendingOneshotTimers.has(id)) {
					id = this.nextTimerId++;
					if (this.nextTimerId > 0x7fff_ffff) this.nextTimerId = 1;
				}
				const now = Date.now() + this.virtualTimeOffsetMs;
				this.mmTimers.set(id, {
					id,
					delayMs,
					resolutionMs: uResolution,
					callback: lpTimeProc,
					user: dwUser,
					flags: fuEvent,
					periodic,
					callbackType,
					nextFireMs: now + delayMs,
					firing: false,
				});
				this.returnStdcall(cpu, id, 5);
				return true;
			}

			case 'timeKillEvent': {
				const uTimerID = this.readArg(cpu, 0) >>> 0;
				const deletedActive = this.mmTimers.delete(uTimerID);
				const deletedPending = this.pendingOneshotTimers.delete(uTimerID);
				if (deletedActive || deletedPending) {
					this.returnStdcall(cpu, TIMERR_NOERROR, 1);
				} else {
					this.returnStdcall(cpu, MMSYSERR_INVALPARAM, 1);
				}
				return true;
			}

			case 'mmioOpenA':
			case 'mmioOpenW': {
				this.returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'mmioClose': {
				this.returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'mmioDescend': {
				this.returnStdcall(cpu, 265, 4); // MMIOERR_CHUNKNOTFOUND
				return true;
			}

			case 'mmioAscend':
			case 'mmioGetInfo':
			case 'mmioSetInfo': {
				this.returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'mmioRead': {
				this.returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'mmioSeek': {
				this.returnStdcall(cpu, 0xffff_ffff, 3);
				return true;
			}

			default:
				return false;
		}
	}

	private async handlePlaySound(
		pszSound: number,
		hmod: number,
		fdwSound: number,
		isWide: boolean,
		resolver?: AudioResourceResolver,
	): Promise<boolean> {
		if (pszSound === 0 || (fdwSound & SND_PURGE) !== 0) {
			this.onAudioStop?.();
			return true;
		}

		if ((fdwSound & SND_RESOURCE) === SND_RESOURCE) {
			if (resolver?.findWaveResource) {
				const name = (pszSound >>> 0) < 0x10000
					? (pszSound & 0xffff)
					: (isWide ? this.mem.readWString(pszSound) : this.mem.readCString(pszSound));
				const data = resolver.findWaveResource(hmod, name);
				if (data) return this.playWaveBytes(data);
			}
			return true;
		}

		if ((fdwSound & SND_MEMORY) !== 0) {
			// Read RIFF header to determine total WAV byte length
			if (pszSound + 12 <= this.mem.byteLength) {
				const riffSize = this.mem.readU32(pszSound + 4);
				const totalLen = Math.min(riffSize + 8, this.mem.byteLength - pszSound, 16 * 1024 * 1024);
				if (totalLen >= 44) {
					const bytes = this.mem.readBytes(pszSound, totalLen);
					return this.playWaveBytes(bytes);
				}
			}
			return false;
		}

		if ((fdwSound & SND_FILENAME) !== 0 && resolver?.readWaveFile) {
			const path = isWide ? this.mem.readWString(pszSound) : this.mem.readCString(pszSound);
			const data = await resolver.readWaveFile(path);
			if (this.disposed) return false;
			if (data) return this.playWaveBytes(data);
			return false;
		}

		// System alias or fallback
		if ((fdwSound & SND_NODEFAULT) === 0) {
			this.playTone(880, 60);
		}
		return true;
	}

	// -------------------------------------------------------------------------
	// dsound.dll (COM vtables for IDirectSound & IDirectSoundBuffer)
	// -------------------------------------------------------------------------
	private ensureDirectSoundVtables(): void {
		if (this.dsVtableAddr === 0) {
			const dsMethods = [
				'IDirectSound::QueryInterface',
				'IDirectSound::AddRef',
				'IDirectSound::Release',
				'IDirectSound::CreateSoundBuffer',
				'IDirectSound::GetCaps',
				'IDirectSound::DuplicateSoundBuffer',
				'IDirectSound::SetCooperativeLevel',
				'IDirectSound::Compact',
				'IDirectSound::GetSpeakerConfig',
				'IDirectSound::SetSpeakerConfig',
				'IDirectSound::Initialize',
				'IDirectSound8::VerifyCertification',
			];
			this.dsVtableAddr = this.mem.heapAlloc(dsMethods.length * 4, true);
			for (let i = 0; i < dsMethods.length; i++) {
				const entry = this.imports.register('dsound.dll', dsMethods[i]);
				this.mem.writeU32(this.dsVtableAddr + i * 4, entry.thunkAddr);
			}
		}

		if (this.dsbVtableAddr === 0) {
			const dsbMethods = [
				'IDirectSoundBuffer::QueryInterface',
				'IDirectSoundBuffer::AddRef',
				'IDirectSoundBuffer::Release',
				'IDirectSoundBuffer::GetCaps',
				'IDirectSoundBuffer::GetCurrentPosition',
				'IDirectSoundBuffer::GetFormat',
				'IDirectSoundBuffer::GetVolume',
				'IDirectSoundBuffer::GetPan',
				'IDirectSoundBuffer::GetFrequency',
				'IDirectSoundBuffer::GetStatus',
				'IDirectSoundBuffer::Initialize',
				'IDirectSoundBuffer::Lock',
				'IDirectSoundBuffer::Play',
				'IDirectSoundBuffer::SetCurrentPosition',
				'IDirectSoundBuffer::SetFormat',
				'IDirectSoundBuffer::SetVolume',
				'IDirectSoundBuffer::SetPan',
				'IDirectSoundBuffer::SetFrequency',
				'IDirectSoundBuffer::Stop',
				'IDirectSoundBuffer::Unlock',
				'IDirectSoundBuffer::Restore',
				'IDirectSoundBuffer8::SetFX',
				'IDirectSoundBuffer8::AcquireResources',
				'IDirectSoundBuffer8::GetObjectInPath',
			];
			this.dsbVtableAddr = this.mem.heapAlloc(dsbMethods.length * 4, true);
			for (let i = 0; i < dsbMethods.length; i++) {
				const entry = this.imports.register('dsound.dll', dsbMethods[i]);
				this.mem.writeU32(this.dsbVtableAddr + i * 4, entry.thunkAddr);
			}
		}
		if (this.dscVtableAddr === 0) {
			const dscMethods = [
				'IDirectSoundCapture::QueryInterface',
				'IDirectSoundCapture::AddRef',
				'IDirectSoundCapture::Release',
				'IDirectSoundCapture::CreateCaptureBuffer',
				'IDirectSoundCapture::GetCaps',
				'IDirectSoundCapture::Initialize',
			];
			this.dscVtableAddr = this.mem.heapAlloc(dscMethods.length * 4, true);
			for (let i = 0; i < dscMethods.length; i++) {
				const entry = this.imports.register('dsound.dll', dscMethods[i]);
				this.mem.writeU32(this.dscVtableAddr + i * 4, entry.thunkAddr);
			}
		}
	}

	dispatchDsound(cpu: X86Cpu, fn: string, onHleThunk?: (thunkAddr: number) => void): boolean {
		switch (fn) {
			case 'DllGetClassObject': {
				const ppv = this.readArg(cpu, 2);
				if (ppv !== 0) this.mem.writeU32(ppv, 0);
				this.returnStdcall(cpu, 0x8004_0111, 3); // CLASS_E_CLASSNOTAVAILABLE
				return true;
			}

			case 'DirectSoundCreate':
			case 'DirectSoundCreate8': {
				// arg 0 = lpcGuidDevice, arg 1 = ppDS, arg 2 = pUnkOuter
				const ppDS = this.readArg(cpu, 1);
				if (ppDS === 0) {
					this.returnStdcall(cpu, DSERR_INVALIDPARAM, 3);
					return true;
				}
				this.ensureDirectSoundVtables();
				const objAddr = this.mem.heapAlloc(8, true);
				this.mem.writeU32(objAddr, this.dsVtableAddr);
				this.dsObjects.set(objAddr, { objAddr, refCount: 1, hwnd: 0, coopLevel: 0 });
				this.mem.writeU32(ppDS, objAddr);
				this.returnStdcall(cpu, DS_OK, 3);
				return true;
			}

			case 'DirectSoundCaptureCreate':
			case 'DirectSoundCaptureCreate8': {
				const ppDSC = this.readArg(cpu, 1);
				if (ppDSC === 0) {
					this.returnStdcall(cpu, DSERR_INVALIDPARAM, 3);
					return true;
				}
				this.ensureDirectSoundVtables();
				const objAddr = this.mem.heapAlloc(8, true);
				this.mem.writeU32(objAddr, this.dscVtableAddr);
				this.dscObjects.set(objAddr, { objAddr, refCount: 1, hwnd: 0, coopLevel: 0 });
				this.mem.writeU32(ppDSC, objAddr);
				this.returnStdcall(cpu, DS_OK, 3);
				return true;
			}

			case 'DirectSoundEnumerateA':
			case 'DirectSoundEnumerateW': {
				const cbAddr = this.readArg(cpu, 0);
				const ctx = this.readArg(cpu, 1);
				if (cbAddr !== 0) {
					const isWide = fn === 'DirectSoundEnumerateW';
					const descPtr = isWide
						? this.mem.allocStaticStringW('Primary Sound Driver')
						: this.mem.allocStaticStringA('Primary Sound Driver');
					const modPtr = isWide
						? this.mem.allocStaticStringW('')
						: this.mem.allocStaticStringA('');
					cpu.callGuestStdcall(cbAddr, [0, descPtr, modPtr, ctx], onHleThunk);
				}
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'DirectSoundCaptureEnumerateA':
			case 'DirectSoundCaptureEnumerateW': {
				const cbAddr = this.readArg(cpu, 0);
				const ctx = this.readArg(cpu, 1);
				if (cbAddr !== 0) {
					const isWide = fn === 'DirectSoundCaptureEnumerateW';
					const descPtr = isWide
						? this.mem.allocStaticStringW('Primary Sound Capture Driver')
						: this.mem.allocStaticStringA('Primary Sound Capture Driver');
					const modPtr = isWide
						? this.mem.allocStaticStringW('')
						: this.mem.allocStaticStringA('');
					cpu.callGuestStdcall(cbAddr, [0, descPtr, modPtr, ctx], onHleThunk);
				}
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundCapture::QueryInterface': {
				const self = this.readArg(cpu, 0);
				const ppv = this.readArg(cpu, 2);
				const dsc = this.dscObjects.get(self);
				if (dsc && ppv !== 0) {
					dsc.refCount++;
					this.mem.writeU32(ppv, self);
					this.returnStdcall(cpu, DS_OK, 3);
				} else {
					this.returnStdcall(cpu, DSERR_INVALIDPARAM, 3);
				}
				return true;
			}

			case 'IDirectSoundCapture::AddRef': {
				const self = this.readArg(cpu, 0);
				const dsc = this.dscObjects.get(self);
				this.returnStdcall(cpu, dsc ? ++dsc.refCount : 1, 1);
				return true;
			}

			case 'IDirectSoundCapture::Release': {
				const self = this.readArg(cpu, 0);
				const dsc = this.dscObjects.get(self);
				if (dsc) {
					dsc.refCount = Math.max(0, dsc.refCount - 1);
					if (dsc.refCount === 0) this.dscObjects.delete(self);
					this.returnStdcall(cpu, dsc.refCount, 1);
				} else {
					this.returnStdcall(cpu, 0, 1);
				}
				return true;
			}

			case 'IDirectSoundCapture::GetCaps': {
				const pCaps = this.readArg(cpu, 1);
				if (pCaps !== 0) {
					const sz = this.mem.readU32(pCaps);
					if (sz >= 16) {
						this.mem.writeU32(pCaps + 4, 0); // dwFlags
						this.mem.writeU32(pCaps + 8, ALL_WAVE_FORMATS); // dwFormats
						this.mem.writeU32(pCaps + 12, 2); // dwChannels
					}
				}
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundCapture::Initialize': {
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundCapture::CreateCaptureBuffer': {
				const ppBuf = this.readArg(cpu, 2);
				if (ppBuf !== 0) {
					this.ensureDirectSoundVtables();
					const bufAddr = this.mem.heapAlloc(8, true);
					this.mem.writeU32(bufAddr, this.dsbVtableAddr);
					const pcmAddr = this.mem.heapAlloc(65536, true);
					this.dsbObjects.set(bufAddr, {
						objAddr: bufAddr,
						refCount: 1,
						pcmAddr,
						bufferBytes: 65536,
						channels: 2,
						sampleRate: 44100,
						bitsPerSample: 16,
						playing: false,
						volume: 0,
						pan: 0,
						playCursor: 0,
					});
					this.mem.writeU32(ppBuf, bufAddr);
				}
				this.returnStdcall(cpu, DS_OK, 4);
				return true;
			}

			case 'GetDeviceID': {
				const pGuidSrc = this.readArg(cpu, 0);
				const pGuidDest = this.readArg(cpu, 1);
				if (pGuidDest === 0) {
					this.returnStdcall(cpu, DSERR_INVALIDPARAM, 2);
					return true;
				}
				if (pGuidSrc !== 0) {
					this.mem.writeBytes(pGuidDest, this.mem.readBytes(pGuidSrc, 16));
				} else {
					// Default playback GUID
					this.mem.zero(pGuidDest, 16);
					this.mem.writeU32(pGuidDest, 0xdef0_0001);
				}
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSound::QueryInterface': {
				const self = this.readArg(cpu, 0);
				// arg 1 = riid
				const ppv = this.readArg(cpu, 2);
				const ds = this.dsObjects.get(self);
				if (ds && ppv !== 0) {
					ds.refCount++;
					this.mem.writeU32(ppv, self);
					this.returnStdcall(cpu, DS_OK, 3);
				} else {
					this.returnStdcall(cpu, DSERR_INVALIDPARAM, 3);
				}
				return true;
			}

			case 'IDirectSound::AddRef': {
				const self = this.readArg(cpu, 0);
				const ds = this.dsObjects.get(self);
				const rc = ds ? ++ds.refCount : 1;
				this.returnStdcall(cpu, rc, 1);
				return true;
			}

			case 'IDirectSound::Release': {
				const self = this.readArg(cpu, 0);
				const ds = this.dsObjects.get(self);
				if (!ds) {
					this.returnStdcall(cpu, 0, 1);
					return true;
				}
				ds.refCount = Math.max(0, ds.refCount - 1);
				if (ds.refCount === 0) {
					this.dsObjects.delete(self);
					this.mem.heapFree(self);
				}
				this.returnStdcall(cpu, ds.refCount, 1);
				return true;
			}

			case 'IDirectSound::SetCooperativeLevel': {
				const self = this.readArg(cpu, 0);
				const hwnd = this.readArg(cpu, 1);
				const dwLevel = this.readArg(cpu, 2);
				const ds = this.dsObjects.get(self);
				if (ds) {
					ds.hwnd = hwnd;
					ds.coopLevel = dwLevel;
				}
				this.returnStdcall(cpu, DS_OK, 3);
				return true;
			}

			case 'IDirectSound::CreateSoundBuffer': {
				// (this, pcDSBufferDesc, ppDSBuffer, pUnkOuter)
				const pcDesc = this.readArg(cpu, 1);
				const ppBuf = this.readArg(cpu, 2);
				if (pcDesc === 0 || ppBuf === 0) {
					this.returnStdcall(cpu, DSERR_INVALIDPARAM, 4);
					return true;
				}
				this.ensureDirectSoundVtables();
				// DSBUFFERDESC: dwSize(0), dwFlags(4), dwBufferBytes(8), dwReserved(12), lpwfxFormat(16)
				const dwBufferBytes = this.mem.readU32(pcDesc + 8) || 32768;
				const lpwfxFormat = this.mem.readU32(pcDesc + 16);
				let channels = 1;
				let sampleRate = 22050;
				let bitsPerSample = 16;
				if (lpwfxFormat !== 0) {
					channels = this.mem.readU16(lpwfxFormat + 2) || 1;
					sampleRate = this.mem.readU32(lpwfxFormat + 4) || 22050;
					bitsPerSample = this.mem.readU16(lpwfxFormat + 14) || 16;
				}

				const pcmAddr = this.mem.heapAlloc(dwBufferBytes, true);
				const objAddr = this.mem.heapAlloc(8, true);
				this.mem.writeU32(objAddr, this.dsbVtableAddr);
				this.dsbObjects.set(objAddr, {
					objAddr,
					refCount: 1,
					pcmAddr,
					bufferBytes: dwBufferBytes,
					channels,
					sampleRate,
					bitsPerSample,
					playing: false,
					volume: 0,
					pan: 0,
					playCursor: 0,
				});
				this.mem.writeU32(ppBuf, objAddr);
				this.returnStdcall(cpu, DS_OK, 4);
				return true;
			}

			case 'IDirectSound::GetCaps': {
				const pCaps = this.readArg(cpu, 1);
				if (pCaps !== 0) {
					const dwSize = this.mem.readU32(pCaps);
					if (dwSize >= 20) {
						this.mem.writeU32(pCaps + 4, 0x0000_0fff); // dwFlags
						this.mem.writeU32(pCaps + 8, 8000); // dwMinSecondarySampleRate
						this.mem.writeU32(pCaps + 12, 192000); // dwMaxSecondarySampleRate
						this.mem.writeU32(pCaps + 16, 1); // dwPrimaryBuffers
					}
				}
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSound::GetSpeakerConfig':
			case 'IDirectSound::SetSpeakerConfig':
			case 'IDirectSound::Initialize': {
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSound8::VerifyCertification': {
				const pdwCertified = this.readArg(cpu, 1);
				if (pdwCertified !== 0) this.mem.writeU32(pdwCertified, 0); // DS_CERTIFIED
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSound::Compact': {
				this.returnStdcall(cpu, DS_OK, 1);
				return true;
			}

			case 'IDirectSound::DuplicateSoundBuffer': {
				const srcBuf = this.readArg(cpu, 1);
				const ppOut = this.readArg(cpu, 2);
				const orig = this.dsbObjects.get(srcBuf);
				if (orig && ppOut !== 0) {
					orig.refCount++;
					this.mem.writeU32(ppOut, srcBuf);
					this.returnStdcall(cpu, DS_OK, 3);
				} else {
					this.returnStdcall(cpu, DSERR_GENERIC, 3);
				}
				return true;
			}

			// IDirectSoundBuffer methods
			case 'IDirectSoundBuffer::QueryInterface': {
				const self = this.readArg(cpu, 0);
				const ppv = this.readArg(cpu, 2);
				const dsb = this.dsbObjects.get(self);
				if (dsb && ppv !== 0) {
					dsb.refCount++;
					this.mem.writeU32(ppv, self);
					this.returnStdcall(cpu, DS_OK, 3);
				} else {
					this.returnStdcall(cpu, DSERR_INVALIDPARAM, 3);
				}
				return true;
			}

			case 'IDirectSoundBuffer::AddRef': {
				const self = this.readArg(cpu, 0);
				const dsb = this.dsbObjects.get(self);
				this.returnStdcall(cpu, dsb ? ++dsb.refCount : 1, 1);
				return true;
			}

			case 'IDirectSoundBuffer::Release': {
				const self = this.readArg(cpu, 0);
				const dsb = this.dsbObjects.get(self);
				if (!dsb) {
					this.returnStdcall(cpu, 0, 1);
					return true;
				}
				dsb.refCount = Math.max(0, dsb.refCount - 1);
				if (dsb.refCount === 0) {
					this.dsbObjects.delete(self);
					this.mem.heapFree(dsb.pcmAddr);
					this.mem.heapFree(self);
				}
				this.returnStdcall(cpu, dsb.refCount, 1);
				return true;
			}

			case 'IDirectSoundBuffer::Lock': {
				// (this, dwOffset, dwBytes, ppvAudioPtr1, pdwAudioBytes1, ppvAudioPtr2, pdwAudioBytes2, dwFlags)
				const self = this.readArg(cpu, 0);
				const dwOffset = this.readArg(cpu, 1);
				const dwBytes = this.readArg(cpu, 2);
				const ppv1 = this.readArg(cpu, 3);
				const pdw1 = this.readArg(cpu, 4);
				const ppv2 = this.readArg(cpu, 5);
				const pdw2 = this.readArg(cpu, 6);
				const dwFlags = this.readArg(cpu, 7);
				const dsb = this.dsbObjects.get(self);
				if (!dsb) {
					this.returnStdcall(cpu, DSERR_INVALIDPARAM, 8);
					return true;
				}
				const DSBLOCK_ENTIREBUFFER = 0x0000_0002;
				const offset = (dwFlags & DSBLOCK_ENTIREBUFFER) !== 0 ? 0 : Math.min(dwOffset, dsb.bufferBytes);
				const reqBytes = (dwFlags & DSBLOCK_ENTIREBUFFER) !== 0 ? dsb.bufferBytes : Math.min(dwBytes, dsb.bufferBytes);
				const part1 = Math.min(reqBytes, dsb.bufferBytes - offset);
				const part2 = reqBytes - part1;

				if (ppv1 !== 0) this.mem.writeU32(ppv1, (dsb.pcmAddr + offset) >>> 0);
				if (pdw1 !== 0) this.mem.writeU32(pdw1, part1);
				if (ppv2 !== 0) this.mem.writeU32(ppv2, part2 > 0 ? dsb.pcmAddr : 0);
				if (pdw2 !== 0) this.mem.writeU32(pdw2, part2);
				this.returnStdcall(cpu, DS_OK, 8);
				return true;
			}

			case 'IDirectSoundBuffer::Unlock': {
				// (this, pvAudioPtr1, dwAudioBytes1, pvAudioPtr2, dwAudioBytes2)
				this.returnStdcall(cpu, DS_OK, 5);
				return true;
			}

			case 'IDirectSoundBuffer::Play': {
				// (this, dwReserved1, dwPriority, dwFlags)
				const self = this.readArg(cpu, 0);
				const dsb = this.dsbObjects.get(self);
				if (dsb) {
					dsb.playing = true;
					const raw = this.mem.readBytes(dsb.pcmAddr, dsb.bufferBytes);
					const pcm = pcmBytesToFloat32(raw, dsb.bitsPerSample);
					if (dsb.volume < 0 && pcm.length > 0) {
						const gain = Math.max(0, Math.min(1, Math.pow(10, dsb.volume / 2000)));
						for (let i = 0; i < pcm.length; i++) pcm[i] *= gain;
					}
					if (!this.disposed && this.onAudioPlay && pcm.length > 0) {
						this.onAudioPlay(pcm, dsb.sampleRate, dsb.channels);
					}
				}
				this.returnStdcall(cpu, DS_OK, 4);
				return true;
			}

			case 'IDirectSoundBuffer::Stop': {
				const self = this.readArg(cpu, 0);
				const dsb = this.dsbObjects.get(self);
				if (dsb) dsb.playing = false;
				this.returnStdcall(cpu, DS_OK, 1);
				return true;
			}

			case 'IDirectSoundBuffer::Restore': {
				this.returnStdcall(cpu, DS_OK, 1);
				return true;
			}

			case 'IDirectSoundBuffer::GetStatus': {
				const self = this.readArg(cpu, 0);
				const pdwStatus = this.readArg(cpu, 1);
				const dsb = this.dsbObjects.get(self);
				if (pdwStatus !== 0) {
					this.mem.writeU32(pdwStatus, dsb?.playing ? 1 : 0); // DSBSTATUS_PLAYING
				}
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundBuffer::GetCurrentPosition': {
				const self = this.readArg(cpu, 0);
				const pdwPlay = this.readArg(cpu, 1);
				const pdwWrite = this.readArg(cpu, 2);
				const dsb = this.dsbObjects.get(self);
				if (pdwPlay !== 0) this.mem.writeU32(pdwPlay, dsb?.playCursor ?? 0);
				if (pdwWrite !== 0) this.mem.writeU32(pdwWrite, dsb?.playCursor ?? 0);
				this.returnStdcall(cpu, DS_OK, 3);
				return true;
			}

			case 'IDirectSoundBuffer::SetCurrentPosition': {
				const self = this.readArg(cpu, 0);
				const pos = this.readArg(cpu, 1);
				const dsb = this.dsbObjects.get(self);
				if (dsb) dsb.playCursor = pos % Math.max(1, dsb.bufferBytes);
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundBuffer::SetVolume': {
				const self = this.readArg(cpu, 0);
				const vol = this.readArg(cpu, 1) | 0;
				const dsb = this.dsbObjects.get(self);
				if (dsb) dsb.volume = vol;
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundBuffer::GetVolume': {
				const self = this.readArg(cpu, 0);
				const plVol = this.readArg(cpu, 1);
				const dsb = this.dsbObjects.get(self);
				if (plVol !== 0) this.mem.writeU32(plVol, (dsb?.volume ?? 0) >>> 0);
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundBuffer::SetPan': {
				const self = this.readArg(cpu, 0);
				const pan = this.readArg(cpu, 1) | 0;
				const dsb = this.dsbObjects.get(self);
				if (dsb) dsb.pan = pan;
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundBuffer::GetPan': {
				const self = this.readArg(cpu, 0);
				const plPan = this.readArg(cpu, 1);
				const dsb = this.dsbObjects.get(self);
				if (plPan !== 0) this.mem.writeU32(plPan, (dsb?.pan ?? 0) >>> 0);
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundBuffer::SetFrequency': {
				const self = this.readArg(cpu, 0);
				const freq = this.readArg(cpu, 1);
				const dsb = this.dsbObjects.get(self);
				if (dsb && freq > 0) dsb.sampleRate = freq;
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundBuffer::GetFrequency': {
				const self = this.readArg(cpu, 0);
				const pdwFreq = this.readArg(cpu, 1);
				const dsb = this.dsbObjects.get(self);
				if (pdwFreq !== 0) this.mem.writeU32(pdwFreq, dsb?.sampleRate ?? 22050);
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundBuffer::GetCaps': {
				const self = this.readArg(cpu, 0);
				const pCaps = this.readArg(cpu, 1);
				const dsb = this.dsbObjects.get(self);
				if (dsb && pCaps !== 0) {
					const dwSize = this.mem.readU32(pCaps);
					if (dwSize >= 20) {
						this.mem.writeU32(pCaps + 4, 0x0000_00e0); // DSBCAPS_CTRLFREQUENCY|PAN|VOLUME
						this.mem.writeU32(pCaps + 8, dsb.bufferBytes);
						this.mem.writeU32(pCaps + 12, 0);
						this.mem.writeU32(pCaps + 16, 0);
					}
				}
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundBuffer::SetFormat': {
				const self = this.readArg(cpu, 0);
				const pwfx = this.readArg(cpu, 1);
				const dsb = this.dsbObjects.get(self);
				if (dsb && pwfx !== 0) {
					dsb.channels = this.mem.readU16(pwfx + 2) || dsb.channels;
					dsb.sampleRate = this.mem.readU32(pwfx + 4) || dsb.sampleRate;
					dsb.bitsPerSample = this.mem.readU16(pwfx + 14) || dsb.bitsPerSample;
				}
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundBuffer::Initialize': {
				this.returnStdcall(cpu, DS_OK, 3);
				return true;
			}

			case 'IDirectSoundBuffer::GetFormat': {
				const self = this.readArg(cpu, 0);
				const pwfx = this.readArg(cpu, 1);
				const dwSizeAllocated = this.readArg(cpu, 2) >>> 0;
				const pdwSizeWritten = this.readArg(cpu, 3);
				const dsb = this.dsbObjects.get(self);
				if (dsb && pwfx !== 0 && dwSizeAllocated >= 18) {
					const blockAlign = (dsb.channels * dsb.bitsPerSample) >>> 3;
					this.mem.writeU16(pwfx + 0, WAVE_FORMAT_PCM);
					this.mem.writeU16(pwfx + 2, dsb.channels);
					this.mem.writeU32(pwfx + 4, dsb.sampleRate);
					this.mem.writeU32(pwfx + 8, dsb.sampleRate * blockAlign);
					this.mem.writeU16(pwfx + 12, blockAlign);
					this.mem.writeU16(pwfx + 14, dsb.bitsPerSample);
					this.mem.writeU16(pwfx + 16, 0);
				}
				if (pdwSizeWritten !== 0) this.mem.writeU32(pdwSizeWritten, 18);
				this.returnStdcall(cpu, DS_OK, 4);
				return true;
			}

			case 'IDirectSoundBuffer8::SetFX':
			case 'IDirectSoundBuffer8::AcquireResources': {
				this.returnStdcall(cpu, DS_OK, 4);
				return true;
			}

			case 'IDirectSoundBuffer8::GetObjectInPath': {
				const ppObj = this.readArg(cpu, 4);
				if (ppObj !== 0) this.mem.writeU32(ppObj, 0);
				this.returnStdcall(cpu, DSERR_OBJECTNOTFOUND, 5);
				return true;
			}

			default:
				return false;
		}
	}

	// -------------------------------------------------------------------------
	// avrt.dll (Multimedia Class Scheduler Service)
	// -------------------------------------------------------------------------
	dispatchAvrt(cpu: X86Cpu, fn: string): boolean {
		switch (fn) {
			case 'AvSetMmThreadCharacteristicsA':
			case 'AvSetMmThreadCharacteristicsW': {
				const taskNamePtr = this.readArg(cpu, 0);
				const taskIndexPtr = this.readArg(cpu, 1);
				const taskName = taskNamePtr !== 0
					? (fn === 'AvSetMmThreadCharacteristicsW'
						? this.mem.readWString(taskNamePtr)
						: this.mem.readCString(taskNamePtr))
					: 'Audio';
				const handle = this.nextAvrtHandle;
				this.nextAvrtHandle = (this.nextAvrtHandle + 4) >>> 0;
				this.avrtTasks.set(handle, { handle, taskName, priority: 0 });
				if (taskIndexPtr !== 0) {
					this.mem.writeU32(taskIndexPtr, 0);
				}
				this.mem.setLastError(0);
				this.returnStdcall(cpu, handle, 2);
				return true;
			}

			case 'AvRevertMmThreadCharacteristics': {
				const handle = this.readArg(cpu, 0);
				const existed = this.avrtTasks.delete(handle);
				this.mem.setLastError(0);
				this.returnStdcall(cpu, existed ? 1 : 1, 1);
				return true;
			}

			case 'AvSetMmThreadPriority': {
				const handle = this.readArg(cpu, 0);
				const priority = this.readArg(cpu, 1) | 0;
				const task = this.avrtTasks.get(handle);
				if (task) task.priority = priority;
				this.mem.setLastError(0);
				this.returnStdcall(cpu, 1, 2);
				return true;
			}

			default:
				return false;
		}
	}

	// -------------------------------------------------------------------------
	// mmdevapi.dll (WASAPI IMMDeviceEnumerator / IMMDevice / IAudioClient / IAudioRenderClient)
	// -------------------------------------------------------------------------
	private ensureWasapiVtables(): void {
		if (this.mmEnumVtableAddr === 0) {
			const methods = [
				'IMMDeviceEnumerator::QueryInterface',
				'IMMDeviceEnumerator::AddRef',
				'IMMDeviceEnumerator::Release',
				'IMMDeviceEnumerator::EnumAudioEndpoints',
				'IMMDeviceEnumerator::GetDefaultAudioEndpoint',
				'IMMDeviceEnumerator::GetDevice',
				'IMMDeviceEnumerator::RegisterEndpointNotificationCallback',
				'IMMDeviceEnumerator::UnregisterEndpointNotificationCallback',
			];
			this.mmEnumVtableAddr = this.mem.heapAlloc(methods.length * 4, true);
			for (let i = 0; i < methods.length; i++) {
				const entry = this.imports.register('mmdevapi.dll', methods[i]);
				this.mem.writeU32(this.mmEnumVtableAddr + i * 4, entry.thunkAddr);
			}
		}

		if (this.mmDeviceVtableAddr === 0) {
			const methods = [
				'IMMDevice::QueryInterface',
				'IMMDevice::AddRef',
				'IMMDevice::Release',
				'IMMDevice::Activate',
				'IMMDevice::OpenPropertyStore',
				'IMMDevice::GetId',
				'IMMDevice::GetState',
			];
			this.mmDeviceVtableAddr = this.mem.heapAlloc(methods.length * 4, true);
			for (let i = 0; i < methods.length; i++) {
				const entry = this.imports.register('mmdevapi.dll', methods[i]);
				this.mem.writeU32(this.mmDeviceVtableAddr + i * 4, entry.thunkAddr);
			}
		}

		if (this.audioClientVtableAddr === 0) {
			const methods = [
				'IAudioClient::QueryInterface',
				'IAudioClient::AddRef',
				'IAudioClient::Release',
				'IAudioClient::Initialize',
				'IAudioClient::GetBufferSize',
				'IAudioClient::GetStreamLatency',
				'IAudioClient::GetCurrentPadding',
				'IAudioClient::IsFormatSupported',
				'IAudioClient::GetMixFormat',
				'IAudioClient::GetDevicePeriod',
				'IAudioClient::Start',
				'IAudioClient::Stop',
				'IAudioClient::Reset',
				'IAudioClient::SetEventHandle',
				'IAudioClient::GetService',
			];
			this.audioClientVtableAddr = this.mem.heapAlloc(methods.length * 4, true);
			for (let i = 0; i < methods.length; i++) {
				const entry = this.imports.register('mmdevapi.dll', methods[i]);
				this.mem.writeU32(this.audioClientVtableAddr + i * 4, entry.thunkAddr);
			}
		}

		if (this.audioRenderVtableAddr === 0) {
			const methods = [
				'IAudioRenderClient::QueryInterface',
				'IAudioRenderClient::AddRef',
				'IAudioRenderClient::Release',
				'IAudioRenderClient::GetBuffer',
				'IAudioRenderClient::ReleaseBuffer',
			];
			this.audioRenderVtableAddr = this.mem.heapAlloc(methods.length * 4, true);
			for (let i = 0; i < methods.length; i++) {
				const entry = this.imports.register('mmdevapi.dll', methods[i]);
				this.mem.writeU32(this.audioRenderVtableAddr + i * 4, entry.thunkAddr);
			}
		}
	}

	/**
	 * Allocates an IMMDeviceEnumerator COM object in guest memory so ole32!CoCreateInstance
	 * can instantiate WASAPI cleanly for CLSID_MMDeviceEnumerator.
	 */
	createMMDeviceEnumerator(): number {
		this.ensureWasapiVtables();
		const objAddr = this.mem.heapAlloc(8, true);
		this.mem.writeU32(objAddr, this.mmEnumVtableAddr);
		this.mmEnumObjects.set(objAddr, { objAddr, refCount: 1 });
		return objAddr;
	}

	private createMMDevice(): number {
		this.ensureWasapiVtables();
		const objAddr = this.mem.heapAlloc(8, true);
		this.mem.writeU32(objAddr, this.mmDeviceVtableAddr);
		this.mmDeviceObjects.set(objAddr, { objAddr, refCount: 1 });
		return objAddr;
	}

	private createAudioClient(): number {
		this.ensureWasapiVtables();
		const objAddr = this.mem.heapAlloc(8, true);
		this.mem.writeU32(objAddr, this.audioClientVtableAddr);
		this.audioClientObjects.set(objAddr, {
			objAddr,
			refCount: 1,
			channels: 2,
			sampleRate: 48000,
			bitsPerSample: 32,
			isFloat: true,
			blockAlign: 8,
			bufferFrames: 2048,
			renderBufAddr: 0,
			renderBufBytes: 0,
			started: false,
			eventHandle: 0,
		});
		return objAddr;
	}

	private createAudioRenderClient(clientAddr: number): number {
		this.ensureWasapiVtables();
		const objAddr = this.mem.heapAlloc(8, true);
		this.mem.writeU32(objAddr, this.audioRenderVtableAddr);
		this.audioRenderObjects.set(objAddr, { objAddr, refCount: 1, clientAddr });
		return objAddr;
	}

	dispatchMmdevapi(cpu: X86Cpu, fn: string): boolean {
		switch (fn) {
			// IMMDeviceEnumerator
			case 'IMMDeviceEnumerator::QueryInterface': {
				const self = this.readArg(cpu, 0);
				const ppv = this.readArg(cpu, 2);
				const obj = this.mmEnumObjects.get(self);
				if (obj && ppv !== 0) {
					obj.refCount++;
					this.mem.writeU32(ppv, self);
					this.returnStdcall(cpu, S_OK, 3);
				} else {
					this.returnStdcall(cpu, E_NOINTERFACE, 3);
				}
				return true;
			}

			case 'IMMDeviceEnumerator::AddRef': {
				const obj = this.mmEnumObjects.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, obj ? ++obj.refCount : 1, 1);
				return true;
			}

			case 'IMMDeviceEnumerator::Release': {
				const self = this.readArg(cpu, 0);
				const obj = this.mmEnumObjects.get(self);
				if (!obj) {
					this.returnStdcall(cpu, 0, 1);
					return true;
				}
				obj.refCount = Math.max(0, obj.refCount - 1);
				if (obj.refCount === 0) {
					this.mmEnumObjects.delete(self);
					this.mem.heapFree(self);
				}
				this.returnStdcall(cpu, obj.refCount, 1);
				return true;
			}

			case 'IMMDeviceEnumerator::EnumAudioEndpoints': {
				const ppDevices = this.readArg(cpu, 3);
				if (ppDevices !== 0) this.mem.writeU32(ppDevices, 0);
				this.returnStdcall(cpu, E_NOTIMPL, 4);
				return true;
			}

			case 'IMMDeviceEnumerator::GetDefaultAudioEndpoint': {
				const ppEndpoint = this.readArg(cpu, 3);
				if (ppEndpoint === 0) {
					this.returnStdcall(cpu, E_POINTER, 4);
					return true;
				}
				this.mem.writeU32(ppEndpoint, this.createMMDevice());
				this.returnStdcall(cpu, S_OK, 4);
				return true;
			}

			case 'IMMDeviceEnumerator::GetDevice': {
				const ppDevice = this.readArg(cpu, 2);
				if (ppDevice === 0) {
					this.returnStdcall(cpu, E_POINTER, 3);
					return true;
				}
				this.mem.writeU32(ppDevice, this.createMMDevice());
				this.returnStdcall(cpu, S_OK, 3);
				return true;
			}

			case 'IMMDeviceEnumerator::RegisterEndpointNotificationCallback':
			case 'IMMDeviceEnumerator::UnregisterEndpointNotificationCallback': {
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}

			// IMMDevice
			case 'IMMDevice::QueryInterface': {
				const self = this.readArg(cpu, 0);
				const ppv = this.readArg(cpu, 2);
				const obj = this.mmDeviceObjects.get(self);
				if (obj && ppv !== 0) {
					obj.refCount++;
					this.mem.writeU32(ppv, self);
					this.returnStdcall(cpu, S_OK, 3);
				} else {
					this.returnStdcall(cpu, E_NOINTERFACE, 3);
				}
				return true;
			}

			case 'IMMDevice::AddRef': {
				const obj = this.mmDeviceObjects.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, obj ? ++obj.refCount : 1, 1);
				return true;
			}

			case 'IMMDevice::Release': {
				const self = this.readArg(cpu, 0);
				const obj = this.mmDeviceObjects.get(self);
				if (!obj) {
					this.returnStdcall(cpu, 0, 1);
					return true;
				}
				obj.refCount = Math.max(0, obj.refCount - 1);
				if (obj.refCount === 0) {
					this.mmDeviceObjects.delete(self);
					this.mem.heapFree(self);
				}
				this.returnStdcall(cpu, obj.refCount, 1);
				return true;
			}

			case 'IMMDevice::Activate': {
				// (this, iid, dwClsCtx, pActivationParams, ppInterface)
				const ppInterface = this.readArg(cpu, 4);
				if (ppInterface === 0) {
					this.returnStdcall(cpu, E_POINTER, 5);
					return true;
				}
				this.mem.writeU32(ppInterface, this.createAudioClient());
				this.returnStdcall(cpu, S_OK, 5);
				return true;
			}

			case 'IMMDevice::OpenPropertyStore': {
				const ppProps = this.readArg(cpu, 2);
				if (ppProps !== 0) this.mem.writeU32(ppProps, 0);
				this.returnStdcall(cpu, E_NOTIMPL, 3);
				return true;
			}

			case 'IMMDevice::GetId': {
				const ppstrId = this.readArg(cpu, 1);
				if (ppstrId === 0) {
					this.returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				const idStr = '{0.0.0.00000000}.{vibeos-default-render}';
				const ptr = this.mem.heapAlloc((idStr.length + 1) * 2, true);
				this.mem.writeWString(ptr, idStr);
				this.mem.writeU32(ppstrId, ptr);
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}

			case 'IMMDevice::GetState': {
				const pdwState = this.readArg(cpu, 1);
				if (pdwState === 0) {
					this.returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				this.mem.writeU32(pdwState, 1); // DEVICE_STATE_ACTIVE
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}

			// IAudioClient
			case 'IAudioClient::QueryInterface': {
				const self = this.readArg(cpu, 0);
				const ppv = this.readArg(cpu, 2);
				const obj = this.audioClientObjects.get(self);
				if (obj && ppv !== 0) {
					obj.refCount++;
					this.mem.writeU32(ppv, self);
					this.returnStdcall(cpu, S_OK, 3);
				} else {
					this.returnStdcall(cpu, E_NOINTERFACE, 3);
				}
				return true;
			}

			case 'IAudioClient::AddRef': {
				const obj = this.audioClientObjects.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, obj ? ++obj.refCount : 1, 1);
				return true;
			}

			case 'IAudioClient::Release': {
				const self = this.readArg(cpu, 0);
				const obj = this.audioClientObjects.get(self);
				if (!obj) {
					this.returnStdcall(cpu, 0, 1);
					return true;
				}
				obj.refCount = Math.max(0, obj.refCount - 1);
				if (obj.refCount === 0) {
					if (obj.renderBufAddr !== 0) this.mem.heapFree(obj.renderBufAddr);
					this.audioClientObjects.delete(self);
					this.mem.heapFree(self);
				}
				this.returnStdcall(cpu, obj.refCount, 1);
				return true;
			}

			case 'IAudioClient::Initialize': {
				// (this, ShareMode, StreamFlags, hnsBufferDuration(8B), hnsPeriodicity(8B), pFormat, AudioSessionGuid) = 9 DWORDs
				const self = this.readArg(cpu, 0);
				const pFormat = this.readArg(cpu, 7);
				const client = this.audioClientObjects.get(self);
				if (!client) {
					this.returnStdcall(cpu, DSERR_INVALIDPARAM, 9);
					return true;
				}
				if (pFormat !== 0) {
					const formatTag = this.mem.readU16(pFormat + 0);
					const channels = this.mem.readU16(pFormat + 2) || 2;
					const sampleRate = this.mem.readU32(pFormat + 4) || 48000;
					const blockAlign = this.mem.readU16(pFormat + 12) || 8;
					const bitsPerSample = this.mem.readU16(pFormat + 14) || 32;
					let isFloat = formatTag === WAVE_FORMAT_IEEE_FLOAT;
					if (formatTag === WAVE_FORMAT_EXTENSIBLE) {
						// SubFormat GUID first DWORD: 3 = KSDATAFORMAT_SUBTYPE_IEEE_FLOAT, 1 = PCM
						const subFmt = this.mem.readU32(pFormat + 24);
						isFloat = subFmt === WAVE_FORMAT_IEEE_FLOAT;
					}
					client.channels = channels;
					client.sampleRate = sampleRate;
					client.bitsPerSample = bitsPerSample;
					client.isFloat = isFloat;
					client.blockAlign = blockAlign || ((channels * bitsPerSample) >>> 3) || 4;
				}
				this.returnStdcall(cpu, S_OK, 9);
				return true;
			}

			case 'IAudioClient::GetBufferSize': {
				const self = this.readArg(cpu, 0);
				const pFrames = this.readArg(cpu, 1);
				const client = this.audioClientObjects.get(self);
				if (pFrames !== 0) this.mem.writeU32(pFrames, client?.bufferFrames ?? 2048);
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}

			case 'IAudioClient::GetStreamLatency': {
				const pLatency = this.readArg(cpu, 1);
				if (pLatency !== 0) this.mem.writeU64(pLatency, 100_000n); // 10ms in 100ns units
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}

			case 'IAudioClient::GetCurrentPadding': {
				const pPadding = this.readArg(cpu, 1);
				if (pPadding !== 0) this.mem.writeU32(pPadding, 0);
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}

			case 'IAudioClient::IsFormatSupported': {
				const ppClosest = this.readArg(cpu, 3);
				if (ppClosest !== 0) this.mem.writeU32(ppClosest, 0);
				this.returnStdcall(cpu, S_OK, 4);
				return true;
			}

			case 'IAudioClient::GetMixFormat': {
				const ppFormat = this.readArg(cpu, 1);
				if (ppFormat === 0) {
					this.returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				// WAVEFORMATEXTENSIBLE (40 bytes): 48kHz, stereo, 32-bit IEEE float
				const wfx = this.mem.heapAlloc(40, true);
				this.mem.writeU16(wfx + 0, WAVE_FORMAT_EXTENSIBLE);
				this.mem.writeU16(wfx + 2, 2); // nChannels
				this.mem.writeU32(wfx + 4, 48000); // nSamplesPerSec
				this.mem.writeU32(wfx + 8, 48000 * 8); // nAvgBytesPerSec
				this.mem.writeU16(wfx + 12, 8); // nBlockAlign
				this.mem.writeU16(wfx + 14, 32); // wBitsPerSample
				this.mem.writeU16(wfx + 16, 22); // cbSize
				this.mem.writeU16(wfx + 18, 32); // wValidBitsPerSample
				this.mem.writeU32(wfx + 20, 3); // dwChannelMask (FL | FR)
				// KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: {00000003-0000-0010-8000-00aa00389b71}
				this.mem.writeU32(wfx + 24, 3);
				this.mem.writeU16(wfx + 28, 0);
				this.mem.writeU16(wfx + 30, 0x0010);
				this.mem.writeBytes(wfx + 32, new Uint8Array([0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71]));
				this.mem.writeU32(ppFormat, wfx);
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}

			case 'IAudioClient::GetDevicePeriod': {
				const pDefault = this.readArg(cpu, 1);
				const pMinimum = this.readArg(cpu, 2);
				if (pDefault !== 0) this.mem.writeU64(pDefault, 100_000n); // 10ms
				if (pMinimum !== 0) this.mem.writeU64(pMinimum, 30_000n); // 3ms
				this.returnStdcall(cpu, S_OK, 3);
				return true;
			}

			case 'IAudioClient::Start': {
				const client = this.audioClientObjects.get(this.readArg(cpu, 0));
				if (client) client.started = true;
				this.returnStdcall(cpu, S_OK, 1);
				return true;
			}

			case 'IAudioClient::Stop': {
				const client = this.audioClientObjects.get(this.readArg(cpu, 0));
				if (client) client.started = false;
				this.returnStdcall(cpu, S_OK, 1);
				return true;
			}

			case 'IAudioClient::Reset': {
				this.returnStdcall(cpu, S_OK, 1);
				return true;
			}

			case 'IAudioClient::SetEventHandle': {
				const client = this.audioClientObjects.get(this.readArg(cpu, 0));
				if (client) client.eventHandle = this.readArg(cpu, 1);
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}

			case 'IAudioClient::GetService': {
				const self = this.readArg(cpu, 0);
				const ppv = this.readArg(cpu, 2);
				if (ppv === 0) {
					this.returnStdcall(cpu, E_POINTER, 3);
					return true;
				}
				this.mem.writeU32(ppv, this.createAudioRenderClient(self));
				this.returnStdcall(cpu, S_OK, 3);
				return true;
			}

			// IAudioRenderClient
			case 'IAudioRenderClient::QueryInterface': {
				const self = this.readArg(cpu, 0);
				const ppv = this.readArg(cpu, 2);
				const obj = this.audioRenderObjects.get(self);
				if (obj && ppv !== 0) {
					obj.refCount++;
					this.mem.writeU32(ppv, self);
					this.returnStdcall(cpu, S_OK, 3);
				} else {
					this.returnStdcall(cpu, E_NOINTERFACE, 3);
				}
				return true;
			}

			case 'IAudioRenderClient::AddRef': {
				const obj = this.audioRenderObjects.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, obj ? ++obj.refCount : 1, 1);
				return true;
			}

			case 'IAudioRenderClient::Release': {
				const self = this.readArg(cpu, 0);
				const obj = this.audioRenderObjects.get(self);
				if (!obj) {
					this.returnStdcall(cpu, 0, 1);
					return true;
				}
				obj.refCount = Math.max(0, obj.refCount - 1);
				if (obj.refCount === 0) {
					this.audioRenderObjects.delete(self);
					this.mem.heapFree(self);
				}
				this.returnStdcall(cpu, obj.refCount, 1);
				return true;
			}

			case 'IAudioRenderClient::GetBuffer': {
				const self = this.readArg(cpu, 0);
				const numFrames = this.readArg(cpu, 1) >>> 0;
				const ppData = this.readArg(cpu, 2);
				const render = this.audioRenderObjects.get(self);
				const client = render ? this.audioClientObjects.get(render.clientAddr) : undefined;
				if (!client || ppData === 0) {
					this.returnStdcall(cpu, DSERR_INVALIDPARAM, 3);
					return true;
				}
				const needBytes = Math.max(64, numFrames * client.blockAlign);
				if (client.renderBufAddr === 0 || client.renderBufBytes < needBytes) {
					if (client.renderBufAddr !== 0) this.mem.heapFree(client.renderBufAddr);
					client.renderBufAddr = this.mem.heapAlloc(needBytes, true);
					client.renderBufBytes = needBytes;
				}
				this.mem.writeU32(ppData, client.renderBufAddr);
				this.returnStdcall(cpu, S_OK, 3);
				return true;
			}

			case 'IAudioRenderClient::ReleaseBuffer': {
				const self = this.readArg(cpu, 0);
				const numFrames = this.readArg(cpu, 1) >>> 0;
				const dwFlags = this.readArg(cpu, 2);
				const render = this.audioRenderObjects.get(self);
				const client = render ? this.audioClientObjects.get(render.clientAddr) : undefined;
				if (!client) {
					this.returnStdcall(cpu, DSERR_INVALIDPARAM, 3);
					return true;
				}
				if (numFrames > 0 && (dwFlags & AUDCLNT_BUFFERFLAGS_SILENT) === 0 && client.renderBufAddr !== 0) {
					const byteCount = Math.min(numFrames * client.blockAlign, client.renderBufBytes);
					const raw = this.mem.readBytes(client.renderBufAddr, byteCount);
					const pcm = pcmBytesToFloat32(raw, client.bitsPerSample, client.isFloat);
					if (!this.disposed && this.onAudioPlay && pcm.length > 0) {
						this.onAudioPlay(pcm, client.sampleRate, client.channels);
					}
				}
				this.returnStdcall(cpu, S_OK, 3);
				return true;
			}

			default:
				return false;
		}
	}
}
