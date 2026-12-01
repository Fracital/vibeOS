// fastfetch 2.71.0 src/common/binary.h and src/common/impl/binary_linux.c:
// the wasm build has ENABLE_ELF=OFF, so ffBinaryExtractStrings is the stub
// that never calls CB.
export function ffBinaryExtractStrings(_file: string, _cb: (str: string, len: number) => boolean, _minLength: number): string | null {
	return 'Fastfetch was built without libelf support';
}
