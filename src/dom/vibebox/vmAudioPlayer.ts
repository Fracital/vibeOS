// WebAudio stereo PCM playback player for vibeBox VM engines (Rust WASM and legacy TS).
// Buffers short interleaved stereo chunks with bounded scheduling lead so audio stays
// responsive without drifting behind after tab backgrounding or CPU stalls.

export const DEFAULT_VM_AUDIO_SAMPLE_RATE = 44100;
export const DEFAULT_TARGET_LEAD_SEC = 0.06;
export const DEFAULT_MAX_AHEAD_SEC = 0.12;

export interface StereoFloat32Channels {
	left: Float32Array;
	right: Float32Array;
}

export interface AudioBufferLike {
	getChannelData(channel: number): Float32Array;
}

export interface AudioBufferSourceNodeLike {
	buffer: AudioBufferLike | null;
	onended: (() => void) | null;
	connect(destination: unknown): void;
	disconnect(): void;
	start(when?: number): void;
	stop(when?: number): void;
}

export interface AudioContextLike {
	readonly currentTime: number;
	readonly state: string;
	readonly destination: unknown;
	createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBufferLike;
	createBufferSource(): AudioBufferSourceNodeLike;
	resume(): Promise<void>;
	close(): Promise<void>;
}

export interface VmAudioPlayerOptions {
	sampleRate?: number;
	targetLeadSec?: number;
	maxAheadSec?: number;
	createContext?: (sampleRate: number) => AudioContextLike | null;
	now?: () => number;
}

export function int16StereoToFloat32Channels(pcm: Int16Array): StereoFloat32Channels {
	const frames = pcm.length >>> 1;
	const left = new Float32Array(frames);
	const right = new Float32Array(frames);
	for (let i = 0; i < frames; i++) {
		const l = pcm[i * 2];
		const r = pcm[i * 2 + 1];
		left[i] = l < 0 ? l / 32768 : l / 32767;
		right[i] = r < 0 ? r / 32768 : r / 32767;
	}
	return { left, right };
}

export function float32InterleavedToChannels(pcm: Float32Array): StereoFloat32Channels {
	const frames = pcm.length >>> 1;
	const left = new Float32Array(frames);
	const right = new Float32Array(frames);
	for (let i = 0; i < frames; i++) {
		const l = pcm[i * 2];
		const r = pcm[i * 2 + 1];
		left[i] = Number.isFinite(l) ? (l > 1 ? 1 : l < -1 ? -1 : l) : 0;
		right[i] = Number.isFinite(r) ? (r > 1 ? 1 : r < -1 ? -1 : r) : 0;
	}
	return { left, right };
}

export function isSilentPcm(pcm: Int16Array | Float32Array, threshold = 0): boolean {
	if (pcm.length === 0) return true;
	if (threshold <= 0) {
		for (let i = 0; i < pcm.length; i++) {
			const s = pcm[i];
			if (s !== 0 && Number.isFinite(s)) return false;
		}
		return true;
	}
	for (let i = 0; i < pcm.length; i++) {
		const s = pcm[i];
		if (Number.isFinite(s) && Math.abs(s) > threshold) return false;
	}
	return true;
}

// Returns the WebAudio timestamp to schedule the next chunk at, or null when the queue
// has drifted past maxAheadSec and the chunk should be dropped to bound latency.
export function clampScheduleTime(
	currentTime: number,
	nextPlayTime: number,
	targetLeadSec = DEFAULT_TARGET_LEAD_SEC,
	maxAheadSec = DEFAULT_MAX_AHEAD_SEC
): number | null {
	const now = Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : 0;
	if (!Number.isFinite(nextPlayTime)) {
		return now + targetLeadSec;
	}
	const lead = nextPlayTime - now;
	if (lead > maxAheadSec) {
		return null;
	}
	if (lead < 0) {
		return now + targetLeadSec;
	}
	return nextPlayTime;
}

function defaultCreateAudioContext(sampleRate: number): AudioContextLike | null {
	const g = globalThis as {
		AudioContext?: new (opts?: { sampleRate?: number }) => AudioContextLike;
		webkitAudioContext?: new (opts?: { sampleRate?: number }) => AudioContextLike;
	};
	const Ctor = g.AudioContext ?? g.webkitAudioContext;
	if (typeof Ctor !== 'function') return null;
	try {
		return new Ctor({ sampleRate });
	} catch {
		try {
			return new Ctor();
		} catch {
			return null;
		}
	}
}

export class VmAudioPlayer {
	private readonly defaultSampleRate: number;
	private readonly targetLeadSec: number;
	private readonly maxAheadSec: number;
	private readonly createContext: (sampleRate: number) => AudioContextLike | null;
	private readonly now: () => number;

	private ctx: AudioContextLike | null = null;
	private muted = true;
	private disposed = false;
	private nextPlayTime = 0;
	private lastEndMs = 0;
	private readonly activeSources = new Set<AudioBufferSourceNodeLike>();

	constructor(options: VmAudioPlayerOptions = {}) {
		this.defaultSampleRate = options.sampleRate ?? DEFAULT_VM_AUDIO_SAMPLE_RATE;
		this.targetLeadSec = options.targetLeadSec ?? DEFAULT_TARGET_LEAD_SEC;
		this.maxAheadSec = options.maxAheadSec ?? DEFAULT_MAX_AHEAD_SEC;
		this.createContext = options.createContext ?? defaultCreateAudioContext;
		this.now = options.now ?? (() => Date.now());
	}

	private ensureContext(sampleRate: number): AudioContextLike | null {
		if (this.disposed) return null;
		if (this.ctx) return this.ctx;
		const created = this.createContext(sampleRate);
		if (!created) return null;
		this.ctx = created;
		this.nextPlayTime = 0;
		return created;
	}

	unlock(): void {
		if (this.disposed || this.muted) return;
		const ctx = this.ensureContext(this.defaultSampleRate);
		if (!ctx || ctx.state !== 'suspended') return;
		try {
			const res = ctx.resume();
			if (res && typeof res.catch === 'function') {
				res.catch(() => {
					// Browser autoplay policy rejected resume before user activation.
				});
			}
		} catch {
			// Ignore synchronous resume failures in restricted contexts.
		}
	}

	setMuted(muted: boolean): void {
		const next = Boolean(muted);
		if (next === this.muted) return;
		this.muted = next;
		if (next) {
			this.clearQueue();
		} else {
			this.unlock();
		}
	}

	isMuted(): boolean {
		return this.muted;
	}

	isPlaying(): boolean {
		return !this.disposed && !this.muted && this.now() < this.lastEndMs;
	}

	clearQueue(): void {
		this.nextPlayTime = 0;
		this.lastEndMs = 0;
		for (const node of this.activeSources) {
			node.onended = null;
			try {
				node.stop();
			} catch {
				// Node may already have stopped.
			}
			try {
				node.disconnect();
			} catch {
				// Node may already be disconnected.
			}
		}
		this.activeSources.clear();
	}

	enqueueInt16Stereo(pcm: Int16Array, sampleRate = this.defaultSampleRate): boolean {
		if (this.disposed || this.muted || pcm.length < 2 || isSilentPcm(pcm)) return false;
		const { left, right } = int16StereoToFloat32Channels(pcm);
		return this.scheduleChannels(left, right, sampleRate);
	}

	enqueueFloat32Interleaved(pcm: Float32Array, sampleRate = this.defaultSampleRate): boolean {
		if (this.disposed || this.muted || pcm.length < 2 || isSilentPcm(pcm)) return false;
		const { left, right } = float32InterleavedToChannels(pcm);
		return this.scheduleChannels(left, right, sampleRate);
	}

	enqueueFloat32Channels(channels: StereoFloat32Channels, sampleRate = this.defaultSampleRate): boolean {
		if (this.disposed || this.muted) return false;
		const { left, right } = channels;
		if (left.length === 0 || right.length === 0) return false;
		if (isSilentPcm(left) && isSilentPcm(right)) return false;
		return this.scheduleChannels(left, right, sampleRate);
	}

	enqueueBuffer(
		buffer: ArrayBuffer,
		sampleRate = this.defaultSampleRate,
		format: 'f32' | 'i16' = 'f32'
	): boolean {
		if (this.disposed || this.muted || buffer.byteLength === 0) return false;
		if (format === 'i16') {
			const usableBytes = buffer.byteLength & ~1;
			if (usableBytes < 4) return false;
			return this.enqueueInt16Stereo(new Int16Array(buffer, 0, usableBytes >>> 1), sampleRate);
		}
		const usableBytes = buffer.byteLength & ~3;
		if (usableBytes < 8) return false;
		return this.enqueueFloat32Interleaved(new Float32Array(buffer, 0, usableBytes >>> 2), sampleRate);
	}

	private scheduleChannels(left: Float32Array, right: Float32Array, sampleRate: number): boolean {
		const frames = Math.min(left.length, right.length);
		if (frames <= 0) return false;
		const rate = Number.isFinite(sampleRate) && sampleRate >= 4000 ? sampleRate : this.defaultSampleRate;
		const ctx = this.ensureContext(rate);
		if (!ctx) return false;
		if (ctx.state === 'closed') return false;
		if (ctx.state === 'suspended') {
			try {
				const res = ctx.resume();
				if (res && typeof res.catch === 'function') {
					res.catch(() => {});
				}
			} catch {
				// Keep waiting for a user gesture to unlock audio.
			}
			if (ctx.state === 'suspended') return false;
		}

		const startTime = clampScheduleTime(
			ctx.currentTime,
			this.nextPlayTime,
			this.targetLeadSec,
			this.maxAheadSec
		);
		if (startTime === null) return false;

		let audioBuffer: AudioBufferLike;
		let source: AudioBufferSourceNodeLike;
		try {
			audioBuffer = ctx.createBuffer(2, frames, rate);
			audioBuffer.getChannelData(0).set(left.length === frames ? left : left.subarray(0, frames));
			audioBuffer.getChannelData(1).set(right.length === frames ? right : right.subarray(0, frames));
			source = ctx.createBufferSource();
			source.buffer = audioBuffer;
			source.connect(ctx.destination);
		} catch {
			return false;
		}

		this.activeSources.add(source);
		source.onended = () => {
			source.onended = null;
			this.activeSources.delete(source);
			try {
				source.disconnect();
			} catch {
				// Ignore disconnect errors after playback finishes.
			}
		};

		try {
			source.start(startTime);
		} catch {
			this.activeSources.delete(source);
			try {
				source.disconnect();
			} catch {
				// Ignore disconnect errors on failed start.
			}
			return false;
		}

		const durationSec = frames / rate;
		this.nextPlayTime = startTime + durationSec;
		const endMs = this.now() + Math.max(0, (this.nextPlayTime - ctx.currentTime) * 1000);
		if (endMs > this.lastEndMs) {
			this.lastEndMs = endMs;
		}
		return true;
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.clearQueue();
		const ctx = this.ctx;
		this.ctx = null;
		if (ctx) {
			try {
				const res = ctx.close();
				if (res && typeof res.catch === 'function') {
					res.catch(() => {});
				}
			} catch {
				// Ignore close errors during teardown.
			}
		}
	}
}
