#ifndef VIBEOS_NT51_WASM_STDIO_H
#define VIBEOS_NT51_WASM_STDIO_H

#include <stddef.h>
#include <stdint.h>

typedef struct FILE FILE;
extern FILE *stderr;
int fprintf(FILE *stream, const char *fmt, ...);
int swprintf(uint16_t *buf, const uint16_t *fmt, ...);
int sprintf(char *buf, const char *fmt, ...);

#endif
