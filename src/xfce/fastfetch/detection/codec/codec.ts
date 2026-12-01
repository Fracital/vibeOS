// fastfetch 2.71.0 src/detection/codec/codec.h and codec.c
import type { FF } from '../../common/ff';
import type { FFstrbuf } from '../../common/FFstrbuf';
import type { FFCodecOptions } from '../../modules/codec/codec';
import { ffDetectCodecNative } from './codec_linux';

export const FF_CODEC_TYPE_NONE = 0;
export const FF_CODEC_TYPE_UNKNOWN = 1 << 0;
export const FF_CODEC_TYPE_H261 = 1 << 1;
export const FF_CODEC_TYPE_H263 = 1 << 2;
export const FF_CODEC_TYPE_MJPEG = 1 << 3;
export const FF_CODEC_TYPE_MPEG1 = 1 << 4;
export const FF_CODEC_TYPE_MPEG2 = 1 << 5;
export const FF_CODEC_TYPE_DIVX_XVID = 1 << 6;
export const FF_CODEC_TYPE_H264 = 1 << 7;
export const FF_CODEC_TYPE_WMV8 = 1 << 8;
export const FF_CODEC_TYPE_WMV9 = 1 << 9;
export const FF_CODEC_TYPE_VC1 = 1 << 10;
export const FF_CODEC_TYPE_VP8 = 1 << 11;
export const FF_CODEC_TYPE_HEVC = 1 << 12;
export const FF_CODEC_TYPE_VP9 = 1 << 13;
export const FF_CODEC_TYPE_AV1 = 1 << 14;
export const FF_CODEC_TYPE_VVC = 1 << 15;
export const FF_CODEC_TYPE_DOLBY_VISION_HEVC = 1 << 16;
export const FF_CODEC_TYPE_PRORES = 1 << 17;
export const FF_CODEC_TYPE_PRORES_RAW = 1 << 18;
export const FF_CODEC_TYPE_MAX = FF_CODEC_TYPE_PRORES_RAW;

export interface FFCodecResult { gpu: FFstrbuf; decoders: number; encoders: number; platformApi: string }

export function ffDetectCodec(ff: FF, options: FFCodecOptions, result: FFCodecResult[]): Promise<string | null> {
	if (options.useVulkan) {
		// FF_HAVE_VULKAN is 0 in the wasm build
		return Promise.resolve('Fastfetch was built without Vulkan support');
	}
	return ffDetectCodecNative(ff, options, result);
}
