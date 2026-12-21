// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-audio-dsp.wasm
// Default-ON, opt-out via localStorage['vibebox.audioDspWasm'] === '0'.

export const AUDIO_DSP_WASM_FLAG = 'vibebox.audioDspWasm';
export const DEFAULT_AUDIO_DSP_WASM_URL = '/vibedos-wasm/vibe-audio-dsp.wasm';

export interface AudioDspWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	audio_dsp_version: () => number;
	audio_dsp_adpcm_ptr: () => number;
	audio_dsp_pcm_ptr: () => number;
	audio_dsp_mix_ptr: () => number;
	audio_dsp_clear_mix: (frames: number) => void;
	audio_dsp_mix_mono_pcm16: (frames: number, gainL: number, gainR: number) => number;
	audio_dsp_decode_ima_adpcm: (inLen: number, initPred: number, initIdx: number) => number;
}

let cachedExports: AudioDspWasmExports | null = null;

export function isAudioDspWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(AUDIO_DSP_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetAudioDspWasmForTest(): void { cachedExports = null; }

export async function initAudioDspWasmFromBytes(bytes: BufferSource): Promise<AudioDspWasmExports | null> {
	if (!isAudioDspWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-audio-dsp.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as AudioDspWasmExports;
	return cachedExports;
}

export async function initAudioDspWasmFromUrl(url: string = DEFAULT_AUDIO_DSP_WASM_URL): Promise<AudioDspWasmExports | null> {
	if (!isAudioDspWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initAudioDspWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getAudioDspWasmExports(): AudioDspWasmExports | null { return cachedExports; }
