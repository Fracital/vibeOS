#ifndef VIBEOS_NT51_WASM_STDLIB_H
#define VIBEOS_NT51_WASM_STDLIB_H

#include <stddef.h>
#include <stdint.h>

void *malloc(size_t size);
void *calloc(size_t count, size_t size);
void *realloc(void *ptr, size_t size);
void free(void *ptr);
int abs(int x);
long labs(long x);
long strtol(const char *s, char **endptr, int base);
long wcstol(const uint16_t *s, uint16_t **endptr, int base);
uint16_t *_ltow(long val, uint16_t *buf, int radix);
char *_ltoa(long val, char *buf, int radix);

#endif
