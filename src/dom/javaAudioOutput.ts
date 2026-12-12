// Main-thread audio output for the vibeDOS JVM worker (src/nt/java/javaAudio.ts mixes OpenAL and
// javax.sound there). Workers have no AudioContext, so the worker posts interleaved stereo Float32
// blocks and this module plays them through an AudioWorklet ring buffer, or a ScriptProcessorNode
// where AudioWorklet is missing (insecure context, old engines).

import { attachAudioGain } from './audioMixer';

// ring sizes in frames are derived from the context rate: 2 s of capacity, playback starts or
// restarts after 40 ms are buffered, and latency above 300 ms is trimmed
const RING_SECONDS = 2;
const PREBUFFER_SECONDS = 0.04;
const MAX_LATENCY_SECONDS = 0.3;

const WORKLET_SOURCE = `
class VibeJavaAudio extends AudioWorkletProcessor {
	constructor(options) {
		super();
		const o = options.processorOptions;
		this.cap = o.cap;
		this.prebuffer = o.prebuffer;
		this.maxFill = o.maxFill;
		this.ring = new Float32Array(this.cap * 2);
		this.read = 0;
		this.fill = 0;
		this.primed = false;
		this.port.onmessage = (e) => this.push(e.data);
	}
	push(s) {
		const frames = s.length >> 1;
		let w = (this.read + this.fill) % this.cap;
		for (let i = 0; i < frames; i++) {
			this.ring[w * 2] = s[i * 2];
			this.ring[w * 2 + 1] = s[i * 2 + 1];
			w = (w + 1) % this.cap;
		}
		this.fill += frames;
		if (this.fill > this.maxFill) {
			const drop = this.fill - this.prebuffer * 2;
			this.read = (this.read + drop) % this.cap;
			this.fill -= drop;
		}
	}
	process(inputs, outputs) {
		const out = outputs[0];
		const l = out[0];
		const r = out[1] || out[0];
		const n = l.length;
		if (!this.primed && this.fill >= this.prebuffer) this.primed = true;
		for (let i = 0; i < n; i++) {
			if (this.primed && this.fill > 0) {
				l[i] = this.ring[this.read * 2];
				r[i] = this.ring[this.read * 2 + 1];
				this.read = (this.read + 1) % this.cap;
				this.fill--;
			} else {
				l[i] = 0;
				r[i] = 0;
				this.primed = false;
			}
		}
		return true;
	}
}
registerProcessor('vibe-java-audio', VibeJavaAudio);
`;

export class JavaAudioOutput {
	readonly ctx: AudioContext;
	private readonly masterGain: GainNode;
	private detachMixer: (() => void) | null = null;
	private node: AudioWorkletNode | ScriptProcessorNode | null = null;
	// blocks that arrive before the worklet module has loaded
	private early: Float32Array[] = [];
	// ScriptProcessorNode fallback ring
	private ring: Float32Array | null = null;
	private read = 0;
	private fill = 0;
	private primed = false;
	private closed = false;
	private readonly cap: number;
	private readonly prebuffer: number;
	private readonly maxFill: number;

	private constructor(ctx: AudioContext) {
		this.ctx = ctx;
		this.masterGain = ctx.createGain();
		this.masterGain.connect(ctx.destination);
		this.detachMixer = attachAudioGain(ctx, this.masterGain, 'Java Audio');
		this.cap = Math.ceil(ctx.sampleRate * RING_SECONDS);
		this.prebuffer = Math.ceil(ctx.sampleRate * PREBUFFER_SECONDS);
		this.maxFill = Math.ceil(ctx.sampleRate * MAX_LATENCY_SECONDS);
		void this.connect();
	}

	// null when the page has no Web Audio at all
	static create(): JavaAudioOutput | null {
		if (typeof AudioContext === 'undefined') return null;
		try {
			return new JavaAudioOutput(new AudioContext({ latencyHint: 'interactive' }));
		} catch {
			return null;
		}
	}

	get sampleRate(): number {
		return this.ctx.sampleRate;
	}

	private async connect(): Promise<void> {
		if (this.ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
			const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }));
			try {
				await this.ctx.audioWorklet.addModule(url);
				if (this.closed) return;
				const node = new AudioWorkletNode(this.ctx, 'vibe-java-audio', {
					numberOfInputs: 0,
					outputChannelCount: [2],
					processorOptions: { cap: this.cap, prebuffer: this.prebuffer, maxFill: this.maxFill },
				});
				node.connect(this.masterGain);
				this.node = node;
				for (const block of this.early) node.port.postMessage(block, [block.buffer]);
				this.early = [];
				return;
			} catch (err) {
				console.warn('[vibeDOS JVM] AudioWorklet unavailable, using ScriptProcessorNode:', err);
			} finally {
				URL.revokeObjectURL(url);
			}
		}
		if (this.closed) return;
		this.ring = new Float32Array(this.cap * 2);
		const sp = this.ctx.createScriptProcessor(2048, 0, 2);
		sp.onaudioprocess = (e) => this.renderFallback(e.outputBuffer);
		sp.connect(this.masterGain);
		this.node = sp;
		for (const block of this.early) this.pushFallback(block);
		this.early = [];
	}

	push(samples: Float32Array): void {
		if (this.closed) return;
		const node = this.node;
		if (!node) {
			this.early.push(samples);
			let frames = 0;
			for (const b of this.early) frames += b.length >> 1;
			while (frames > this.maxFill && this.early.length > 1) frames -= this.early.shift()!.length >> 1;
			return;
		}
		if (node instanceof ScriptProcessorNode) this.pushFallback(samples);
		else node.port.postMessage(samples, [samples.buffer]);
	}

	private pushFallback(s: Float32Array): void {
		const ring = this.ring;
		if (!ring) return;
		const frames = s.length >> 1;
		let w = (this.read + this.fill) % this.cap;
		for (let i = 0; i < frames; i++) {
			ring[w * 2] = s[i * 2];
			ring[w * 2 + 1] = s[i * 2 + 1];
			w = (w + 1) % this.cap;
		}
		this.fill += frames;
		if (this.fill > this.maxFill) {
			const drop = this.fill - this.prebuffer * 2;
			this.read = (this.read + drop) % this.cap;
			this.fill -= drop;
		}
	}

	private renderFallback(buf: AudioBuffer): void {
		const ring = this.ring;
		const l = buf.getChannelData(0);
		const r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : l;
		if (!this.primed && this.fill >= this.prebuffer) this.primed = true;
		for (let i = 0; i < l.length; i++) {
			if (ring && this.primed && this.fill > 0) {
				l[i] = ring[this.read * 2];
				r[i] = ring[this.read * 2 + 1];
				this.read = (this.read + 1) % this.cap;
				this.fill--;
			} else {
				l[i] = 0;
				r[i] = 0;
				this.primed = false;
			}
		}
	}

	// browsers keep a context created without a user gesture suspended until one arrives
	resume(): void {
		if (this.closed || this.ctx.state !== 'suspended') return;
		this.ctx.resume().catch(() => undefined);
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.early = [];
		try {
			this.node?.disconnect();
			this.masterGain.disconnect();
		} catch {
			// already disconnected
		}
		this.detachMixer?.();
		this.detachMixer = null;
		this.node = null;
		void this.ctx.close().catch(() => undefined);
	}
}
