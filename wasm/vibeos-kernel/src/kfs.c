// The wire form of src/dom/nativeFs.ts's request (): the $VKFILES requests of
// wasm/xfce/session-wasm/proc/vibeos-kfd.js, answered by vfs.c.
//
// A payload is a u32 (little endian) length, that many bytes of JSON
// arguments, then the data. A reply is a value (a count, a handle, 0, or a
// negative WASI errno) and, for most operations, bytes: JSON, or for READ
// and WRITE an f64 start offset followed by the bytes read.

#include "vk.h"

#include <math.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

#ifdef __EMSCRIPTEN__
// js/kfs-worker.mjs reads VibeAttr at these offsets
_Static_assert(offsetof(VibeAttr, size) == 24, "VibeAttr.size");
_Static_assert(offsetof(VibeAttr, atime) == 32, "VibeAttr.atime");
_Static_assert(offsetof(VibeAttr, gen) == 56, "VibeAttr.gen");
_Static_assert(offsetof(VibeAttr, has_target) == 60, "VibeAttr.has_target");
_Static_assert(offsetof(VibeAttr, target) == 64, "VibeAttr.target");
_Static_assert(sizeof(VibeAttr) == 4160, "VibeAttr size");
#endif

typedef struct Args {
	VkJson *json;
	const unsigned char *data;
	size_t n;
} Args;

static VkJson *arg(const Args *a, const char *key) { return a->json ? vk_json_get(a->json, key) : 0; }

// Number (args[key])
static double num(const Args *a, const char *key) {
	VkJson *v = arg(a, key);
	if (!v) return NAN;
	switch (v->type) {
	case VK_JNULL: return 0;
	case VK_JBOOL:
	case VK_JNUM: return v->num;
	case VK_JSTR: {
		char *end;
		const char *s = v->str;
		double d;
		while (*s == ' ' || *s == '\t' || *s == '\n' || *s == '\r') s++;
		if (!*s) return 0;
		d = strtod(s, &end);
		while (*end == ' ' || *end == '\t' || *end == '\n' || *end == '\r') end++;
		return *end ? NAN : d;
	}
	case VK_JARR:
		if (v->n == 0) return 0;
		return NAN;
	default: return NAN;
	}
}

// args[key] != null
static int present(const Args *a, const char *key) {
	VkJson *v = arg(a, key);
	return v && v->type != VK_JNULL;
}

// a number the way the server's maps take it: one that names no inode is 0,
// which nothing is numbered
static unsigned ino_arg(const Args *a, const char *key) {
	double d = num(a, key);
	if (!(d >= 0) || d != floor(d) || d >= 4294967296.0) return 0;
	return (unsigned)d;
}

// String (args[key])
static char *str(const Args *a, const char *key) {
	VkJson *v = arg(a, key);
	VkBuf b = {0};
	if (!v) return vk_strdup("undefined");
	switch (v->type) {
	case VK_JNULL: return vk_strdup("null");
	case VK_JBOOL: return vk_strdup(v->num ? "true" : "false");
	case VK_JSTR: return vk_strdup(v->str);
	case VK_JNUM: vk_buf_num(&b, v->num); return vk_buf_cstr(&b);
	case VK_JOBJ: return vk_strdup("[object Object]");
	default: return vk_strdup("");
	}
}

// a string argument with a NUL in it, which the C string would cut short
static int has_nul(const Args *a, const char *key) {
	VkJson *v = arg(a, key);
	return v && v->type == VK_JSTR && strlen(v->str) != v->len;
}

// String (args[key]) as a name: one with a NUL in it becomes "/", which
// entryPath () refuses with the same EINVAL, at the same point
static char *name_arg(const Args *a, const char *key) {
	return has_nul(a, key) ? vk_strdup("/") : str(a, key);
}

static void set_from(const Args *a, VkSet *set) {
	memset(set, 0, sizeof *set);
	if (present(a, "size")) {
		set->has_size = 1;
		set->size = num(a, "size");
	}
	if (present(a, "mode")) {
		set->has_mode = 1;
		set->mode = (double)((unsigned)vk_to_int32(num(a, "mode")) & 07777);
	}
	if (present(a, "atime")) {
		set->has_atime = 1;
		set->atime = num(a, "atime");
	}
	if (present(a, "mtime")) {
		set->has_mtime = 1;
		set->mtime = num(a, "mtime");
	}
}

typedef struct Reply {
	VkBuf out;
	int bytes;
} Reply;

static int json_attr(Reply *r, int value, const VibeAttr *attr) {
	if (value < 0) return value;
	vk_attr_json(&r->out, attr);
	r->bytes = 1;
	return 0;
}

static int json_text(Reply *r, const char *text) {
	vk_buf_puts(&r->out, text);
	r->bytes = 1;
	return 0;
}

static void put_f64(VkBuf *b, double v) {
	unsigned char le[8];
	uint64_t bits;
	int i;
	memcpy(&bits, &v, 8);
	for (i = 0; i < 8; i++) le[i] = (unsigned char)(bits >> (8 * i));
	vk_buf_put(b, le, 8);
}

typedef struct DirOut {
	VkBuf *b;
	int first;
} DirOut;

static int dir_entry(void *user, const char *name, const VibeAttr *attr) {
	DirOut *d = user;
	if (!d->first) vk_buf_putc(d->b, ',');
	d->first = 0;
	vk_buf_putc(d->b, '[');
	vk_buf_jstr(d->b, name);
	vk_buf_putc(d->b, ',');
	vk_attr_json(d->b, attr);
	vk_buf_putc(d->b, ']');
	return 0;
}

static int run(int pid, int op, int a, int b, const Args *args, Reply *r) {
	VibeAttr attr;
	VkSet set;
	int value;
	switch (op) {
	case VK_OP_LOOKUP: {
		VkJson *name = arg(args, "name");
		char *text;
		if (name && name->type == VK_JSTR && (strcmp(name->str, ".") == 0 || strcmp(name->str, "..") == 0))
			return json_attr(r, vk_vfs_lookup(ino_arg(args, "dir"), name->str, &attr), &attr);
		text = name_arg(args, "name");
		value = vk_vfs_lookup(ino_arg(args, "dir"), text, &attr);
		free(text);
		return json_attr(r, value, &attr);
	}
	case VK_OP_GETATTR: return json_attr(r, vk_vfs_getattr(ino_arg(args, "ino"), &attr), &attr);
	case VK_OP_SETATTR:
		set_from(args, &set);
		return json_attr(r, vk_vfs_setattr(ino_arg(args, "ino"), &set, &attr), &attr);
	case VK_OP_MKNOD:
	case VK_OP_SYMLINK: {
		char *name = name_arg(args, "name");
		if (op == VK_OP_MKNOD) {
			value = vk_vfs_mknod(ino_arg(args, "dir"), name, num(args, "mode"), &attr);
		} else {
			// a target with a NUL in it is refused as an empty one is (guestVfs.ts's symlink ())
			char *target = has_nul(args, "target") ? vk_strdup("") : str(args, "target");
			value = vk_vfs_symlink(ino_arg(args, "dir"), name, target, &attr);
			free(target);
		}
		free(name);
		return json_attr(r, value, &attr);
	}
	case VK_OP_READLINK: {
		char *target = 0;
		value = vk_vfs_readlink(ino_arg(args, "ino"), &target);
		if (value < 0) return value;
		vk_buf_puts(&r->out, "{\"target\":");
		vk_buf_jstr(&r->out, target);
		vk_buf_putc(&r->out, '}');
		r->bytes = 1;
		free(target);
		return 0;
	}
	case VK_OP_UNLINK:
	case VK_OP_RMDIR: {
		char *name = name_arg(args, "name");
		value = op == VK_OP_UNLINK ? vk_vfs_unlink(ino_arg(args, "dir"), name) : vk_vfs_rmdir(ino_arg(args, "dir"), name);
		free(name);
		return value < 0 ? value : json_text(r, "{}");
	}
	case VK_OP_RENAME: {
		char *oname = name_arg(args, "oname");
		char *nname = name_arg(args, "nname");
		value = vk_vfs_rename(ino_arg(args, "odir"), oname, ino_arg(args, "ndir"), nname, num(args,"noReplace")==1);
		free(oname);
		free(nname);
		return value < 0 ? value : json_text(r, "{}");
	}
	case VK_OP_READDIR: {
		VkBuf body = {0};
		DirOut d;
		d.b = &body;
		d.first = 1;
		value = vk_vfs_readdir(ino_arg(args, "ino"), dir_entry, &d);
		if (value < 0) {
			vk_buf_free(&body);
			return value;
		}
		vk_buf_puts(&r->out, "{\"entries\":[");
		vk_buf_put(&r->out, body.p, body.n);
		vk_buf_puts(&r->out, "],\"g\":");
		vk_buf_num(&r->out, vk_vfs_gen());
		vk_buf_putc(&r->out, '}');
		vk_buf_free(&body);
		r->bytes = 1;
		return 0;
	}
	case VK_OP_OPEN: return vk_vfs_open(pid, ino_arg(args, "ino"), b);
	case VK_OP_CLOSE: vk_vfs_close(pid, a); return 0;
	case VK_OP_READ: {
		unsigned char *data = 0;
		double start = 0;
		double pos = present(args, "pos") ? num(args, "pos") : -1;
		value = vk_vfs_read(pid, a, b, pos, &data, &start);
		if (value >= 0) {
			put_f64(&r->out, start);
			vk_buf_put(&r->out, data, (size_t)value);
			r->bytes = 1;
		}
		free(data);
		return value;
	}
	case VK_OP_WRITE: {
		double start = 0;
		double pos = present(args, "pos") ? num(args, "pos") : -1;
		value = vk_vfs_write(pid, a, args->data, args->n, pos, &start);
		if (value >= 0) {
			put_f64(&r->out, start);
			r->bytes = 1;
		}
		return value;
	}
	case VK_OP_SEEK: {
		double pos = 0;
		value = vk_vfs_seek(pid, a, num(args, "offset"), num(args, "whence"), &pos);
		if (value < 0) return value;
		vk_buf_puts(&r->out, "{\"pos\":");
		vk_buf_num(&r->out, pos);
		vk_buf_putc(&r->out, '}');
		r->bytes = 1;
		return 0;
	}
	case VK_OP_FSYNC: return vk_vfs_fsync(pid,a);
	case VK_OP_FALLOCATE: return vk_vfs_fallocate(pid,a,num(args,"mode"),num(args,"offset"),num(args,"length"));
	case VK_OP_HSTAT: return json_attr(r, vk_vfs_hstat(pid, a, &attr), &attr);
	case VK_OP_HSETATTR:
		set_from(args, &set);
		return json_attr(r, vk_vfs_hsetattr(pid, a, &set, &attr), &attr);
	case VK_OP_ADOPT: {
		char *path = 0;
		const char *root = 0;
		int flags = 0;
		double pos = 0;
		value = vk_vfs_adopt(pid, a, &attr, &path, &flags, &pos, &root);
		if (value < 0) return value;
		vk_buf_puts(&r->out, "{\"attr\":");
		vk_attr_json(&r->out, &attr);
		vk_buf_puts(&r->out, ",\"path\":");
		vk_buf_jstr(&r->out, path);
		vk_buf_puts(&r->out, ",\"flags\":");
		vk_buf_num(&r->out, flags);
		vk_buf_puts(&r->out, ",\"pos\":");
		vk_buf_num(&r->out, pos);
		vk_buf_puts(&r->out, ",\"root\":");
		vk_buf_jstr(&r->out, root);
		vk_buf_putc(&r->out, '}');
		r->bytes = 1;
		free(path);
		return 0;
	}
	default: return -VIBE_EINVAL;
	}
}

VIBE_EXPORT int vibe_kfs_request(int pid, int op, int a, int b, const unsigned char *payload, int payload_len,
	unsigned char **reply, int *reply_len) {
	Args args = {0, 0, 0};
	Reply r;
	int value;
	memset(&r, 0, sizeof r);
	*reply = 0;
	*reply_len = 0;
	if (payload && payload_len >= 4) {
		uint32_t n = (uint32_t)payload[0] | (uint32_t)payload[1] << 8 | (uint32_t)payload[2] << 16 | (uint32_t)payload[3] << 24;
		if (n > (uint32_t)payload_len - 4) n = (uint32_t)payload_len - 4;
		if (n > 0) {
			args.json = vk_json_parse((const char *)payload + 4, n);
			// JSON.parse throws: nothing the protocol can name
			if (!args.json) return -VIBE_EIO;
			if (args.json->type != VK_JOBJ) {
				vk_json_free(args.json);
				args.json = 0;
			}
		}
		args.data = payload + 4 + n;
		args.n = (size_t)payload_len - 4 - n;
	}
	value = run(pid, op, a, b, &args, &r);
	vk_json_free(args.json);
	if (value < 0 || !r.bytes) {
		vk_buf_free(&r.out);
		return value;
	}
	*reply = r.out.p;
	*reply_len = (int)r.out.n;
	return value;
}

VIBE_EXPORT int vibe_kfs_hold(int h, int pid) { return vk_vfs_hold(h, pid); }
VIBE_EXPORT void vibe_kfs_release_all(int pid) { vk_vfs_release_all(pid); }
VIBE_EXPORT unsigned vibe_kfs_gen(void) { return vk_vfs_gen(); }
VIBE_EXPORT unsigned vibe_kfs_reloads(void) { return vk_vfs_reloads(); }
VIBE_EXPORT int vibe_kfs_flush_path(const char *path) { return vk_vfs_flush_path(path); }
VIBE_EXPORT void vibe_kfs_outside(int type, const char *path, const char *previous) {
	vk_vfs_outside(type, path, previous && *previous ? previous : 0);
}
VIBE_EXPORT unsigned vibe_kfs_home_ino(void) { return vk_vfs_home_ino(); }
VIBE_EXPORT unsigned vibe_kfs_tmp_ino(void) { return vk_vfs_tmp_ino(); }
