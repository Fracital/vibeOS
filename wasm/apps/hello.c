// Emscripten ES module smoke app for the isolated vibeOS WASM host.

#include <stdio.h>
#include <emscripten/emscripten.h>

EMSCRIPTEN_KEEPALIVE
int vibeos_square(int number) {
	return number * number;
}

int main(void) {
	puts("Hello from an Emscripten-compiled C application.");
	printf("vibeos_square(12) = %d\n", vibeos_square(12));
	puts("The C runtime and its JavaScript glue are running inside a sandbox.");
	return 0;
}
