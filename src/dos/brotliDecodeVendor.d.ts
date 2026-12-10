export interface BrotliDecodeOptions {
	customDictionary?: Int8Array | null;
}

export declare const BrotliDecode: (
	input: Int8Array,
	options?: BrotliDecodeOptions | null
) => Int8Array;
