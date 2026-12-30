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
	readonly sampleRate?: number;
	readonly destination: unknown;
	readonly audioWorklet?: { addModule(url: string): Promise<void> };
	createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBufferLike;
	createBufferSource(): AudioBufferSourceNodeLike;
	resume(): Promise<void>;
	close(): Promise<void>;
}

const WORKLET_PROCESSOR_NAME = 'vibebox-audio-player';
const RING_HEADER_INT32S = 4;
const RING_HEADER_BYTES = RING_HEADER_INT32S * 4;
const RING_CAPACITY_FRAMES = 16384; // Power of 2 (~341 ms at 48 kHz, ~371 ms at 44.1 kHz).
const CTRL_WRITE = 0;
const CTRL_READ = 1;
const CTRL_MUTED = 2;

const WORKLET_SOURCE = `
class VibeBoxAudioPlayerProcessor extends AudioWorkletProcessor {
	constructor(options) {
		super();
		const opts = (options && options.processorOptions) || {};
		this.ctrl = new Int32Array(opts.sab, 0, ${RING_HEADER_INT32S});
		this.pcm = new Float32Array(opts.sab, ${RING_HEADER_BYTES}, opts.capacityFrames * 2);
		this.mask = (opts.capacityFrames - 1) | 0;
	}

	process(_inputs, outputs) {
		const output = outputs && outputs[0];
		const outL = output && output[0];
		if (!outL || outL.length === 0) return true;
		const outR = output.length > 1 ? output[1] : null;
		const writeIdx = Atomics.load(this.ctrl, ${CTRL_WRITE});
		const readIdx = Atomics.load(this.ctrl, ${CTRL_READ});
		if (Atomics.load(this.ctrl, ${CTRL_MUTED}) !== 0) {
			outL.fill(0);
			if (outR) outR.fill(0);
			if (readIdx !== writeIdx) {
				Atomics.store(this.ctrl, ${CTRL_READ}, writeIdx);
			}
			return true;
		}
		const avail = (writeIdx - readIdx) >>> 0;
		const count = Math.min(avail, outL.length);
		const pcm = this.pcm;
		const mask = this.mask;
		for (let i = 0; i < count; i++) {
			const base = ((readIdx + i) & mask) << 1;
			outL[i] = pcm[base];
			if (outR) outR[i] = pcm[base + 1];
		}
		if (count < outL.length) {
			outL.fill(0, count);
			if (outR) outR.fill(0, count);
		}
		if (count > 0) {
			Atomics.store(this.ctrl, ${CTRL_READ}, (readIdx + count) | 0);
		}
		return true;
	}
}
registerProcessor('${WORKLET_PROCESSOR_NAME}', VibeBoxAudioPlayerProcessor);
`;

function canUseSharedAudioWorklet(ctx: AudioContextLike): boolean {
	const g = globalThis as {
		crossOriginIsolated?: boolean;
		SharedArrayBuffer?: typeof SharedArrayBuffer;
		Atomics?: typeof Atomics;
		AudioWorkletNode?: typeof AudioWorkletNode;
		Blob?: typeof Blob;
		URL?: typeof URL;
	};
	return (
		g.crossOriginIsolated === true &&
		typeof g.SharedArrayBuffer === 'function' &&
		typeof g.Atomics === 'object' &&
		typeof g.AudioWorkletNode === 'function' &&
		typeof g.Blob === 'function' &&
		typeof g.URL === 'function' &&
		typeof g.URL.createObjectURL === 'function' &&
		Boolean(ctx.audioWorklet && typeof ctx.audioWorklet.addModule === 'function')
	);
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
	private workletGeneration = 0;
	private workletState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
	private workletNode: AudioWorkletNode | null = null;
	private workletBlobUrl: string | null = null;
	private ringCtrl: Int32Array | null = null;
	private ringPcm: Float32Array | null = null;
	private ringMask = RING_CAPACITY_FRAMES - 1;

	constructor(options: VmAudioPlayerOptions = {}) {
		this.defaultSampleRate = options.sampleRate ?? DEFAULT_VM_AUDIO_SAMPLE_RATE;
		this.targetLeadSec = options.targetLeadSec ?? DEFAULT_TARGET_LEAD_SEC;
		this.maxAheadSec = options.maxAheadSec ?? DEFAULT_MAX_AHEAD_SEC;
		this.createContext = options.createContext ?? defaultCreateAudioContext;
		this.now = options.now ?? (() => Date.now());
	}

	private ensureContext(sampleRate: number): AudioContextLike | null {
		if (this.disposed) return null;
		if (this.ctx) {
			if (this.workletState === 'idle') {
				this.maybeInitWorklet(this.ctx);
			}
			return this.ctx;
		}
		const created = this.createContext(sampleRate);
		if (!created) return null;
		this.ctx = created;
		this.nextPlayTime = 0;
		this.maybeInitWorklet(created);
		return created;
	}

	private maybeInitWorklet(ctx: AudioContextLike): void {
		if (this.workletState !== 'idle' || this.disposed) return;
		if (!canUseSharedAudioWorklet(ctx)) {
			this.workletState = 'failed';
			return;
		}
		const gen = ++this.workletGeneration;
		this.workletState = 'loading';
		const sab = new SharedArrayBuffer(RING_HEADER_BYTES + RING_CAPACITY_FRAMES * 2 * 4);
		const ctrl = new Int32Array(sab, 0, RING_HEADER_INT32S);
		const pcm = new Float32Array(sab, RING_HEADER_BYTES, RING_CAPACITY_FRAMES * 2);
		Atomics.store(ctrl, CTRL_WRITE, 0);
		Atomics.store(ctrl, CTRL_READ, 0);
		Atomics.store(ctrl, CTRL_MUTED, this.muted ? 1 : 0);

		let blobUrl = '';
		try {
			const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
			blobUrl = URL.createObjectURL(blob);
			this.workletBlobUrl = blobUrl;
		} catch {
			this.workletState = 'failed';
			return;
		}

		ctx.audioWorklet!
			.addModule(blobUrl)
			.then(() => {
				if (this.disposed || gen !== this.workletGeneration || this.ctx !== ctx) {
					return;
				}
				const node = new AudioWorkletNode(ctx as unknown as BaseAudioContext, WORKLET_PROCESSOR_NAME, {
					numberOfInputs: 0,
					numberOfOutputs: 1,
					outputChannelCount: [2],
					processorOptions: {
						sab,
						capacityFrames: RING_CAPACITY_FRAMES,
					},
				});
				node.connect(ctx.destination as AudioNode);
				this.workletNode = node;
				this.ringCtrl = ctrl;
				this.ringPcm = pcm;
				this.ringMask = RING_CAPACITY_FRAMES - 1;
				this.workletState = 'ready';
				// Stop any in-flight fallback buffer nodes once the persistent worklet takes over.
				this.clearFallbackSources();
			})
			.catch(() => {
				if (gen !== this.workletGeneration) return;
				this.workletState = 'failed';
				this.releaseWorkletBlobUrl();
			});
	}

	private releaseWorkletBlobUrl(): void {
		if (this.workletBlobUrl) {
			try {
				URL.revokeObjectURL(this.workletBlobUrl);
			} catch {
				// Ignore revoke failures during teardown.
			}
			this.workletBlobUrl = null;
		}
	}

	private clearFallbackSources(): void {
		this.nextPlayTime = 0;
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

	private writeToWorkletRing(left: Float32Array, right: Float32Array, frames: number, sourceRate: number, ctxRate: number): boolean {
		const ctrl = this.ringCtrl;
		const pcm = this.ringPcm;
		if (!ctrl || !pcm || frames <= 0) return false;

		const writeIdx = Atomics.load(ctrl, CTRL_WRITE);
		const readIdx = Atomics.load(ctrl, CTRL_READ);
		const buffered = (writeIdx - readIdx) >>> 0;
		const maxAheadFrames = Math.max(256, Math.min(RING_CAPACITY_FRAMES, Math.ceil(this.maxAheadSec * ctxRate)));
		if (buffered > maxAheadFrames) {
			return false;
		}
		const free = RING_CAPACITY_FRAMES - buffered;
		if (free <= 0) return false;

		const outFrames = sourceRate === ctxRate ? frames : Math.max(1, Math.round((frames * ctxRate) / sourceRate));
		const toWrite = Math.min(outFrames, free);
		const mask = this.ringMask;

		if (sourceRate === ctxRate) {
			for (let i = 0; i < toWrite; i++) {
				const base = ((writeIdx + i) & mask) << 1;
				pcm[base] = left[i];
				pcm[base + 1] = right[i];
			}
		} else {
			const step = sourceRate / ctxRate;
			const maxSrc = frames - 1;
			for (let i = 0; i < toWrite; i++) {
				const pos = i * step;
				const idx = pos | 0;
				const frac = pos - idx;
				const idx2 = idx < maxSrc ? idx + 1 : maxSrc;
				const base = ((writeIdx + i) & mask) << 1;
				pcm[base] = left[idx] + (left[idx2] - left[idx]) * frac;
				pcm[base + 1] = right[idx] + (right[idx2] - right[idx]) * frac;
			}
		}

		Atomics.store(ctrl, CTRL_MUTED, 0);
		Atomics.store(ctrl, CTRL_WRITE, (writeIdx + toWrite) | 0);

		const totalFrames = buffered + toWrite;
		const endMs = this.now() + (totalFrames / ctxRate) * 1000;
		if (endMs > this.lastEndMs) {
			this.lastEndMs = endMs;
		}
		return true;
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
		if (this.ringCtrl) {
			Atomics.store(this.ringCtrl, CTRL_MUTED, next ? 1 : 0);
		}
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
		this.lastEndMs = 0;
		if (this.ringCtrl) {
			Atomics.store(this.ringCtrl, CTRL_MUTED, this.muted ? 1 : 0);
		}
		this.clearFallbackSources();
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

		if (this.workletState === 'ready' && this.ringCtrl && this.ringPcm) {
			const ctxRate =
				typeof ctx.sampleRate === 'number' && Number.isFinite(ctx.sampleRate) && ctx.sampleRate >= 4000
					? ctx.sampleRate
					: rate;
			return this.writeToWorkletRing(left, right, frames, rate, ctxRate);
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
		this.workletGeneration++;
		this.clearQueue();
		if (this.workletNode) {
			try {
				this.workletNode.disconnect();
			} catch {
				// Ignore disconnect errors during teardown.
			}
			this.workletNode = null;
		}
		this.ringCtrl = null;
		this.ringPcm = null;
		this.workletState = 'idle';
		this.releaseWorkletBlobUrl();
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
