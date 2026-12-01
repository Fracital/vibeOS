// fastfetch 2.71.0 src/detection/codec/codec_linux.c. VADRM, VAX11 and VDPAU
// are all off in the wasm build, so the whole VA/VDPAU path is compiled out
// (#else) and ffDetectCodecNative reports the missing headers.
import type { FF } from '../../common/ff';
import type { FFCodecOptions } from '../../modules/codec/codec';
import type { FFCodecResult } from './codec';

export function ffDetectCodecNative(_ff: FF, _options: FFCodecOptions, _result: FFCodecResult[]): Promise<string | null> {
	return Promise.resolve('Fastfetch was built without VA-API / VDPAU headers');
}
