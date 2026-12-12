// OpenAL 1.1 (LWJGL 2 AL10/AL11/ALC10) and javax.sound.sampled for the vibeDOS JVM.
// The JVM runs in a Web Worker, which has no AudioContext, so every buffer, source and listener
// lives here and a software mixer renders them to stereo Float32 on the wall clock. The mixed
// blocks go to the main thread (src/dom/javaAudioOutput.ts), which owns the AudioContext.
// Source state and processed-buffer counts come from this timeline, so code that polls
// AL_BUFFERS_PROCESSED to refill a stream (paulscode's StreamThread) stays in step with playback.

import type { JavaVm, JObject, JValue, RuntimeClass } from './jvm';

export const AL_NONE = 0;
export const AL_SOURCE_RELATIVE = 0x202;
export const AL_CONE_INNER_ANGLE = 0x1001;
export const AL_CONE_OUTER_ANGLE = 0x1002;
export const AL_PITCH = 0x1003;
export const AL_POSITION = 0x1004;
export const AL_DIRECTION = 0x1005;
export const AL_VELOCITY = 0x1006;
export const AL_LOOPING = 0x1007;
export const AL_BUFFER = 0x1009;
export const AL_GAIN = 0x100a;
export const AL_MIN_GAIN = 0x100d;
export const AL_MAX_GAIN = 0x100e;
export const AL_ORIENTATION = 0x100f;
export const AL_SOURCE_STATE = 0x1010;
export const AL_INITIAL = 0x1011;
export const AL_PLAYING = 0x1012;
export const AL_PAUSED = 0x1013;
export const AL_STOPPED = 0x1014;
export const AL_BUFFERS_QUEUED = 0x1015;
export const AL_BUFFERS_PROCESSED = 0x1016;
export const AL_REFERENCE_DISTANCE = 0x1020;
export const AL_ROLLOFF_FACTOR = 0x1021;
export const AL_CONE_OUTER_GAIN = 0x1022;
export const AL_MAX_DISTANCE = 0x1023;
export const AL_SEC_OFFSET = 0x1024;
export const AL_SAMPLE_OFFSET = 0x1025;
export const AL_BYTE_OFFSET = 0x1026;
export const AL_SOURCE_TYPE = 0x1027;
export const AL_STATIC = 0x1028;
export const AL_STREAMING = 0x1029;
export const AL_UNDETERMINED = 0x1030;
export const AL_FORMAT_MONO8 = 0x1100;
export const AL_FORMAT_MONO16 = 0x1101;
export const AL_FORMAT_STEREO8 = 0x1102;
export const AL_FORMAT_STEREO16 = 0x1103;
export const AL_FREQUENCY = 0x2001;
export const AL_BITS = 0x2002;
export const AL_CHANNELS = 0x2003;
export const AL_SIZE = 0x2004;
export const AL_NO_ERROR = 0;
export const AL_INVALID_NAME = 0xa001;
export const AL_INVALID_ENUM = 0xa002;
export const AL_INVALID_VALUE = 0xa003;
export const AL_INVALID_OPERATION = 0xa004;
export const AL_VENDOR = 0xb001;
export const AL_VERSION = 0xb002;
export const AL_RENDERER = 0xb003;
export const AL_EXTENSIONS = 0xb004;
export const AL_DOPPLER_FACTOR = 0xc000;
export const AL_DOPPLER_VELOCITY = 0xc001;
export const AL_SPEED_OF_SOUND = 0xc003;
export const AL_DISTANCE_MODEL = 0xd000;
export const AL_INVERSE_DISTANCE = 0xd001;
export const AL_INVERSE_DISTANCE_CLAMPED = 0xd002;
export const AL_LINEAR_DISTANCE = 0xd003;
export const AL_LINEAR_DISTANCE_CLAMPED = 0xd004;
export const AL_EXPONENT_DISTANCE = 0xd005;
export const AL_EXPONENT_DISTANCE_CLAMPED = 0xd006;

const FLT_MAX = 3.4028234663852886e38;
// a pump after a long stall (GC, chunk load, tab in background) renders at most this much, so a
// stall drops audio instead of fast-forwarding every source by seconds
const MAX_CATCH_UP_MS = 250;
// small blocks cost one postMessage each; pumps from AL queries can be microseconds apart
const MIN_POST_FRAMES = 512;

export interface AlBuffer {
	readonly id: number;
	format: number;
	freq: number;
	channels: number;
	bits: number;
	frames: number;
	// interleaved by channel, -1..1
	data: Float32Array;
}

interface LineHooks {
	// javax.sound lines: processed buffers are dropped as soon as they finish
	dropProcessed: boolean;
	// a SourceDataLine stays running through an underrun and resumes when written to
	holdWhenEmpty: boolean;
	loopsLeft: number;
	playedFrames: number;
	onEnd?: () => void;
}

export interface AlSource {
	readonly id: number;
	state: number;
	type: number;
	gain: number;
	pitch: number;
	looping: boolean;
	relative: boolean;
	position: [number, number, number];
	velocity: [number, number, number];
	direction: [number, number, number];
	refDistance: number;
	rolloff: number;
	maxDistance: number;
	minGain: number;
	maxGain: number;
	coneInner: number;
	coneOuter: number;
	coneOuterGain: number;
	queue: AlBuffer[];
	// index of the buffer playing now; buffers before it are processed
	current: number;
	// frame position inside queue[current], fractional
	offset: number;
	line?: LineHooks;
}

export interface JavaAudioStats {
	buffersCreated: number;
	sourcesCreated: number;
	buffersQueued: number;
	staticAttaches: number;
	plays: number;
	framesRendered: number;
	samplesPosted: number;
	nonZeroSamples: number;
	sumSquares: number;
	peak: number;
}

const sleepCell = typeof SharedArrayBuffer !== 'undefined' ? new Int32Array(new SharedArrayBuffer(4)) : null;

// SourceDataLine.write and drain block like the real API; workers and node may Atomics.wait
export function blockingSleep(ms: number): void {
	if (ms <= 0) return;
	if (sleepCell) {
		try {
			Atomics.wait(sleepCell, 0, 0, ms);
			return;
		} catch {
			// a window thread cannot wait; fall through to a spin
		}
	}
	const end = performance.now() + ms;
	while (performance.now() < end) {
		// spin
	}
}

export class JavaAudio {
	readonly buffers = new Map<number, AlBuffer>();
	readonly sources = new Map<number, AlSource>();
	readonly listener = {
		position: [0, 0, 0] as [number, number, number],
		velocity: [0, 0, 0] as [number, number, number],
		at: [0, 0, -1] as [number, number, number],
		up: [0, 1, 0] as [number, number, number],
		gain: 1,
	};
	readonly stats: JavaAudioStats = {
		buffersCreated: 0,
		sourcesCreated: 0,
		buffersQueued: 0,
		staticAttaches: 0,
		plays: 0,
		framesRendered: 0,
		samplesPosted: 0,
		nonZeroSamples: 0,
		sumSquares: 0,
		peak: 0,
	};
	distanceModel = AL_INVERSE_DISTANCE_CLAMPED;
	dopplerFactor = 1;
	dopplerVelocity = 1;
	speedOfSound = 343.3;
	alCreated = false;
	sampleRate = 48000;
	// wall clock in ms; tests replace it
	now: () => number = () => performance.now();
	// receives interleaved stereo blocks; ownership passes to the callee (transferable)
	onSamples: ((samples: Float32Array) => void) | null = null;
	// set by the JVM so blocking line calls keep the other cooperative threads running
	idle: (() => void) | null = null;

	private nextId = 1;
	private error = AL_NO_ERROR;
	private lastPumpMs = -1;
	private frameCarry = 0;
	private pending: Float32Array[] = [];
	private pendingFrames = 0;
	private readonly endEvents: Array<() => void> = [];
	private pumping = false;

	setOutput(sampleRate: number, sink: ((samples: Float32Array) => void) | null): void {
		if (sampleRate > 0) this.sampleRate = sampleRate;
		this.onSamples = sink;
	}

	setError(code: number): void {
		if (this.error === AL_NO_ERROR) this.error = code;
	}

	takeError(): number {
		const e = this.error;
		this.error = AL_NO_ERROR;
		return e;
	}

	genBuffer(): number {
		const id = this.nextId++;
		this.buffers.set(id, {
			id,
			format: AL_FORMAT_MONO16,
			freq: 44100,
			channels: 1,
			bits: 16,
			frames: 0,
			data: new Float32Array(0),
		});
		this.stats.buffersCreated++;
		return id;
	}

	genSource(): number {
		const id = this.nextId++;
		this.sources.set(id, {
			id,
			state: AL_INITIAL,
			type: AL_UNDETERMINED,
			gain: 1,
			pitch: 1,
			looping: false,
			relative: false,
			position: [0, 0, 0],
			velocity: [0, 0, 0],
			direction: [0, 0, 0],
			refDistance: 1,
			rolloff: 1,
			maxDistance: FLT_MAX,
			minGain: 0,
			maxGain: 1,
			coneInner: 360,
			coneOuter: 360,
			coneOuterGain: 0,
			queue: [],
			current: 0,
			offset: 0,
		});
		this.stats.sourcesCreated++;
		return id;
	}

	deleteBuffer(id: number): void {
		if (id === 0) return;
		if (!this.buffers.delete(id)) this.setError(AL_INVALID_NAME);
	}

	deleteSource(id: number): void {
		if (!this.sources.delete(id)) this.setError(AL_INVALID_NAME);
	}

	source(id: number): AlSource | null {
		const src = this.sources.get(id);
		if (!src) this.setError(AL_INVALID_NAME);
		return src ?? null;
	}

	// raw PCM in one of the four AL formats; 16-bit data is little endian (LWJGL direct buffers use native order)
	bufferData(id: number, format: number, bytes: Uint8Array, freq: number): void {
		const buf = this.buffers.get(id);
		if (!buf) {
			this.setError(AL_INVALID_NAME);
			return;
		}
		const channels = format === AL_FORMAT_STEREO8 || format === AL_FORMAT_STEREO16 ? 2 : 1;
		const bits = format === AL_FORMAT_MONO8 || format === AL_FORMAT_STEREO8 ? 8 : 16;
		if (format < AL_FORMAT_MONO8 || format > AL_FORMAT_STEREO16 || freq <= 0) {
			this.setError(AL_INVALID_VALUE);
			return;
		}
		buf.format = format;
		buf.freq = freq;
		buf.channels = channels;
		buf.bits = bits;
		buf.data = decodePcm(bytes, bits, channels, true, bits === 16);
		buf.frames = buf.data.length / channels;
	}

	setStaticBuffer(src: AlSource, bufferId: number): void {
		if (src.state === AL_PLAYING || src.state === AL_PAUSED) {
			this.setError(AL_INVALID_OPERATION);
			return;
		}
		if (bufferId === 0) {
			src.queue = [];
			src.type = AL_UNDETERMINED;
		} else {
			const buf = this.buffers.get(bufferId);
			if (!buf) {
				this.setError(AL_INVALID_VALUE);
				return;
			}
			src.queue = [buf];
			src.type = AL_STATIC;
			this.stats.staticAttaches++;
		}
		src.current = 0;
		src.offset = 0;
	}

	queueBuffers(src: AlSource, ids: ArrayLike<number>): void {
		if (src.type === AL_STATIC) {
			this.setError(AL_INVALID_OPERATION);
			return;
		}
		const add: AlBuffer[] = [];
		for (let i = 0; i < ids.length; i++) {
			if (ids[i] === 0) continue;
			const buf = this.buffers.get(ids[i]);
			if (!buf) {
				this.setError(AL_INVALID_NAME);
				return;
			}
			add.push(buf);
		}
		src.queue.push(...add);
		src.type = AL_STREAMING;
		this.stats.buffersQueued += add.length;
	}

	processedCount(src: AlSource): number {
		if (src.state === AL_INITIAL || src.looping) return 0;
		return Math.min(src.current, src.queue.length);
	}

	// returns the unqueued buffer ids, or null when fewer than n are processed
	unqueueBuffers(src: AlSource, n: number): number[] | null {
		if (n <= 0) return [];
		if (n > this.processedCount(src)) {
			this.setError(AL_INVALID_VALUE);
			return null;
		}
		const removed = src.queue.splice(0, n);
		src.current -= n;
		if (src.queue.length === 0) src.type = AL_UNDETERMINED;
		return removed.map((b) => b.id);
	}

	play(src: AlSource): void {
		this.stats.plays++;
		if (src.state === AL_PAUSED) {
			src.state = AL_PLAYING;
			return;
		}
		src.current = 0;
		src.offset = 0;
		src.state = AL_PLAYING;
		if (this.lastPumpMs < 0) this.lastPumpMs = this.now();
	}

	pause(src: AlSource): void {
		if (src.state === AL_PLAYING) src.state = AL_PAUSED;
	}

	stop(src: AlSource): void {
		if (src.state === AL_INITIAL && src.queue.length === 0) {
			src.state = AL_STOPPED;
			return;
		}
		src.state = AL_STOPPED;
		src.current = src.queue.length;
		src.offset = 0;
	}

	rewind(src: AlSource): void {
		src.state = AL_INITIAL;
		src.current = 0;
		src.offset = 0;
	}

	// frames from the start of the queue (processed buffers included), as AL_SAMPLE_OFFSET counts
	queueOffsetFrames(src: AlSource): number {
		if (src.state === AL_INITIAL || src.state === AL_STOPPED) return 0;
		let frames = 0;
		for (let i = 0; i < src.current && i < src.queue.length; i++) frames += src.queue[i].frames;
		return frames + Math.floor(src.offset);
	}

	setQueueOffsetFrames(src: AlSource, frames: number): void {
		let rest = Math.max(0, frames);
		for (let i = 0; i < src.queue.length; i++) {
			if (rest < src.queue[i].frames) {
				src.current = i;
				src.offset = rest;
				return;
			}
			rest -= src.queue[i].frames;
		}
		this.setError(AL_INVALID_VALUE);
	}

	anyPlaying(): boolean {
		for (const src of this.sources.values()) if (src.state === AL_PLAYING) return true;
		return false;
	}

	// something is still sounding (a running SourceDataLine with an empty queue is not)
	audible(): boolean {
		for (const src of this.sources.values())
			if (src.state === AL_PLAYING && src.current < src.queue.length) return true;
		return false;
	}

	// renders the frames due on the wall clock since the previous pump
	pump(flush = false): void {
		if (this.pumping) return;
		const now = this.now();
		if (this.lastPumpMs < 0) {
			this.lastPumpMs = now;
			return;
		}
		let elapsed = now - this.lastPumpMs;
		if (elapsed <= 0) {
			if (flush) this.flush();
			return;
		}
		this.lastPumpMs = now;
		if (elapsed > MAX_CATCH_UP_MS) elapsed = MAX_CATCH_UP_MS;
		const exact = (elapsed * this.sampleRate) / 1000 + this.frameCarry;
		const frames = Math.floor(exact);
		this.frameCarry = exact - frames;
		this.pumping = true;
		try {
			if (frames > 0) this.render(frames);
			if (flush || this.pendingFrames >= MIN_POST_FRAMES) this.flush();
		} finally {
			this.pumping = false;
		}
		this.fireEndEvents();
	}

	render(frames: number): void {
		this.stats.framesRendered += frames;
		if (!this.anyPlaying()) return;
		const out = this.onSamples ? new Float32Array(frames * 2) : null;
		for (const src of this.sources.values()) {
			if (src.state === AL_PLAYING) this.renderSource(src, out, frames);
		}
		if (out) {
			this.pending.push(out);
			this.pendingFrames += frames;
		}
	}

	flush(): void {
		if (this.pendingFrames === 0) return;
		const merged = new Float32Array(this.pendingFrames * 2);
		let pos = 0;
		for (const block of this.pending) {
			merged.set(block, pos);
			pos += block.length;
		}
		this.pending = [];
		this.pendingFrames = 0;
		let nonZero = 0;
		let sum = 0;
		let peak = this.stats.peak;
		for (let i = 0; i < merged.length; i++) {
			let v = merged[i];
			if (v > 1) v = 1;
			else if (v < -1) v = -1;
			merged[i] = v;
			if (v !== 0) nonZero++;
			sum += v * v;
			const a = v < 0 ? -v : v;
			if (a > peak) peak = a;
		}
		this.stats.samplesPosted += merged.length;
		this.stats.nonZeroSamples += nonZero;
		this.stats.sumSquares += sum;
		this.stats.peak = peak;
		this.onSamples?.(merged);
	}

	// left/right gain for a mono source and the flat gain for a multichannel one
	sourceGains(src: AlSource): { left: number; right: number; flat: number } {
		const l = this.listener;
		let dx = src.position[0];
		let dy = src.position[1];
		let dz = src.position[2];
		if (!src.relative) {
			dx -= l.position[0];
			dy -= l.position[1];
			dz -= l.position[2];
		}
		const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
		let g = src.gain * this.attenuation(src, dist);
		if (g < src.minGain) g = src.minGain;
		if (g > src.maxGain) g = src.maxGain;
		g *= l.gain;
		let pan = 0;
		if (dist > 1e-6) {
			let rx = 1;
			let ry = 0;
			let rz = 0;
			if (!src.relative) {
				// right = at x up
				const [ax, ay, az] = l.at;
				const [ux, uy, uz] = l.up;
				rx = ay * uz - az * uy;
				ry = az * ux - ax * uz;
				rz = ax * uy - ay * ux;
				const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
				if (rl > 1e-9) {
					rx /= rl;
					ry /= rl;
					rz /= rl;
				} else {
					rx = 1;
					ry = 0;
					rz = 0;
				}
			}
			pan = (dx * rx + dy * ry + dz * rz) / dist;
			if (pan > 1) pan = 1;
			else if (pan < -1) pan = -1;
		}
		const angle = ((pan + 1) * Math.PI) / 4;
		return { left: g * Math.cos(angle), right: g * Math.sin(angle), flat: g };
	}

	attenuation(src: AlSource, distance: number): number {
		const model = this.distanceModel;
		if (model === AL_NONE) return 1;
		const ref = src.refDistance;
		const max = src.maxDistance;
		const roll = src.rolloff;
		let d = distance;
		const clamped =
			model === AL_INVERSE_DISTANCE_CLAMPED ||
			model === AL_LINEAR_DISTANCE_CLAMPED ||
			model === AL_EXPONENT_DISTANCE_CLAMPED;
		if (clamped) {
			if (max < ref) return 1;
			if (d < ref) d = ref;
			if (d > max) d = max;
		}
		if (model === AL_LINEAR_DISTANCE || model === AL_LINEAR_DISTANCE_CLAMPED) {
			if (max === ref) return 1;
			const att = 1 - (roll * (d - ref)) / (max - ref);
			return att < 0 ? 0 : att > 1 ? 1 : att;
		}
		if (model === AL_EXPONENT_DISTANCE || model === AL_EXPONENT_DISTANCE_CLAMPED) {
			if (ref <= 0 || d <= 0) return 1;
			return Math.pow(d / ref, -roll);
		}
		const denom = ref + roll * (d - ref);
		if (!(denom > 0)) return 1;
		return ref / denom;
	}

	private renderSource(src: AlSource, out: Float32Array | null, frames: number): void {
		const gains = out ? this.sourceGains(src) : null;
		const pitch = src.pitch > 0 ? src.pitch : 1;
		let i = 0;
		let emptyHops = 0;
		while (i < frames) {
			const buf = src.queue[src.current];
			if (!buf) {
				if (src.line?.holdWhenEmpty) return;
				src.state = AL_STOPPED;
				src.current = src.queue.length;
				src.offset = 0;
				if (src.line?.onEnd) this.endEvents.push(src.line.onEnd);
				return;
			}
			if (buf.frames > 0) {
				emptyHops = 0;
				const step = (buf.freq * pitch) / this.sampleRate;
				const data = buf.data;
				const last = buf.frames - 1;
				let off = src.offset;
				if (out && gains) {
					if (buf.channels === 1) {
						const gl = gains.left;
						const gr = gains.right;
						while (i < frames && off < buf.frames) {
							const k = off | 0;
							const f = off - k;
							const a = data[k];
							const s = a + ((k < last ? data[k + 1] : a) - a) * f;
							out[i * 2] += s * gl;
							out[i * 2 + 1] += s * gr;
							off += step;
							i++;
						}
					} else {
						const g = gains.flat;
						while (i < frames && off < buf.frames) {
							const k = off | 0;
							const f = off - k;
							const k2 = k * 2;
							const n2 = k < last ? k2 + 2 : k2;
							const a = data[k2];
							const b = data[k2 + 1];
							out[i * 2] += (a + (data[n2] - a) * f) * g;
							out[i * 2 + 1] += (b + (data[n2 + 1] - b) * f) * g;
							off += step;
							i++;
						}
					}
				} else {
					// no output attached: advance the timeline only
					const can = Math.ceil((buf.frames - off) / step);
					const n = Math.max(0, Math.min(frames - i, can));
					off += n * step;
					i += n;
				}
				src.offset = off;
				if (off < buf.frames) continue;
				src.offset = off - buf.frames;
			} else if (++emptyHops > src.queue.length + 1) {
				// a queue of empty buffers would loop forever
				src.state = AL_STOPPED;
				src.current = src.queue.length;
				src.offset = 0;
				return;
			}
			if (src.line) src.line.playedFrames += buf.frames;
			const atEnd = src.current >= src.queue.length - 1;
			if (atEnd && src.looping) {
				src.current = 0;
			} else if (atEnd && src.line && src.line.loopsLeft > 0) {
				src.line.loopsLeft--;
				src.current = 0;
			} else {
				src.current++;
			}
			if (src.line?.dropProcessed && src.current > 0) {
				src.queue.splice(0, src.current);
				src.current = 0;
			}
		}
	}

	private fireEndEvents(): void {
		while (this.endEvents.length > 0) {
			const fn = this.endEvents.shift()!;
			try {
				fn();
			} catch {
				// a throwing LineListener must not break the mixer
			}
		}
	}
}

// PCM bytes to interleaved Float32; trailing partial frames are dropped
export function decodePcm(
	bytes: Uint8Array,
	bits: number,
	channels: number,
	signed: boolean,
	littleEndian: boolean
): Float32Array {
	const bytesPerSample = bits >> 3;
	const frameSize = bytesPerSample * channels;
	const frames = frameSize > 0 ? Math.floor(bytes.length / frameSize) : 0;
	const n = frames * channels;
	const out = new Float32Array(n);
	if (bits === 8) {
		if (signed) {
			for (let i = 0; i < n; i++) out[i] = ((bytes[i] << 24) >> 24) / 128;
		} else {
			for (let i = 0; i < n; i++) out[i] = (bytes[i] - 128) / 128;
		}
		return out;
	}
	if (bits === 16) {
		for (let i = 0, p = 0; i < n; i++, p += 2) {
			let v = littleEndian ? bytes[p] | (bytes[p + 1] << 8) : (bytes[p] << 8) | bytes[p + 1];
			if (signed) {
				if (v >= 0x8000) v -= 0x10000;
			} else {
				v -= 0x8000;
			}
			out[i] = v / 32768;
		}
		return out;
	}
	if (bits === 24) {
		for (let i = 0, p = 0; i < n; i++, p += 3) {
			let v = littleEndian
				? bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16)
				: (bytes[p] << 16) | (bytes[p + 1] << 8) | bytes[p + 2];
			if (signed) {
				if (v >= 0x800000) v -= 0x1000000;
			} else {
				v -= 0x800000;
			}
			out[i] = v / 8388608;
		}
		return out;
	}
	if (bits === 32) {
		const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		for (let i = 0, p = 0; i < n; i++, p += 4) {
			const v = signed ? dv.getInt32(p, littleEndian) : dv.getUint32(p, littleEndian) - 0x80000000;
			out[i] = v / 2147483648;
		}
	}
	return out;
}

// ---- NIO buffer access honoring position and limit ----

interface StubBufferData {
	bytes?: Uint8Array;
	ints?: Int32Array;
	floats?: Float32Array;
	pos?: number;
	limit?: number;
}

function elemShift(clsName: string): number {
	if (clsName.includes('IntBuffer') || clsName.includes('FloatBuffer')) return 2;
	if (clsName.includes('ShortBuffer') || clsName.includes('CharBuffer')) return 1;
	if (clsName.includes('LongBuffer') || clsName.includes('DoubleBuffer')) return 3;
	return 0;
}

// the bytes between position and limit of any Byte/Short/Int/FloatBuffer
export function nioRemainingBytes(vm: JavaVm, obj: JValue): Uint8Array {
	if (!obj || typeof obj !== 'object') return new Uint8Array(0);
	const jo = obj as JObject;
	const nd = jo.nativeData as StubBufferData | undefined;
	if (nd && typeof nd === 'object' && (nd.bytes || nd.ints || nd.floats)) {
		const view = nd.bytes ?? nd.ints ?? nd.floats!;
		const size = view.BYTES_PER_ELEMENT;
		const len = view.length;
		const pos = Math.min(len, Math.max(0, nd.pos ?? 0));
		const lim = Math.min(len, Math.max(pos, nd.limit ?? len));
		return new Uint8Array(view.buffer, view.byteOffset + pos * size, (lim - pos) * size);
	}
	const shift = elemShift(jo.cls.name);
	const pos = Number(jo.fields.get('position:I') ?? 0) | 0;
	const lim = Number(jo.fields.get('limit:I') ?? 0) | 0;
	const remainingBytes = Math.max(0, lim - pos) << shift;
	const hbs = jo.fields.get('hb:[S') as JObject | undefined;
	if (hbs?.array instanceof Int16Array) {
		const start = (Number(jo.fields.get('offset:I') ?? 0) | 0) + pos;
		const arr = hbs.array;
		return new Uint8Array(
			arr.buffer,
			arr.byteOffset + start * 2,
			Math.min(remainingBytes, (arr.length - start) * 2)
		);
	}
	const hbf = jo.fields.get('hb:[F') as JObject | undefined;
	if (hbf?.array instanceof Float32Array) {
		const start = (Number(jo.fields.get('offset:I') ?? 0) | 0) + pos;
		const arr = hbf.array;
		return new Uint8Array(
			arr.buffer,
			arr.byteOffset + start * 4,
			Math.min(remainingBytes, (arr.length - start) * 4)
		);
	}
	const view = vm.extractByteBuffer(obj);
	if (!view) return new Uint8Array(0);
	return view.subarray(0, Math.min(view.length, remainingBytes));
}

function remainingInts(vm: JavaVm, obj: JValue): Int32Array {
	const b = nioRemainingBytes(vm, obj);
	if ((b.byteOffset & 3) === 0) return new Int32Array(b.buffer, b.byteOffset, b.length >> 2);
	const copy = new Int32Array(b.length >> 2);
	new Uint8Array(copy.buffer).set(b.subarray(0, copy.length * 4));
	return copy;
}

function remainingFloats(vm: JavaVm, obj: JValue): Float32Array {
	const b = nioRemainingBytes(vm, obj);
	if ((b.byteOffset & 3) === 0) return new Float32Array(b.buffer, b.byteOffset, b.length >> 2);
	const copy = new Float32Array(b.length >> 2);
	new Uint8Array(copy.buffer).set(b.subarray(0, copy.length * 4));
	return copy;
}

const num = (v: JValue): number => (typeof v === 'bigint' ? Number(v) : Number(v ?? 0));

// ---- OpenAL natives (org.lwjgl.openal.AL, AL10, AL11, ALC10) ----

export function registerOpenAlNatives(vm: JavaVm, audio: JavaAudio): void {
	const reg = (cls: string, name: string, fn: (a: JValue[]) => JValue | void) =>
		vm.registerNative(cls, name, '*', fn);
	const al = 'org/lwjgl/openal/AL';
	reg(al, 'create', () => {
		audio.alCreated = true;
	});
	reg(al, 'destroy', () => {
		audio.alCreated = false;
		audio.sources.clear();
		audio.buffers.clear();
	});
	reg(al, 'isCreated', () => (audio.alCreated ? 1 : 0));
	reg(al, 'getDevice', () => null);
	reg(al, 'getContext', () => null);

	const al10 = 'org/lwjgl/openal/AL10';
	const withSources = (arg: JValue, fn: (src: AlSource) => void): void => {
		const ids = typeof arg === 'number' ? [arg] : Array.from(remainingInts(vm, arg));
		for (const id of ids) {
			const src = audio.source(id);
			if (src) fn(src);
		}
	};

	reg(al10, 'alGetError', () => audio.takeError());
	reg(al10, 'alGenBuffers', (a) => {
		if (a.length === 0) return audio.genBuffer();
		const out = remainingInts(vm, a[0]);
		for (let i = 0; i < out.length; i++) out[i] = audio.genBuffer();
	});
	reg(al10, 'alGenSources', (a) => {
		if (a.length === 0) return audio.genSource();
		const out = remainingInts(vm, a[0]);
		for (let i = 0; i < out.length; i++) out[i] = audio.genSource();
	});
	reg(al10, 'alDeleteBuffers', (a) => {
		if (typeof a[0] === 'number') audio.deleteBuffer(a[0]);
		else for (const id of remainingInts(vm, a[0])) audio.deleteBuffer(id);
	});
	reg(al10, 'alDeleteSources', (a) => {
		if (typeof a[0] === 'number') audio.deleteSource(a[0]);
		else for (const id of remainingInts(vm, a[0])) audio.deleteSource(id);
	});
	reg(al10, 'alIsBuffer', (a) => (num(a[0]) === 0 || audio.buffers.has(num(a[0])) ? 1 : 0));
	reg(al10, 'alIsSource', (a) => (audio.sources.has(num(a[0])) ? 1 : 0));
	reg(al10, 'alBufferData', (a) => {
		audio.bufferData(num(a[0]), num(a[1]), new Uint8Array(nioRemainingBytes(vm, a[2])), num(a[3]));
	});
	reg(al10, 'alGetBufferi', (a) => {
		const buf = audio.buffers.get(num(a[0]));
		if (!buf) {
			audio.setError(AL_INVALID_NAME);
			return 0;
		}
		switch (num(a[1])) {
			case AL_FREQUENCY:
				return buf.freq;
			case AL_BITS:
				return buf.bits;
			case AL_CHANNELS:
				return buf.channels;
			case AL_SIZE:
				return buf.frames * buf.channels * (buf.bits >> 3);
			default:
				audio.setError(AL_INVALID_ENUM);
				return 0;
		}
	});
	reg(al10, 'alGetBufferf', (a) => {
		const buf = audio.buffers.get(num(a[0]));
		if (!buf) audio.setError(AL_INVALID_NAME);
		else audio.setError(AL_INVALID_ENUM);
		return 0;
	});

	const setSourceParam = (src: AlSource, param: number, v: number): void => {
		switch (param) {
			case AL_GAIN:
				src.gain = Math.max(0, v);
				return;
			case AL_PITCH:
				if (v > 0) src.pitch = v;
				else audio.setError(AL_INVALID_VALUE);
				return;
			case AL_LOOPING:
				src.looping = v !== 0;
				return;
			case AL_SOURCE_RELATIVE:
				src.relative = v !== 0;
				return;
			case AL_BUFFER:
				audio.setStaticBuffer(src, v | 0);
				return;
			case AL_REFERENCE_DISTANCE:
				src.refDistance = Math.max(0, v);
				return;
			case AL_ROLLOFF_FACTOR:
				src.rolloff = Math.max(0, v);
				return;
			case AL_MAX_DISTANCE:
				src.maxDistance = Math.max(0, v);
				return;
			case AL_MIN_GAIN:
				src.minGain = v;
				return;
			case AL_MAX_GAIN:
				src.maxGain = v;
				return;
			case AL_CONE_INNER_ANGLE:
				src.coneInner = v;
				return;
			case AL_CONE_OUTER_ANGLE:
				src.coneOuter = v;
				return;
			case AL_CONE_OUTER_GAIN:
				src.coneOuterGain = v;
				return;
			case AL_SAMPLE_OFFSET:
				audio.setQueueOffsetFrames(src, v);
				return;
			case AL_SEC_OFFSET:
				audio.setQueueOffsetFrames(src, v * (src.queue[0]?.freq ?? 44100));
				return;
			case AL_BYTE_OFFSET: {
				const b = src.queue[0];
				audio.setQueueOffsetFrames(src, b ? v / (b.channels * (b.bits >> 3)) : 0);
				return;
			}
			default:
				audio.setError(AL_INVALID_ENUM);
		}
	};
	const setSourceVec = (src: AlSource, param: number, x: number, y: number, z: number): void => {
		if (param === AL_POSITION) src.position = [x, y, z];
		else if (param === AL_VELOCITY) src.velocity = [x, y, z];
		else if (param === AL_DIRECTION) src.direction = [x, y, z];
		else audio.setError(AL_INVALID_ENUM);
	};
	reg(al10, 'alSourcei', (a) => {
		const src = audio.source(num(a[0]));
		if (src) setSourceParam(src, num(a[1]), num(a[2]));
	});
	reg(al10, 'alSourcef', (a) => {
		const src = audio.source(num(a[0]));
		if (src) setSourceParam(src, num(a[1]), num(a[2]));
	});
	reg(al10, 'alSource3f', (a) => {
		const src = audio.source(num(a[0]));
		if (src) setSourceVec(src, num(a[1]), num(a[2]), num(a[3]), num(a[4]));
	});
	reg('org/lwjgl/openal/AL11', 'alSource3i', (a) => {
		const src = audio.source(num(a[0]));
		if (src) setSourceVec(src, num(a[1]), num(a[2]), num(a[3]), num(a[4]));
	});
	reg(al10, 'alSource', (a) => {
		const src = audio.source(num(a[0]));
		if (!src) return;
		const v = remainingFloats(vm, a[2]);
		const param = num(a[1]);
		if (param === AL_POSITION || param === AL_VELOCITY || param === AL_DIRECTION) {
			if (v.length >= 3) setSourceVec(src, param, v[0], v[1], v[2]);
			else audio.setError(AL_INVALID_VALUE);
		} else if (v.length >= 1) {
			setSourceParam(src, param, v[0]);
		}
	});
	reg(al10, 'alSourcePlay', (a) => withSources(a[0], (s) => audio.play(s)));
	reg(al10, 'alSourcePause', (a) => withSources(a[0], (s) => audio.pause(s)));
	reg(al10, 'alSourceStop', (a) => withSources(a[0], (s) => audio.stop(s)));
	reg(al10, 'alSourceRewind', (a) => withSources(a[0], (s) => audio.rewind(s)));
	reg(al10, 'alSourceQueueBuffers', (a) => {
		const src = audio.source(num(a[0]));
		if (!src) return;
		if (typeof a[1] === 'number') audio.queueBuffers(src, [a[1]]);
		else audio.queueBuffers(src, remainingInts(vm, a[1]));
	});
	reg(al10, 'alSourceUnqueueBuffers', (a) => {
		audio.pump();
		const src = audio.source(num(a[0]));
		if (a.length === 1) {
			if (!src) return 0;
			return audio.unqueueBuffers(src, 1)?.[0] ?? 0;
		}
		if (!src) return;
		const out = remainingInts(vm, a[1]);
		const ids = audio.unqueueBuffers(src, out.length);
		if (ids) for (let i = 0; i < ids.length; i++) out[i] = ids[i];
	});

	const getSourceInt = (src: AlSource, param: number): number => {
		switch (param) {
			case AL_SOURCE_STATE:
				return src.state;
			case AL_BUFFERS_QUEUED:
				return src.queue.length;
			case AL_BUFFERS_PROCESSED:
				return audio.processedCount(src);
			case AL_BUFFER:
				return src.type === AL_STATIC ? (src.queue[0]?.id ?? 0) : (src.queue[src.current]?.id ?? 0);
			case AL_LOOPING:
				return src.looping ? 1 : 0;
			case AL_SOURCE_RELATIVE:
				return src.relative ? 1 : 0;
			case AL_SOURCE_TYPE:
				return src.type;
			case AL_SAMPLE_OFFSET:
				return audio.queueOffsetFrames(src);
			case AL_BYTE_OFFSET: {
				const b = src.queue[0];
				return b ? audio.queueOffsetFrames(src) * b.channels * (b.bits >> 3) : 0;
			}
			case AL_SEC_OFFSET:
				return Math.floor(audio.queueOffsetFrames(src) / (src.queue[0]?.freq ?? 44100));
			default:
				return Math.round(getSourceFloat(src, param));
		}
	};
	const getSourceFloat = (src: AlSource, param: number): number => {
		switch (param) {
			case AL_GAIN:
				return src.gain;
			case AL_PITCH:
				return src.pitch;
			case AL_REFERENCE_DISTANCE:
				return src.refDistance;
			case AL_ROLLOFF_FACTOR:
				return src.rolloff;
			case AL_MAX_DISTANCE:
				return src.maxDistance;
			case AL_MIN_GAIN:
				return src.minGain;
			case AL_MAX_GAIN:
				return src.maxGain;
			case AL_CONE_INNER_ANGLE:
				return src.coneInner;
			case AL_CONE_OUTER_ANGLE:
				return src.coneOuter;
			case AL_CONE_OUTER_GAIN:
				return src.coneOuterGain;
			case AL_SEC_OFFSET:
				return audio.queueOffsetFrames(src) / (src.queue[0]?.freq ?? 44100);
			case AL_SAMPLE_OFFSET:
			case AL_BYTE_OFFSET:
			case AL_SOURCE_STATE:
			case AL_BUFFERS_QUEUED:
			case AL_BUFFERS_PROCESSED:
			case AL_LOOPING:
			case AL_SOURCE_RELATIVE:
			case AL_BUFFER:
			case AL_SOURCE_TYPE:
				return getSourceInt(src, param);
			default:
				audio.setError(AL_INVALID_ENUM);
				return 0;
		}
	};
	reg(al10, 'alGetSourcei', (a) => {
		audio.pump();
		const src = audio.source(num(a[0]));
		return src ? getSourceInt(src, num(a[1])) : 0;
	});
	reg(al10, 'alGetSourcef', (a) => {
		audio.pump();
		const src = audio.source(num(a[0]));
		return src ? getSourceFloat(src, num(a[1])) : 0;
	});
	reg(al10, 'alGetSource', (a) => {
		const src = audio.source(num(a[0]));
		if (!src) return;
		const out = remainingFloats(vm, a[2]);
		const param = num(a[1]);
		const vec =
			param === AL_POSITION
				? src.position
				: param === AL_VELOCITY
					? src.velocity
					: param === AL_DIRECTION
						? src.direction
						: null;
		if (vec) for (let i = 0; i < 3 && i < out.length; i++) out[i] = vec[i];
		else if (out.length > 0) out[0] = getSourceFloat(src, param);
	});

	const lis = audio.listener;
	const setListener = (param: number, v: ArrayLike<number>): void => {
		if (param === AL_GAIN) {
			if (v.length > 0) lis.gain = Math.max(0, v[0]);
		} else if (param === AL_POSITION && v.length >= 3) {
			lis.position = [v[0], v[1], v[2]];
		} else if (param === AL_VELOCITY && v.length >= 3) {
			lis.velocity = [v[0], v[1], v[2]];
		} else if (param === AL_ORIENTATION && v.length >= 6) {
			lis.at = [v[0], v[1], v[2]];
			lis.up = [v[3], v[4], v[5]];
		} else {
			audio.setError(AL_INVALID_ENUM);
		}
	};
	reg(al10, 'alListener', (a) => setListener(num(a[0]), remainingFloats(vm, a[1])));
	reg(al10, 'alListenerf', (a) => setListener(num(a[0]), [num(a[1])]));
	reg(al10, 'alListeneri', (a) => setListener(num(a[0]), [num(a[1])]));
	reg(al10, 'alListener3f', (a) => setListener(num(a[0]), [num(a[1]), num(a[2]), num(a[3])]));
	reg('org/lwjgl/openal/AL11', 'alListener3i', (a) => setListener(num(a[0]), [num(a[1]), num(a[2]), num(a[3])]));
	reg(al10, 'alGetListenerf', (a) => (num(a[0]) === AL_GAIN ? lis.gain : 0));
	reg(al10, 'alGetListeneri', (a) => (num(a[0]) === AL_GAIN ? Math.round(lis.gain) : 0));
	reg(al10, 'alGetListener', (a) => {
		const out = remainingFloats(vm, a[1]);
		const param = num(a[0]);
		const v =
			param === AL_POSITION
				? lis.position
				: param === AL_VELOCITY
					? lis.velocity
					: param === AL_ORIENTATION
						? [...lis.at, ...lis.up]
						: [lis.gain];
		for (let i = 0; i < v.length && i < out.length; i++) out[i] = v[i];
	});
	reg(al10, 'alDistanceModel', (a) => {
		const m = num(a[0]);
		if (m === AL_NONE || (m >= AL_INVERSE_DISTANCE && m <= AL_EXPONENT_DISTANCE_CLAMPED)) audio.distanceModel = m;
		else audio.setError(AL_INVALID_VALUE);
	});
	reg(al10, 'alDopplerFactor', (a) => {
		audio.dopplerFactor = num(a[0]);
	});
	reg(al10, 'alDopplerVelocity', (a) => {
		audio.dopplerVelocity = num(a[0]);
	});
	reg('org/lwjgl/openal/AL11', 'alSpeedOfSound', (a) => {
		audio.speedOfSound = num(a[0]);
	});
	reg(al10, 'alEnable', () => undefined);
	reg(al10, 'alDisable', () => undefined);
	reg(al10, 'alIsEnabled', () => 0);
	const getGlobal = (param: number): number => {
		if (param === AL_DISTANCE_MODEL) return audio.distanceModel;
		if (param === AL_DOPPLER_FACTOR) return audio.dopplerFactor;
		if (param === AL_DOPPLER_VELOCITY) return audio.dopplerVelocity;
		if (param === AL_SPEED_OF_SOUND) return audio.speedOfSound;
		audio.setError(AL_INVALID_ENUM);
		return 0;
	};
	reg(al10, 'alGetInteger', (a) => {
		if (a.length > 1) {
			const out = remainingInts(vm, a[1]);
			if (out.length > 0) out[0] = getGlobal(num(a[0]));
			return;
		}
		return getGlobal(num(a[0]));
	});
	reg(al10, 'alGetFloat', (a) => {
		if (a.length > 1) {
			const out = remainingFloats(vm, a[1]);
			if (out.length > 0) out[0] = getGlobal(num(a[0]));
			return;
		}
		return getGlobal(num(a[0]));
	});
	reg(al10, 'alGetDouble', (a) => (a.length > 1 ? undefined : getGlobal(num(a[0]))));
	reg(al10, 'alGetBoolean', (a) => (getGlobal(num(a[0])) !== 0 ? 1 : 0));
	reg(al10, 'alGetString', (a) => {
		switch (num(a[0])) {
			case AL_VENDOR:
				return vm.createString('vibeOS');
			case AL_VERSION:
				return vm.createString('1.1 vibeOS WebAudio');
			case AL_RENDERER:
				return vm.createString('vibeOS software mixer');
			case AL_EXTENSIONS:
				return vm.createString('');
			default:
				audio.setError(AL_INVALID_ENUM);
				return null;
		}
	});
	reg(al10, 'alIsExtensionPresent', () => 0);
	reg(al10, 'alGetEnumValue', (a) => {
		const name = vm.extractString(a[0]);
		const table: Record<string, number> = {
			AL_FORMAT_MONO8,
			AL_FORMAT_MONO16,
			AL_FORMAT_STEREO8,
			AL_FORMAT_STEREO16,
		};
		return table[name] ?? 0;
	});

	const alc10 = 'org/lwjgl/openal/ALC10';
	reg(alc10, 'alcGetError', () => 0);
	reg(alc10, 'alcGetString', () => vm.createString('vibeOS WebAudio'));
	reg(alc10, 'alcIsExtensionPresent', () => 0);
	reg(alc10, 'alcGetInteger', (a) => {
		const out = remainingInts(vm, a[2]);
		if (out.length === 0) return;
		const param = num(a[1]);
		// ALC_MAJOR_VERSION, ALC_MINOR_VERSION, ALC_FREQUENCY, ALC_ATTRIBUTES_SIZE
		out[0] =
			param === 0x1000
				? 1
				: param === 0x1001
					? 1
					: param === 0x1007
						? audio.sampleRate
						: param === 0x1002
							? 0
							: 0;
	});
	reg(alc10, 'alcGetCurrentContext', () => null);
	reg(alc10, 'alcProcessContext', () => undefined);
	reg(alc10, 'alcSuspendContext', () => undefined);
}

// ---- javax.sound.sampled ----

interface PcmFormat {
	rate: number;
	bits: number;
	channels: number;
	signed: boolean;
	bigEndian: boolean;
	frameSize: number;
	obj: JObject | null;
}

interface LineState {
	kind: 'sdl' | 'clip';
	format: PcmFormat | null;
	open: boolean;
	running: boolean;
	src: AlSource | null;
	bufferBytes: number;
	listeners: JObject[];
	// Clip
	frames: number;
	// SourceDataLine: frames written in total, for available()
	writtenFrames: number;
}

const SDL_CLASS = 'vibeos/sound/DirectSourceDataLine';
const CLIP_CLASS = 'vibeos/sound/DirectClip';

// a class with no bytecode that implements the given interfaces; its methods are natives
function defineNativeClass(vm: JavaVm, name: string, interfaces: string[]): RuntimeClass {
	const existing = vm.classes.get(name);
	if (existing) return existing;
	const cls: RuntimeClass = {
		name,
		superClass: vm.loadClass('java/lang/Object'),
		interfaces: interfaces.map((i) => vm.loadClass(i)),
		classFile: null,
		accessFlags: 0x0011,
		isArray: false,
		isPrimitive: false,
		componentType: null,
		staticFields: new Map(),
		methods: new Map(),
		vtableCache: new Map(),
		staticMethodCache: new Map(),
		specialMethodCache: new Map(),
		assignableCache: new Map(),
		cpCache: [],
		cpLdcCache: [],
		initialized: true,
		initializing: false,
		classObject: null,
	};
	vm.classes.set(name, cls);
	return cls;
}

export function registerJavaSoundNatives(vm: JavaVm, audio: JavaAudio): void {
	const reg = (cls: string, name: string, fn: (a: JValue[]) => JValue | void) =>
		vm.registerNative(cls, name, '*', fn);
	const call = (obj: JObject, name: string, desc: string, args: JValue[] = []): JValue =>
		vm.invokeVirtual(obj.cls.name, name, desc, [obj, ...args]);
	const fail = (cls: string, msg: string): never => {
		throw vm.createThrowable(cls, msg);
	};

	const readFormat = (fmt: JValue): PcmFormat => {
		if (!fmt || typeof fmt !== 'object') return fail('java/lang/IllegalArgumentException', 'null AudioFormat');
		const f = fmt as JObject;
		const enc = call(f, 'getEncoding', '()Ljavax/sound/sampled/AudioFormat$Encoding;') as JObject | null;
		const encName = enc ? vm.extractString(call(enc, 'toString', '()Ljava/lang/String;')) : 'PCM_SIGNED';
		const rate = num(call(f, 'getSampleRate', '()F'));
		const bits = num(call(f, 'getSampleSizeInBits', '()I'));
		const channels = num(call(f, 'getChannels', '()I'));
		const bigEndian = num(call(f, 'isBigEndian', '()Z')) !== 0;
		const signed = encName === 'PCM_SIGNED';
		if (
			(encName !== 'PCM_SIGNED' && encName !== 'PCM_UNSIGNED') ||
			(bits !== 8 && bits !== 16) ||
			(channels !== 1 && channels !== 2) ||
			!(rate >= 4000 && rate <= 192000)
		) {
			fail(
				'java/lang/IllegalArgumentException',
				`Unsupported audio format ${encName} ${rate} Hz, ${bits} bit, ${channels} channels`
			);
		}
		return { rate, bits, channels, signed, bigEndian, frameSize: (bits >> 3) * channels, obj: f };
	};

	const stateOf = (line: JValue): LineState => {
		const st = (line as JObject | null)?.nativeData as LineState | undefined;
		if (!st) return fail('java/lang/IllegalStateException', 'not a vibeOS audio line');
		return st;
	};

	const lineEvent = (line: JObject, st: LineState, typeName: 'OPEN' | 'CLOSE' | 'START' | 'STOP'): void => {
		if (st.listeners.length === 0) return;
		const typeCls = vm.loadClass('javax/sound/sampled/LineEvent$Type');
		if (!typeCls.classFile) return;
		vm.ensureInitialized(typeCls);
		const type = typeCls.staticFields.get(`${typeName}:Ljavax/sound/sampled/LineEvent$Type;`) ?? null;
		const ev = vm.createObject('javax/sound/sampled/LineEvent');
		vm.invokeSpecial(
			'javax/sound/sampled/LineEvent',
			'<init>',
			'(Ljavax/sound/sampled/Line;Ljavax/sound/sampled/LineEvent$Type;J)V',
			[ev, line, type, BigInt(framePosition(st))]
		);
		for (const l of st.listeners.slice()) call(l, 'update', '(Ljavax/sound/sampled/LineEvent;)V', [ev]);
	};

	const framePosition = (st: LineState): number => {
		const src = st.src;
		if (!src) return 0;
		if (st.kind === 'sdl') return (src.line?.playedFrames ?? 0) + Math.floor(src.offset);
		if (src.current >= src.queue.length && src.queue.length > 0) return st.frames;
		return Math.floor(src.offset);
	};

	const newSource = (line: JObject, st: LineState, hooks: LineHooks): AlSource => {
		const src = audio.sources.get(audio.genSource())!;
		src.line = hooks;
		if (st.kind === 'clip') {
			hooks.onEnd = () => {
				st.running = false;
				lineEvent(line, st, 'STOP');
			};
		}
		return src;
	};

	const closeLine = (line: JObject, st: LineState): void => {
		if (!st.open) return;
		if (st.src) audio.sources.delete(st.src.id);
		st.src = null;
		st.open = false;
		st.running = false;
		lineEvent(line, st, 'CLOSE');
	};

	const makeLine = (kind: 'sdl' | 'clip', format: PcmFormat | null): JObject => {
		const st: LineState = {
			kind,
			format,
			open: false,
			running: false,
			src: null,
			bufferBytes: 0,
			listeners: [],
			frames: 0,
			writtenFrames: 0,
		};
		return vm.createObject(kind === 'sdl' ? SDL_CLASS : CLIP_CLASS, st);
	};

	defineNativeClass(vm, SDL_CLASS, ['javax/sound/sampled/SourceDataLine']);
	defineNativeClass(vm, CLIP_CLASS, ['javax/sound/sampled/Clip']);

	const lineClassName = (info: JValue): string => {
		if (!info || typeof info !== 'object') return '';
		const c = call(info as JObject, 'getLineClass', '()Ljava/lang/Class;') as JObject | null;
		const rc = c?.nativeData as RuntimeClass | undefined;
		return rc?.name ?? '';
	};
	const firstInfoFormat = (info: JObject): PcmFormat | null => {
		if (!vm.isAssignableFrom('javax/sound/sampled/DataLine$Info', info.cls)) return null;
		const arr = call(info, 'getFormats', '()[Ljavax/sound/sampled/AudioFormat;') as JObject | null;
		const first = (arr?.array as JValue[] | undefined)?.[0];
		if (!first) return null;
		try {
			return readFormat(first);
		} catch {
			return null;
		}
	};

	const as = 'javax/sound/sampled/AudioSystem';
	reg(as, 'getLine', (a) => {
		const info = a[0] as JObject;
		const name = lineClassName(info);
		if (name === 'javax/sound/sampled/Clip') return makeLine('clip', null);
		if (
			name === 'javax/sound/sampled/SourceDataLine' ||
			name === 'javax/sound/sampled/DataLine' ||
			name === 'javax/sound/sampled/Line'
		) {
			return makeLine('sdl', firstInfoFormat(info));
		}
		return fail('java/lang/IllegalArgumentException', `No line matching ${name.replace(/\//g, '.')} is supported.`);
	});
	reg(as, 'isLineSupported', (a) => {
		const name = lineClassName(a[0]);
		return name === 'javax/sound/sampled/Clip' ||
			name === 'javax/sound/sampled/SourceDataLine' ||
			name === 'javax/sound/sampled/DataLine'
			? 1
			: 0;
	});
	reg(as, 'getSourceDataLine', (a) => makeLine('sdl', readFormat(a[0])));
	reg(as, 'getClip', () => makeLine('clip', null));
	reg(as, 'getMixerInfo', () => vm.createObjectArray('javax/sound/sampled/Mixer$Info', 0));
	reg(as, 'getSourceLineInfo', () => vm.createObjectArray('javax/sound/sampled/Line$Info', 0));
	reg(as, 'getTargetLineInfo', () => vm.createObjectArray('javax/sound/sampled/Line$Info', 0));

	const lineInfo = (st: LineState): JValue => {
		const ifaceName = st.kind === 'clip' ? 'javax/sound/sampled/Clip' : 'javax/sound/sampled/SourceDataLine';
		const info = vm.createObject('javax/sound/sampled/DataLine$Info');
		vm.invokeSpecial(
			'javax/sound/sampled/DataLine$Info',
			'<init>',
			'(Ljava/lang/Class;Ljavax/sound/sampled/AudioFormat;)V',
			[info, vm.getClassObject(vm.loadClass(ifaceName)), st.format?.obj ?? null]
		);
		return info;
	};

	// natives shared by both line classes
	for (const cls of [SDL_CLASS, CLIP_CLASS]) {
		reg(cls, 'isOpen', (a) => (stateOf(a[0]).open ? 1 : 0));
		reg(cls, 'isRunning', (a) => {
			audio.pump();
			const st = stateOf(a[0]);
			if (!st.running || !st.src) return 0;
			if (st.kind === 'sdl') return st.src.queue.length > 0 ? 1 : 0;
			return st.src.state === AL_PLAYING ? 1 : 0;
		});
		reg(cls, 'isActive', (a) => {
			audio.pump();
			const st = stateOf(a[0]);
			return st.running && st.src && st.src.state === AL_PLAYING && st.src.queue.length > 0 ? 1 : 0;
		});
		reg(cls, 'getFormat', (a) => stateOf(a[0]).format?.obj ?? null);
		reg(cls, 'getLineInfo', (a) => lineInfo(stateOf(a[0])));
		reg(cls, 'getBufferSize', (a) => stateOf(a[0]).bufferBytes);
		reg(cls, 'getLevel', () => -1);
		reg(cls, 'getFramePosition', (a) => {
			audio.pump();
			return framePosition(stateOf(a[0])) | 0;
		});
		reg(cls, 'getLongFramePosition', (a) => {
			audio.pump();
			return BigInt(framePosition(stateOf(a[0])));
		});
		reg(cls, 'getMicrosecondPosition', (a) => {
			audio.pump();
			const st = stateOf(a[0]);
			return st.format ? BigInt(Math.floor((framePosition(st) * 1e6) / st.format.rate)) : 0n;
		});
		reg(cls, 'addLineListener', (a) => {
			const l = a[1] as JObject | null;
			if (l) stateOf(a[0]).listeners.push(l);
		});
		reg(cls, 'removeLineListener', (a) => {
			const st = stateOf(a[0]);
			st.listeners = st.listeners.filter((l) => l !== a[1]);
		});
		reg(cls, 'isControlSupported', () => 0);
		reg(cls, 'getControls', () => vm.createObjectArray('javax/sound/sampled/Control', 0));
		reg(cls, 'getControl', (a) => {
			const t = a[1] as JObject | null;
			return fail(
				'java/lang/IllegalArgumentException',
				`Unsupported control type: ${t ? vm.extractString(call(t, 'toString', '()Ljava/lang/String;')) : 'null'}`
			);
		});
		reg(cls, 'close', (a) => closeLine(a[0] as JObject, stateOf(a[0])));
		reg(cls, 'stop', (a) => {
			const st = stateOf(a[0]);
			if (!st.running) return;
			st.running = false;
			if (st.src) audio.pause(st.src);
			lineEvent(a[0] as JObject, st, 'STOP');
		});
		reg(cls, 'toString', (a) =>
			vm.createString(stateOf(a[0]).kind === 'clip' ? 'vibeOS Clip' : 'vibeOS SourceDataLine')
		);
		reg(cls, 'hashCode', (a) => (a[0] as JObject).id);
		reg(cls, 'equals', (a) => (a[0] === a[1] ? 1 : 0));
	}

	// SourceDataLine: a streaming source fed by write()
	const sdlQueuedFrames = (st: LineState): number => {
		const src = st.src;
		if (!src) return 0;
		let frames = 0;
		for (let i = src.current; i < src.queue.length; i++) frames += src.queue[i].frames;
		return Math.max(0, frames - Math.floor(src.offset));
	};
	const waitFor = (cond: () => boolean, maxMs: number): void => {
		const start = audio.now();
		audio.pump(true);
		while (!cond()) {
			if (audio.now() - start >= maxMs) return;
			audio.idle?.();
			blockingSleep(4);
			audio.pump(true);
		}
	};

	reg(SDL_CLASS, 'open', (a) => {
		const line = a[0] as JObject;
		const st = stateOf(line);
		if (st.open) return;
		const fmt = a.length > 1 && a[1] ? readFormat(a[1]) : st.format;
		if (!fmt) return fail('java/lang/IllegalArgumentException', 'no AudioFormat for SourceDataLine.open()');
		st.format = fmt;
		const requested = a.length > 2 ? num(a[2]) : 0;
		// the JDK's DirectAudioDevice defaults to half a second of audio
		const size = requested > 0 ? requested : Math.floor(fmt.rate / 2) * fmt.frameSize;
		st.bufferBytes = Math.max(fmt.frameSize, size - (size % fmt.frameSize));
		st.src = newSource(line, st, { dropProcessed: true, holdWhenEmpty: true, loopsLeft: 0, playedFrames: 0 });
		st.writtenFrames = 0;
		st.open = true;
		lineEvent(line, st, 'OPEN');
	});
	reg(SDL_CLASS, 'start', (a) => {
		const line = a[0] as JObject;
		const st = stateOf(line);
		if (!st.open || st.running || !st.src) return;
		st.running = true;
		audio.play(st.src);
		lineEvent(line, st, 'START');
	});
	reg(SDL_CLASS, 'write', (a) => {
		const st = stateOf(a[0]);
		const arr = (a[1] as JObject | null)?.array;
		if (!(arr instanceof Int8Array)) return fail('java/lang/NullPointerException', 'null buffer');
		const off = num(a[2]);
		let len = num(a[3]);
		if (off < 0 || len < 0 || off + len > arr.length)
			return fail('java/lang/ArrayIndexOutOfBoundsException', `${off}+${len} > ${arr.length}`);
		if (!st.open || !st.format || !st.src) return 0;
		const fmt = st.format;
		len -= len % fmt.frameSize;
		if (len === 0) return 0;
		const frames = len / fmt.frameSize;
		const capacity = st.bufferBytes / fmt.frameSize;
		if (st.running) {
			// block like the real line until the chunk fits; a chunk larger than the buffer waits for an empty queue
			const room = Math.max(capacity, frames);
			waitFor(() => sdlQueuedFrames(st) + frames <= room || !st.running || !st.open, 10000);
			if (!st.open || !st.src) return 0;
		}
		const bytes = new Uint8Array(arr.buffer, arr.byteOffset + off, len);
		const id = audio.genBuffer();
		const buf = audio.buffers.get(id)!;
		audio.buffers.delete(id);
		buf.freq = fmt.rate;
		buf.channels = fmt.channels;
		buf.bits = fmt.bits;
		buf.format =
			fmt.channels === 2
				? fmt.bits === 8
					? AL_FORMAT_STEREO8
					: AL_FORMAT_STEREO16
				: fmt.bits === 8
					? AL_FORMAT_MONO8
					: AL_FORMAT_MONO16;
		buf.data = decodePcm(bytes, fmt.bits, fmt.channels, fmt.signed, !fmt.bigEndian);
		buf.frames = frames;
		st.src.queue.push(buf);
		st.src.type = AL_STREAMING;
		st.writtenFrames += frames;
		return len;
	});
	reg(SDL_CLASS, 'available', (a) => {
		audio.pump();
		const st = stateOf(a[0]);
		if (!st.open || !st.format) return 0;
		return Math.max(0, st.bufferBytes - sdlQueuedFrames(st) * st.format.frameSize);
	});
	reg(SDL_CLASS, 'drain', (a) => {
		const st = stateOf(a[0]);
		if (!st.open || !st.running) return;
		waitFor(() => sdlQueuedFrames(st) === 0 || !st.running || !st.open, 2000);
	});
	reg(SDL_CLASS, 'flush', (a) => {
		const st = stateOf(a[0]);
		if (!st.src) return;
		const played = framePosition(st);
		st.src.queue = [];
		st.src.current = 0;
		st.src.offset = 0;
		if (st.src.line) st.src.line.playedFrames = played;
	});

	// Clip: one static buffer
	const loadClip = (line: JObject, st: LineState, fmt: PcmFormat, bytes: Uint8Array): void => {
		const id = audio.genBuffer();
		const buf = audio.buffers.get(id)!;
		audio.buffers.delete(id);
		buf.freq = fmt.rate;
		buf.channels = fmt.channels;
		buf.bits = fmt.bits;
		buf.data = decodePcm(bytes, fmt.bits, fmt.channels, fmt.signed, !fmt.bigEndian);
		buf.frames = buf.data.length / fmt.channels;
		st.format = fmt;
		st.frames = buf.frames;
		st.bufferBytes = buf.frames * fmt.frameSize;
		st.src = newSource(line, st, { dropProcessed: false, holdWhenEmpty: false, loopsLeft: 0, playedFrames: 0 });
		st.src.queue = [buf];
		st.src.type = AL_STATIC;
		st.open = true;
		lineEvent(line, st, 'OPEN');
	};
	const readStreamFully = (stream: JObject, frameSize: number, frameLength: number): Uint8Array => {
		const chunk = vm.createPrimitiveArray(8, 65536);
		const parts: Uint8Array[] = [];
		let total = 0;
		const limit = frameLength > 0 ? frameLength * frameSize : Infinity;
		while (total < limit) {
			const want = Math.min(65536 - (65536 % Math.max(1, frameSize)), limit - total);
			const n = num(call(stream, 'read', '([BII)I', [chunk, 0, want]));
			if (n <= 0) break;
			const src = chunk.array as Int8Array;
			parts.push(new Uint8Array(src.buffer.slice(src.byteOffset, src.byteOffset + n)));
			total += n;
		}
		const out = new Uint8Array(total);
		let pos = 0;
		for (const p of parts) {
			out.set(p, pos);
			pos += p.length;
		}
		return out;
	};
	reg(CLIP_CLASS, 'open', (a) => {
		const line = a[0] as JObject;
		const st = stateOf(line);
		if (st.open) return fail('java/lang/IllegalStateException', 'Clip is already open');
		if (a.length === 2) {
			const stream = a[1] as JObject | null;
			if (!stream) return fail('java/lang/NullPointerException', 'null AudioInputStream');
			const fmt = readFormat(call(stream, 'getFormat', '()Ljavax/sound/sampled/AudioFormat;'));
			const frameLength = num(call(stream, 'getFrameLength', '()J'));
			loadClip(line, st, fmt, readStreamFully(stream, fmt.frameSize, frameLength));
			return;
		}
		const fmt = readFormat(a[1]);
		const arr = (a[2] as JObject | null)?.array;
		if (!(arr instanceof Int8Array)) return fail('java/lang/NullPointerException', 'null data');
		const off = num(a[3]);
		const len = num(a[4]);
		loadClip(line, st, fmt, new Uint8Array(arr.buffer.slice(arr.byteOffset + off, arr.byteOffset + off + len)));
	});
	const startClip = (line: JObject, st: LineState): void => {
		const src = st.src;
		if (!st.open || !src) return;
		if (src.current >= src.queue.length) return;
		if (src.state === AL_PAUSED) src.state = AL_PLAYING;
		else if (src.state !== AL_PLAYING) {
			const off = src.offset;
			audio.play(src);
			src.offset = off;
		}
		if (!st.running) {
			st.running = true;
			lineEvent(line, st, 'START');
		}
	};
	reg(CLIP_CLASS, 'start', (a) => startClip(a[0] as JObject, stateOf(a[0])));
	reg(CLIP_CLASS, 'loop', (a) => {
		const st = stateOf(a[0]);
		if (!st.src) return;
		const count = num(a[1]);
		st.src.looping = count < 0;
		if (st.src.line) st.src.line.loopsLeft = count > 0 ? count : 0;
		startClip(a[0] as JObject, st);
	});
	reg(CLIP_CLASS, 'setLoopPoints', () => undefined);
	reg(CLIP_CLASS, 'getFrameLength', (a) => stateOf(a[0]).frames);
	reg(CLIP_CLASS, 'getMicrosecondLength', (a) => {
		const st = stateOf(a[0]);
		return st.format ? BigInt(Math.floor((st.frames * 1e6) / st.format.rate)) : 0n;
	});
	const setClipFrame = (st: LineState, frame: number): void => {
		const src = st.src;
		if (!src) return;
		const f = Math.max(0, Math.min(st.frames, frame));
		if (f >= st.frames) {
			src.current = src.queue.length;
			src.offset = 0;
			return;
		}
		src.current = 0;
		src.offset = f;
		if (src.state === AL_STOPPED) src.state = AL_INITIAL;
	};
	reg(CLIP_CLASS, 'setFramePosition', (a) => setClipFrame(stateOf(a[0]), num(a[1])));
	reg(CLIP_CLASS, 'setMicrosecondPosition', (a) => {
		const st = stateOf(a[0]);
		if (st.format) setClipFrame(st, Math.floor((num(a[1]) * st.format.rate) / 1e6));
	});
	reg(CLIP_CLASS, 'available', () => 0);
	reg(CLIP_CLASS, 'flush', () => undefined);
	reg(CLIP_CLASS, 'drain', (a) => {
		const st = stateOf(a[0]);
		const src = st.src;
		if (!src || !st.running || src.looping || !st.format) return;
		const remainingMs =
			((st.frames - Math.floor(src.offset)) / st.format.rate) * 1000 * (1 + (src.line?.loopsLeft ?? 0));
		waitFor(() => src.state !== AL_PLAYING, Math.min(30000, remainingMs + 100));
	});

	// RIFF WAVE (PCM) for AudioSystem.getAudioInputStream; the JDK finds its file readers through
	// service providers, which this VM does not load
	const readAllBytes = (stream: JObject): Uint8Array => readStreamFully(stream, 1, 0);
	const openUrlStream = (url: JObject): JObject => call(url, 'openStream', '()Ljava/io/InputStream;') as JObject;
	const openFileStream = (file: JObject): JObject => {
		const fis = vm.createObject('java/io/FileInputStream');
		vm.invokeSpecial('java/io/FileInputStream', '<init>', '(Ljava/io/File;)V', [fis, file]);
		return fis;
	};
	const makeFormat = (rate: number, bits: number, channels: number, signed: boolean, bigEndian: boolean): JObject => {
		const fmt = vm.createObject('javax/sound/sampled/AudioFormat');
		vm.invokeSpecial('javax/sound/sampled/AudioFormat', '<init>', '(FIIZZ)V', [
			fmt,
			rate,
			bits,
			channels,
			signed ? 1 : 0,
			bigEndian ? 1 : 0,
		]);
		return fmt;
	};
	const audioStreamFromBytes = (data: Uint8Array): JObject => {
		const wav = parseWav(data);
		if (!wav)
			return fail(
				'javax/sound/sampled/UnsupportedAudioFileException',
				'could not get audio input stream from input stream (only RIFF WAVE PCM is supported)'
			);
		const fmt = makeFormat(wav.rate, wav.bits, wav.channels, wav.bits > 8, false);
		const pcm = vm.createPrimitiveArray(8, wav.data.length);
		new Uint8Array((pcm.array as Int8Array).buffer).set(wav.data);
		const bais = vm.createObject('java/io/ByteArrayInputStream');
		vm.invokeSpecial('java/io/ByteArrayInputStream', '<init>', '([B)V', [bais, pcm]);
		const ais = vm.createObject('javax/sound/sampled/AudioInputStream');
		const frames = wav.data.length / ((wav.bits >> 3) * wav.channels);
		vm.invokeSpecial(
			'javax/sound/sampled/AudioInputStream',
			'<init>',
			'(Ljava/io/InputStream;Ljavax/sound/sampled/AudioFormat;J)V',
			[ais, bais, fmt, BigInt(frames)]
		);
		return ais;
	};
	reg(as, 'getAudioInputStream', (a) => {
		const arg = a[a.length - 1] as JObject | null;
		if (!arg) return fail('java/lang/NullPointerException', 'null source');
		if (a.length === 2) {
			// format conversion: hand back the stream when it is already in a format the lines take
			return arg;
		}
		if (vm.isAssignableFrom('java/io/File', arg.cls))
			return audioStreamFromBytes(readAllBytes(openFileStream(arg)));
		if (vm.isAssignableFrom('java/net/URL', arg.cls)) return audioStreamFromBytes(readAllBytes(openUrlStream(arg)));
		return audioStreamFromBytes(readAllBytes(arg));
	});
}

export interface WavData {
	rate: number;
	bits: number;
	channels: number;
	data: Uint8Array;
}

export function parseWav(bytes: Uint8Array): WavData | null {
	if (bytes.length < 12) return null;
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const tag = (p: number): string => String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]);
	if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
	let pos = 12;
	let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
	while (pos + 8 <= bytes.length) {
		const id = tag(pos);
		const size = dv.getUint32(pos + 4, true);
		const body = pos + 8;
		if (id === 'fmt ' && size >= 16) {
			let format = dv.getUint16(body, true);
			// WAVE_FORMAT_EXTENSIBLE carries the real format code in its sub-format GUID
			if (format === 0xfffe && size >= 26) format = dv.getUint16(body + 24, true);
			fmt = {
				format,
				channels: dv.getUint16(body + 2, true),
				rate: dv.getUint32(body + 4, true),
				bits: dv.getUint16(body + 14, true),
			};
		} else if (id === 'data' && fmt) {
			if (fmt.format !== 1) return null;
			const end = Math.min(bytes.length, body + size);
			return { rate: fmt.rate, bits: fmt.bits, channels: fmt.channels, data: bytes.slice(body, end) };
		}
		pos = body + size + (size & 1);
	}
	return null;
}
