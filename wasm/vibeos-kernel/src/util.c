// Strings, paths, growable buffers and JSON output.

#define _POSIX_C_SOURCE 200809L

#include "vk.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

void *vk_alloc(size_t n) {
	void *p = calloc(1, n ? n : 1);
	if (!p) abort();
	return p;
}

void *vk_realloc(void *p, size_t n) {
	void *q = realloc(p, n ? n : 1);
	if (!q) abort();
	return q;
}

char *vk_strndup(const char *s, size_t n) {
	char *out = vk_alloc(n + 1);
	memcpy(out, s, n);
	out[n] = 0;
	return out;
}

char *vk_strdup(const char *s) { return vk_strndup(s, strlen(s)); }

char *vk_join(const char *dir, const char *name) {
	size_t a = strlen(dir);
	size_t b = strlen(name);
	char *out;
	if (a == 1 && dir[0] == '/') {
		out = vk_alloc(b + 2);
		out[0] = '/';
		memcpy(out + 1, name, b + 1);
		return out;
	}
	out = vk_alloc(a + b + 2);
	memcpy(out, dir, a);
	out[a] = '/';
	memcpy(out + a + 1, name, b + 1);
	return out;
}

// path.slice(0, path.lastIndexOf('/')) || '/'
char *vk_parent(const char *path) {
	const char *slash = strrchr(path, '/');
	if (!slash || slash == path) return vk_strdup("/");
	return vk_strndup(path, (size_t)(slash - path));
}

const char *vk_base(const char *path) {
	const char *slash = strrchr(path, '/');
	return slash ? slash + 1 : path;
}

// path === prefix || path.startsWith(prefix + '/')
int vk_under(const char *path, const char *prefix) {
	size_t n = strlen(prefix);
	if (strcmp(prefix, "/") == 0) return path[0] == '/';
	if (strncmp(path, prefix, n) != 0) return 0;
	return path[n] == 0 || path[n] == '/';
}

// to + path.slice(from.length)
char *vk_rebase(const char *path, const char *from, const char *to) {
	size_t a = strlen(from);
	size_t b = strlen(to);
	size_t c = strlen(path + a);
	char *out = vk_alloc(b + c + 1);
	memcpy(out, to, b);
	memcpy(out + b, path + a, c + 1);
	return out;
}

// '.', empty parts and '..' resolved by text, as normalizePath () does
char *vk_norm(const char *path) {
	size_t len = strlen(path);
	char *out = vk_alloc(len + 2);
	size_t o = 0;
	const char *p = path;
	out[o++] = '/';
	while (*p) {
		const char *start;
		size_t n;
		while (*p == '/') p++;
		if (!*p) break;
		start = p;
		while (*p && *p != '/') p++;
		n = (size_t)(p - start);
		if (n == 1 && start[0] == '.') continue;
		if (n == 2 && start[0] == '.' && start[1] == '.') {
			while (o > 1 && out[o - 1] != '/') o--;
			if (o > 1) o--;
			continue;
		}
		if (o > 1) out[o++] = '/';
		memcpy(out + o, start, n);
		o += n;
	}
	out[o] = 0;
	return out;
}

double vk_now_ms(void) {
	struct timespec ts;
	clock_gettime(CLOCK_REALTIME, &ts);
	return floor((double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6);
}

int32_t vk_to_int32(double v) {
	double m;
	if (!isfinite(v)) return 0;
	m = fmod(trunc(v), 4294967296.0);
	if (m < 0) m += 4294967296.0;
	return (int32_t)(uint32_t)m;
}

void vk_buf_put(VkBuf *b, const void *data, size_t n) {
	if (b->n + n + 1 > b->cap) {
		size_t cap = b->cap ? b->cap : 256;
		while (cap < b->n + n + 1) cap *= 2;
		b->p = vk_realloc(b->p, cap);
		b->cap = cap;
	}
	if (n) memcpy(b->p + b->n, data, n);
	b->n += n;
	b->p[b->n] = 0;
}

void vk_buf_puts(VkBuf *b, const char *s) { vk_buf_put(b, s, strlen(s)); }

void vk_buf_putc(VkBuf *b, char c) { vk_buf_put(b, &c, 1); }

// JSON.stringify of a number: integers as integers, the rest round trip
void vk_buf_num(VkBuf *b, double v) {
	char tmp[40];
	if (!isfinite(v)) {
		vk_buf_puts(b, "null");
		return;
	}
	if (v == floor(v) && fabs(v) < 9007199254740992.0) snprintf(tmp, sizeof tmp, "%.0f", v);
	else snprintf(tmp, sizeof tmp, "%.17g", v);
	vk_buf_puts(b, tmp);
}

// JSON.stringify of a string whose bytes are UTF-8
void vk_buf_jstr(VkBuf *b, const char *s) {
	const unsigned char *p = (const unsigned char *)s;
	vk_buf_putc(b, '"');
	for (; *p; p++) {
		char tmp[8];
		switch (*p) {
		case '"': vk_buf_puts(b, "\\\""); break;
		case '\\': vk_buf_puts(b, "\\\\"); break;
		case '\b': vk_buf_puts(b, "\\b"); break;
		case '\f': vk_buf_puts(b, "\\f"); break;
		case '\n': vk_buf_puts(b, "\\n"); break;
		case '\r': vk_buf_puts(b, "\\r"); break;
		case '\t': vk_buf_puts(b, "\\t"); break;
		default:
			if (*p < 0x20) {
				snprintf(tmp, sizeof tmp, "\\u%04x", *p);
				vk_buf_puts(b, tmp);
			} else {
				vk_buf_putc(b, (char)*p);
			}
		}
	}
	vk_buf_putc(b, '"');
}

char *vk_buf_cstr(VkBuf *b) {
	if (!b->p) vk_buf_put(b, "", 0);
	return (char *)b->p;
}

void vk_buf_free(VkBuf *b) {
	free(b->p);
	b->p = 0;
	b->n = b->cap = 0;
}

void vk_strs_push(VkStrs *s, const char *str) {
	if (s->n == s->cap) {
		s->cap = s->cap ? s->cap * 2 : 8;
		s->v = vk_realloc(s->v, s->cap * sizeof *s->v);
	}
	s->v[s->n++] = vk_strdup(str);
}

int vk_strs_has(const VkStrs *s, const char *str) {
	size_t i;
	for (i = 0; i < s->n; i++)
		if (strcmp(s->v[i], str) == 0) return 1;
	return 0;
}

static int cmp_str(const void *a, const void *b) {
	return strcmp(*(char *const *)a, *(char *const *)b);
}

void vk_strs_sort(VkStrs *s) {
	if (s->n > 1) qsort(s->v, s->n, sizeof *s->v, cmp_str);
}

void vk_strs_free(VkStrs *s) {
	size_t i;
	for (i = 0; i < s->n; i++) free(s->v[i]);
	free(s->v);
	s->v = 0;
	s->n = s->cap = 0;
}

VIBE_EXPORT void *vibe_alloc(int n) { return vk_alloc(n > 0 ? (size_t)n : 1); }

VIBE_EXPORT void vibe_free(void *p) { free(p); }
