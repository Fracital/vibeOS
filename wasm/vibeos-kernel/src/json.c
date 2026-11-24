// A small JSON reader for the inode journal and the protocol's arguments.

#include "vk.h"

#include <stdlib.h>
#include <string.h>

typedef struct Reader {
	const char *p;
	const char *end;
	int bad;
} Reader;

static void skip(Reader *r) {
	while (r->p < r->end && (*r->p == ' ' || *r->p == '\t' || *r->p == '\n' || *r->p == '\r')) r->p++;
}

static void put_utf8(VkBuf *b, unsigned cp) {
	char out[4];
	if (cp < 0x80) {
		out[0] = (char)cp;
		vk_buf_put(b, out, 1);
	} else if (cp < 0x800) {
		out[0] = (char)(0xc0 | (cp >> 6));
		out[1] = (char)(0x80 | (cp & 0x3f));
		vk_buf_put(b, out, 2);
	} else if (cp < 0x10000) {
		out[0] = (char)(0xe0 | (cp >> 12));
		out[1] = (char)(0x80 | ((cp >> 6) & 0x3f));
		out[2] = (char)(0x80 | (cp & 0x3f));
		vk_buf_put(b, out, 3);
	} else {
		out[0] = (char)(0xf0 | (cp >> 18));
		out[1] = (char)(0x80 | ((cp >> 12) & 0x3f));
		out[2] = (char)(0x80 | ((cp >> 6) & 0x3f));
		out[3] = (char)(0x80 | (cp & 0x3f));
		vk_buf_put(b, out, 4);
	}
}

static int hex4(Reader *r, unsigned *out) {
	unsigned v = 0;
	int i;
	if (r->end - r->p < 4) return 0;
	for (i = 0; i < 4; i++) {
		char c = r->p[i];
		v <<= 4;
		if (c >= '0' && c <= '9') v |= (unsigned)(c - '0');
		else if (c >= 'a' && c <= 'f') v |= (unsigned)(c - 'a' + 10);
		else if (c >= 'A' && c <= 'F') v |= (unsigned)(c - 'A' + 10);
		else return 0;
	}
	r->p += 4;
	*out = v;
	return 1;
}

static char *read_string(Reader *r, size_t *len) {
	VkBuf b = {0};
	r->p++;
	while (r->p < r->end && *r->p != '"') {
		char c = *r->p++;
		if (c != '\\') {
			vk_buf_putc(&b, c);
			continue;
		}
		if (r->p >= r->end) break;
		c = *r->p++;
		switch (c) {
		case 'b': vk_buf_putc(&b, '\b'); break;
		case 'f': vk_buf_putc(&b, '\f'); break;
		case 'n': vk_buf_putc(&b, '\n'); break;
		case 'r': vk_buf_putc(&b, '\r'); break;
		case 't': vk_buf_putc(&b, '\t'); break;
		case 'u': {
			unsigned cp;
			if (!hex4(r, &cp)) {
				r->bad = 1;
				break;
			}
			if (cp >= 0xd800 && cp <= 0xdbff && r->end - r->p >= 6 && r->p[0] == '\\' && r->p[1] == 'u') {
				unsigned lo;
				r->p += 2;
				if (hex4(r, &lo) && lo >= 0xdc00 && lo <= 0xdfff) cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
				else r->bad = 1;
			}
			put_utf8(&b, cp);
			break;
		}
		default: vk_buf_putc(&b, c);
		}
	}
	if (r->p >= r->end) r->bad = 1;
	else r->p++;
	if (len) *len = b.n;
	return vk_buf_cstr(&b);
}

static void read_value(Reader *r, VkJson *out, int depth);

static void push_kid(VkJson *out, char *key, size_t *cap) {
	if (out->n == *cap) {
		*cap = *cap ? *cap * 2 : 4;
		out->kids = vk_realloc(out->kids, *cap * sizeof *out->kids);
		if (out->type == VK_JOBJ) out->keys = vk_realloc(out->keys, *cap * sizeof *out->keys);
	}
	memset(&out->kids[out->n], 0, sizeof out->kids[out->n]);
	if (out->type == VK_JOBJ) out->keys[out->n] = key;
	out->n++;
}

static void read_value(Reader *r, VkJson *out, int depth) {
	memset(out, 0, sizeof *out);
	skip(r);
	if (r->p >= r->end || depth > 64) {
		r->bad = 1;
		return;
	}
	if (*r->p == '{' || *r->p == '[') {
		char close = *r->p == '{' ? '}' : ']';
		size_t cap = 0;
		out->type = *r->p == '{' ? VK_JOBJ : VK_JARR;
		r->p++;
		skip(r);
		if (r->p < r->end && *r->p == close) {
			r->p++;
			return;
		}
		while (!r->bad) {
			char *key = 0;
			skip(r);
			if (out->type == VK_JOBJ) {
				if (r->p >= r->end || *r->p != '"') {
					r->bad = 1;
					return;
				}
				key = read_string(r, 0);
				skip(r);
				if (r->p >= r->end || *r->p != ':') {
					free(key);
					r->bad = 1;
					return;
				}
				r->p++;
			}
			push_kid(out, key, &cap);
			read_value(r, &out->kids[out->n - 1], depth + 1);
			skip(r);
			if (r->p < r->end && *r->p == ',') {
				r->p++;
				continue;
			}
			if (r->p < r->end && *r->p == close) {
				r->p++;
				return;
			}
			r->bad = 1;
		}
		return;
	}
	if (*r->p == '"') {
		out->type = VK_JSTR;
		out->str = read_string(r, &out->len);
		return;
	}
	if (r->end - r->p >= 4 && strncmp(r->p, "true", 4) == 0) {
		out->type = VK_JBOOL;
		out->num = 1;
		r->p += 4;
		return;
	}
	if (r->end - r->p >= 5 && strncmp(r->p, "false", 5) == 0) {
		out->type = VK_JBOOL;
		r->p += 5;
		return;
	}
	if (r->end - r->p >= 4 && strncmp(r->p, "null", 4) == 0) {
		out->type = VK_JNULL;
		r->p += 4;
		return;
	}
	{
		char tmp[64];
		size_t n = 0;
		while (r->p + n < r->end && n < sizeof tmp - 1 && strchr("+-0123456789.eE", r->p[n])) n++;
		if (n == 0) {
			r->bad = 1;
			return;
		}
		memcpy(tmp, r->p, n);
		tmp[n] = 0;
		out->type = VK_JNUM;
		out->num = strtod(tmp, 0);
		r->p += n;
	}
}

static void free_inner(VkJson *j) {
	size_t i;
	for (i = 0; i < j->n; i++) {
		free_inner(&j->kids[i]);
		if (j->keys) free(j->keys[i]);
	}
	free(j->kids);
	free(j->keys);
	free(j->str);
}

VkJson *vk_json_parse(const char *text, size_t n) {
	Reader r;
	VkJson *out = vk_alloc(sizeof *out);
	r.p = text;
	r.end = text + n;
	r.bad = 0;
	read_value(&r, out, 0);
	skip(&r);
	if (r.bad || r.p != r.end) {
		free_inner(out);
		free(out);
		return 0;
	}
	return out;
}

void vk_json_free(VkJson *j) {
	if (!j) return;
	free_inner(j);
	free(j);
}

VkJson *vk_json_get(VkJson *obj, const char *key) {
	size_t i;
	if (!obj || obj->type != VK_JOBJ) return 0;
	for (i = 0; i < obj->n; i++)
		if (strcmp(obj->keys[i], key) == 0) return &obj->kids[i];
	return 0;
}
