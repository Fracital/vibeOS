// Win32 Multimedia (winmm.dll) and DirectSound (dsound.dll) HLE audio subsystem.
// Parses RIFF/WAVE PCM (8-bit unsigned & 16-bit signed, mono/stereo), implements
// PlaySoundA/W, waveOut*, timeGetTime, and a COM vtable shim for DirectSoundCreate
// + IDirectSound + IDirectSoundBuffer, emitting typed Float32Array PCM events for WebAudio.

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';
import type { HleImportRegistry } from './peLoader';

export type OnAudioPlayCallback = (pcm: Float32Array, sampleRate: number, channels: number) => void;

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

// DirectSound return codes
const DS_OK = 0;
const DSERR_INVALIDPARAM = 0x8007_0057;
const DSERR_GENERIC = 0x8000_4005;

interface WaveOutDevice {
	handle: number;
	channels: number;
	sampleRate: number;
	bitsPerSample: number;
	volume: number;
	paused: boolean;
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

export function pcmBytesToFloat32(bytes: Uint8Array, bitsPerSample: number): Float32Array {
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
	private readonly onAudioPlay?: OnAudioPlayCallback;
	private readonly startTimeMs: number;
	private virtualTimeOffsetMs = 0;

	advanceVirtualTime(ms: number): void {
		if (ms > 0) {
			this.virtualTimeOffsetMs += Math.min(ms, 60_000);
		}
	}

	private nextWaveOutHandle = 0x0007_0010;
	private readonly waveOutDevs = new Map<number, WaveOutDevice>();

	private dsVtableAddr = 0;
	private dsbVtableAddr = 0;
	private readonly dsObjects = new Map<number, DirectSoundObject>();
	private readonly dsbObjects = new Map<number, DirectSoundBufferObject>();

	constructor(
		mem: GuestMemory,
		imports: HleImportRegistry,
		options: { onAudioPlay?: OnAudioPlayCallback; startTimeMs?: number } = {},
	) {
		this.mem = mem;
		this.imports = imports;
		this.onAudioPlay = options.onAudioPlay;
		this.startTimeMs = options.startTimeMs ?? Date.now();
	}

	private readArg(cpu: X86Cpu, index: number): number {
		return this.mem.readU32((cpu.esp + 4 + index * 4) >>> 0);
	}

	private returnStdcall(cpu: X86Cpu, retVal: number, argCount: number): void {
		const retAddr = this.mem.readU32(cpu.esp);
		cpu.esp = (cpu.esp + 4 + argCount * 4) >>> 0;
		cpu.eax = retVal >>> 0;
		cpu.eip = retAddr;
	}

	playWaveBytes(bytes: Uint8Array): boolean {
		const parsed = parseWavePcm(bytes);
		if (!parsed) return false;
		if (this.onAudioPlay && parsed.pcm.length > 0) {
			this.onAudioPlay(parsed.pcm, parsed.sampleRate, parsed.channels);
		}
		return true;
	}

	playTone(freqHz: number, durationMs: number): void {
		if (!this.onAudioPlay) return;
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
				// arg 1 = uDeviceID
				const pwfx = this.readArg(cpu, 2);
				// arg 3 = dwCallback, arg 4 = dwInstance, arg 5 = fdwOpen
				let channels = 1;
				let sampleRate = 22050;
				let bitsPerSample = 16;
				if (pwfx !== 0) {
					channels = this.mem.readU16(pwfx + 2) || 1;
					sampleRate = this.mem.readU32(pwfx + 4) || 22050;
					bitsPerSample = this.mem.readU16(pwfx + 14) || 16;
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
				});
				if (phwo !== 0) {
					this.mem.writeU32(phwo, handle);
				}
				this.returnStdcall(cpu, 0, 6); // MMSYSERR_NOERROR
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
					if (this.onAudioPlay && pcm.length > 0) {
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
				this.returnStdcall(cpu, this.waveOutDevs.has(hwo) ? 0 : 5, 1);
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
				const pwoc = this.readArg(cpu, 1);
				const cbwoc = this.readArg(cpu, 2) >>> 0;
				const isWide = fn === 'waveOutGetDevCapsW';
				if (pwoc !== 0 && cbwoc >= 8) {
					this.mem.zero(pwoc, cbwoc);
					this.mem.writeU16(pwoc + 0, 1); // wMid
					this.mem.writeU16(pwoc + 2, 1); // wPid
					this.mem.writeU32(pwoc + 4, 0x0100); // vDriverVersion
					if (cbwoc >= (isWide ? 72 : 40)) {
						if (isWide) {
							this.mem.writeWString(pwoc + 8, 'vibeOS WaveOut', 32);
						} else {
							this.mem.writeCString(pwoc + 8, 'vibeOS WaveOut', 32);
						}
					}
					const fmtOff = isWide ? 72 : 40;
					if (cbwoc >= fmtOff + 12) {
						this.mem.writeU32(pwoc + fmtOff, 0x0000_0fff); // dwFormats (all PCM)
						this.mem.writeU16(pwoc + fmtOff + 4, 2); // wChannels = stereo
						this.mem.writeU32(pwoc + fmtOff + 8, 0x0004); // dwSupport = WAVECAPS_VOLUME
					}
				}
				this.returnStdcall(cpu, 0, 3); // MMSYSERR_NOERROR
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
			case 'mixerGetLineInfoW':
			case 'mixerGetLineControlsA':
			case 'mixerGetLineControlsW':
			case 'mixerGetControlDetailsA':
			case 'mixerGetControlDetailsW':
			case 'mixerSetControlDetails': {
				this.returnStdcall(cpu, 0, 3);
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
				const pmmt = this.readArg(cpu, 1);
				const cbmmt = this.readArg(cpu, 2) >>> 0;
				if (pmmt !== 0 && cbmmt > 0) this.mem.zero(pmmt, cbmmt);
				this.returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'mciSendCommandA':
			case 'mciSendCommandW': {
				this.returnStdcall(cpu, 0, 4);
				return true;
			}

			case 'mciSendStringA':
			case 'mciSendStringW': {
				this.returnStdcall(cpu, 0, 4);
				return true;
			}

			case 'mciGetErrorStringA':
			case 'mciGetErrorStringW': {
				this.returnStdcall(cpu, 1, 3);
				return true;
			}

			case 'timeSetEvent': {
				this.returnStdcall(cpu, 1, 5);
				return true;
			}

			case 'timeKillEvent': {
				this.returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'timeBeginPeriod':
			case 'timeEndPeriod': {
				this.returnStdcall(cpu, 0, 1);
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
			];
			this.dsbVtableAddr = this.mem.heapAlloc(dsbMethods.length * 4, true);
			for (let i = 0; i < dsbMethods.length; i++) {
				const entry = this.imports.register('dsound.dll', dsbMethods[i]);
				this.mem.writeU32(this.dsbVtableAddr + i * 4, entry.thunkAddr);
			}
		}
	}

	dispatchDsound(cpu: X86Cpu, fn: string): boolean {
		switch (fn) {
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

			case 'IDirectSound::GetCaps':
			case 'IDirectSound::GetSpeakerConfig':
			case 'IDirectSound::SetSpeakerConfig':
			case 'IDirectSound::Initialize': {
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
					if (this.onAudioPlay && pcm.length > 0) {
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

			case 'IDirectSoundBuffer::GetCaps':
			case 'IDirectSoundBuffer::SetFormat': {
				this.returnStdcall(cpu, DS_OK, 2);
				return true;
			}

			case 'IDirectSoundBuffer::Initialize': {
				this.returnStdcall(cpu, DS_OK, 3);
				return true;
			}

			case 'IDirectSoundBuffer::GetFormat': {
				this.returnStdcall(cpu, DS_OK, 4);
				return true;
			}

			default:
				return false;
		}
	}
}
