// Browser microphone capture for vibeBox guests (SB16 ADC / DMA recording).
// Uses navigator.mediaDevices.getUserMedia + an inline Blob AudioWorkletNode (with
// ScriptProcessorNode fallback) to deliver ~20 ms mono Int16 PCM chunks on demand.

export interface MicCaptureOptions {
	onPcm: (samples: Int16Array, sampleRate: number) => void;
	onStateChange?: (state: MicCaptureState) => void;
}

export type MicCaptureState = 'idle' | 'starting' | 'active' | 'denied' | 'unavailable';

const WORKLET_PROCESSOR_NAME = 'vibebox-mic-capture';

const WORKLET_SOURCE = `
class VibeBoxMicCaptureProcessor extends AudioWorkletProcessor {
	constructor(options) {
		super();
		const target = (options && options.processorOptions && options.processorOptions.chunkSamples) || 960;
		this.chunkSamples = Math.max(128, Math.min(4096, target | 0));
		this.buf = new Int16Array(this.chunkSamples);
		this.pos = 0;
	}

	process(inputs) {
		const input = inputs && inputs[0];
		const ch0 = input && input[0];
		if (!ch0 || ch0.length === 0) return true;
		const ch1 = input.length > 1 ? input[1] : null;
		for (let i = 0; i < ch0.length; i++) {
			const f = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
			const clamped = f > 1 ? 1 : f < -1 ? -1 : f;
			this.buf[this.pos++] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
			if (this.pos >= this.chunkSamples) {
				const out = this.buf;
				this.port.postMessage({ samples: out, sampleRate }, [out.buffer]);
				this.buf = new Int16Array(this.chunkSamples);
				this.pos = 0;
			}
		}
		return true;
	}
}
registerProcessor('${WORKLET_PROCESSOR_NAME}', VibeBoxMicCaptureProcessor);
`;

export class BrowserMicCapture {
	private readonly onPcm: (samples: Int16Array, sampleRate: number) => void;
	private readonly onStateChange?: (state: MicCaptureState) => void;

	private state: MicCaptureState = 'idle';
	private generation = 0;
	private stream: MediaStream | null = null;
	private ctx: AudioContext | null = null;
	private source: MediaStreamAudioSourceNode | null = null;
	private workletNode: AudioWorkletNode | null = null;
	private scriptNode: ScriptProcessorNode | null = null;
	private muteGain: GainNode | null = null;
	private workletBlobUrl: string | null = null;

	constructor(options: MicCaptureOptions) {
		this.onPcm = options.onPcm;
		this.onStateChange = options.onStateChange;
	}

	getState(): MicCaptureState {
		return this.state;
	}

	isActive(): boolean {
		return this.state === 'active' || this.state === 'starting';
	}

	private setState(next: MicCaptureState): void {
		if (this.state === next) return;
		this.state = next;
		this.onStateChange?.(next);
	}

	async start(): Promise<boolean> {
		if (this.state === 'active' || this.state === 'starting') {
			return true;
		}
		if (
			typeof navigator === 'undefined' ||
			!navigator.mediaDevices ||
			typeof navigator.mediaDevices.getUserMedia !== 'function'
		) {
			this.setState('unavailable');
			return false;
		}
		const AudioCtx =
			typeof AudioContext !== 'undefined'
				? AudioContext
				: (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
		if (!AudioCtx) {
			this.setState('unavailable');
			return false;
		}

		const gen = ++this.generation;
		this.setState('starting');

		let stream: MediaStream;
		try {
			stream = await navigator.mediaDevices.getUserMedia({
				audio: {
					echoCancellation: false,
					noiseSuppression: false,
					autoGainControl: true,
				},
			});
		} catch (err) {
			if (gen !== this.generation) return false;
			const name = (err as { name?: string } | null)?.name ?? '';
			this.setState(name === 'NotAllowedError' || name === 'PermissionDeniedError' ? 'denied' : 'unavailable');
			return false;
		}

		if (gen !== this.generation) {
			for (const track of stream.getTracks()) track.stop();
			return false;
		}

		try {
			const ctx = new AudioCtx();
			if (ctx.state === 'suspended') {
				await ctx.resume().catch(() => {});
			}
			if (gen !== this.generation) {
				for (const track of stream.getTracks()) track.stop();
				void ctx.close().catch(() => {});
				return false;
			}

			this.stream = stream;
			this.ctx = ctx;
			const source = ctx.createMediaStreamSource(stream);
			this.source = source;

			const sampleRate = Math.max(8000, Math.round(ctx.sampleRate || 48000));
			const chunkSamples = Math.max(256, Math.round(sampleRate * 0.02));
			const muteGain = ctx.createGain();
			muteGain.gain.value = 0;
			muteGain.connect(ctx.destination);
			this.muteGain = muteGain;

			const attachedWorklet = await this.tryAttachWorklet(ctx, source, muteGain, chunkSamples, gen);
			if (gen !== this.generation) {
				this.stop();
				return false;
			}
			if (!attachedWorklet) {
				this.attachScriptProcessorFallback(ctx, source, muteGain, sampleRate);
			}

			for (const track of stream.getAudioTracks()) {
				track.addEventListener('ended', () => {
					if (gen === this.generation) {
						this.stop();
					}
				});
			}

			this.setState('active');
			return true;
		} catch {
			if (gen === this.generation) {
				this.stop();
				this.setState('unavailable');
			}
			return false;
		}
	}

	private async tryAttachWorklet(
		ctx: AudioContext,
		source: MediaStreamAudioSourceNode,
		muteGain: GainNode,
		chunkSamples: number,
		gen: number
	): Promise<boolean> {
		if (
			!ctx.audioWorklet ||
			typeof AudioWorkletNode === 'undefined' ||
			typeof Blob === 'undefined' ||
			typeof URL === 'undefined' ||
			typeof URL.createObjectURL !== 'function'
		) {
			return false;
		}
		try {
			const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
			const url = URL.createObjectURL(blob);
			this.workletBlobUrl = url;
			await ctx.audioWorklet.addModule(url);
			if (gen !== this.generation) return false;
			const node = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME, {
				numberOfInputs: 1,
				numberOfOutputs: 1,
				channelCount: 1,
				processorOptions: { chunkSamples },
			});
			node.port.onmessage = (ev: MessageEvent) => {
				if (gen !== this.generation) return;
				const data = ev.data as { samples?: Int16Array; sampleRate?: number } | null;
				if (data && data.samples instanceof Int16Array && data.samples.length > 0) {
					this.onPcm(data.samples, data.sampleRate || ctx.sampleRate || 48000);
				}
			};
			source.connect(node);
			node.connect(muteGain);
			this.workletNode = node;
			return true;
		} catch {
			if (this.workletBlobUrl) {
				URL.revokeObjectURL(this.workletBlobUrl);
				this.workletBlobUrl = null;
			}
			return false;
		}
	}

	private attachScriptProcessorFallback(
		ctx: AudioContext,
		source: MediaStreamAudioSourceNode,
		muteGain: GainNode,
		sampleRate: number
	): void {
		const gen = this.generation;
		const proc = ctx.createScriptProcessor(1024, 1, 1);
		proc.onaudioprocess = (ev: AudioProcessingEvent) => {
			if (gen !== this.generation) return;
			const input = ev.inputBuffer.getChannelData(0);
			if (!input || input.length === 0) return;
			const out = new Int16Array(input.length);
			for (let i = 0; i < input.length; i++) {
				const f = input[i];
				const clamped = f > 1 ? 1 : f < -1 ? -1 : f;
				out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
			}
			this.onPcm(out, sampleRate);
		};
		source.connect(proc);
		proc.connect(muteGain);
		this.scriptNode = proc;
	}

	stop(): void {
		this.generation++;
		if (this.workletNode) {
			try {
				this.workletNode.port.onmessage = null;
				this.workletNode.disconnect();
			} catch {
				// Ignore disconnect errors during teardown.
			}
			this.workletNode = null;
		}
		if (this.scriptNode) {
			try {
				this.scriptNode.onaudioprocess = null;
				this.scriptNode.disconnect();
			} catch {
				// Ignore disconnect errors during teardown.
			}
			this.scriptNode = null;
		}
		if (this.source) {
			try {
				this.source.disconnect();
			} catch {
				// Ignore disconnect errors during teardown.
			}
			this.source = null;
		}
		if (this.muteGain) {
			try {
				this.muteGain.disconnect();
			} catch {
				// Ignore disconnect errors during teardown.
			}
			this.muteGain = null;
		}
		if (this.stream) {
			for (const track of this.stream.getTracks()) {
				try {
					track.stop();
				} catch {
					// Ignore track stop errors.
				}
			}
			this.stream = null;
		}
		if (this.ctx) {
			const ctx = this.ctx;
			this.ctx = null;
			void ctx.close().catch(() => {});
		}
		if (this.workletBlobUrl) {
			URL.revokeObjectURL(this.workletBlobUrl);
			this.workletBlobUrl = null;
		}
		this.setState('idle');
	}
}
