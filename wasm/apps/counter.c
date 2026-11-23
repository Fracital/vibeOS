// Standalone Emscripten WebAssembly module with an exported function.
// Its JavaScript UI runs in a separate opaque-origin vibeOS application frame.

#include <stdint.h>

__attribute__((visibility("default")))
int32_t vibeos_add(int32_t left, int32_t right) {
	return left + right;
}

__attribute__((visibility("default")))
int32_t vibeos_multiply(int32_t left, int32_t right) {
	return left * right;
}
