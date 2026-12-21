#ifndef VIBEOS_NT51_WASM_STRING_H
#define VIBEOS_NT51_WASM_STRING_H

#include <stddef.h>
#include <stdint.h>

void *memcpy(void *dst, const void *src, size_t n);
void *memmove(void *dst, const void *src, size_t n);
void *memset(void *dst, int c, size_t n);
int memcmp(const void *a, const void *b, size_t n);
size_t strlen(const char *s);
size_t wcslen(const uint16_t *s);
uint16_t *wcscpy(uint16_t *dst, const uint16_t *src);
uint16_t *wcsncpy(uint16_t *dst, const uint16_t *src, size_t n);
uint16_t *wcscat(uint16_t *dst, const uint16_t *src);
int wcscmp(const uint16_t *a, const uint16_t *b);
uint16_t *wcschr(const uint16_t *s, uint16_t ch);
uint16_t *wcsrchr(const uint16_t *s, uint16_t ch);
char *strcpy(char *dst, const char *src);
char *strncpy(char *dst, const char *src, size_t n);
char *strcat(char *dst, const char *src);
int strcmp(const char *a, const char *b);
char *strchr(const char *s, int ch);

#endif
