// The path API: a client of the inode protocol, as vibeos-kfd.js and
// Emscripten's FS are clients of src/dom/nativeFs.ts. Every call goes
// through vibe_kfs_request () with the payload a native process would send,
// so the path API and native processes see one server.
//
// The tree the client shows:
//
//   /            synthetic, ino 1: bin, home, tmp
//   /home        synthetic, ino 2: user
//   /home/user   the server's home mount
//   /tmp         the server's /tmp mount
//   /bin         synthetic, ino 3, read only: the names vibe_fs_bin_add () gave
//
// Paths are absolute and normalized by text ('..' of a path, not of where a
// link led), as Emscripten's FS does. A symbolic link is followed by
// reading its target from LOOKUP's reply and walking again; 40 hops is
// ELOOP. conformance/client.mjs is this file in JS, line for line, so the
// conformance test can drive the JS server the same way.

#include "vk.h"

#include <stdlib.h>
#include <string.h>

#define CLIENT_PID 1
#define MAX_FDS 1024
#define MAX_HOPS 40
#define BIN_INO_BASE 0x7f000000u

enum { N_ROOT, N_HOME, N_BIN, N_BINFILE, N_REAL };

typedef struct Node {
	int kind;
	VibeAttr attr;
	// the text path the walk reached it by
	char *path;
} Node;

typedef struct Fd {
	int used;
	// 1: a server handle (h); 0: a directory, or a synthetic node
	int real;
	int dir;
	int h;
	unsigned ino;
	int flags;
	double pos;
	char *path;
} Fd;

static Fd fds[MAX_FDS];
static VkStrs bins;
static int mounted;
static int ready;

static void node_free(Node *n) {
	free(n->path);
	n->path = 0;
}

static void synth(Node *n, int kind, unsigned ino, unsigned mode, const char *path) {
	memset(&n->attr, 0, sizeof n->attr);
	n->kind = kind;
	n->attr.ino = ino;
	n->attr.mode = mode;
	n->attr.nlink = (mode & VIBE_S_IFMT) == VIBE_S_IFDIR ? 2 : 1;
	n->attr.size = (mode & VIBE_S_IFMT) == VIBE_S_IFDIR ? 4096 : 0;
	n->path = vk_strdup(path);
}

static int is_dir(const Node *n) { return (n->attr.mode & VIBE_S_IFMT) == VIBE_S_IFDIR; }
static int is_link(const Node *n) { return (n->attr.mode & VIBE_S_IFMT) == VIBE_S_IFLNK; }

// ---- requests

typedef struct Res {
	int value;
	unsigned char *bytes;
	int n;
	VkJson *json;
} Res;

static void res_free(Res *r) {
	vibe_free(r->bytes);
	vk_json_free(r->json);
	memset(r, 0, sizeof *r);
}

static int send(int op, int a, int b, const VkBuf *json, const void *data, size_t n, Res *r) {
	VkBuf payload = {0};
	unsigned char len[4];
	size_t jn = json ? json->n : 0;
	len[0] = (unsigned char)jn;
	len[1] = (unsigned char)(jn >> 8);
	len[2] = (unsigned char)(jn >> 16);
	len[3] = (unsigned char)(jn >> 24);
	vk_buf_put(&payload, len, 4);
	if (jn) vk_buf_put(&payload, json->p, jn);
	if (n) vk_buf_put(&payload, data, n);
	memset(r, 0, sizeof *r);
	r->value = vibe_kfs_request(CLIENT_PID, op, a, b, payload.p, (int)payload.n, &r->bytes, &r->n);
	vk_buf_free(&payload);
	return r->value;
}

static int send_json(int op, int a, int b, const VkBuf *json, Res *r) {
	int v = send(op, a, b, json, 0, 0, r);
	if (v < 0) return v;
	if (r->bytes && r->n > 0) {
		r->json = vk_json_parse((const char *)r->bytes, (size_t)r->n);
		if (!r->json) return -VIBE_EIO;
	}
	return v;
}

static double jnum(VkJson *obj, const char *key) {
	VkJson *v = vk_json_get(obj, key);
	return v && v->type == VK_JNUM ? v->num : 0;
}

static void attr_from(VkJson *j, VibeAttr *a) {
	VkJson *t;
	memset(a, 0, sizeof *a);
	a->ino = (unsigned)jnum(j, "ino");
	a->mode = (unsigned)jnum(j, "mode");
	a->nlink = (unsigned)jnum(j, "nlink");
	a->uid = (unsigned)jnum(j, "uid");
	a->gid = (unsigned)jnum(j, "gid");
	a->size = (uint64_t)jnum(j, "size");
	a->atime = jnum(j, "atime");
	a->mtime = jnum(j, "mtime");
	a->ctime = jnum(j, "ctime");
	a->gen = (unsigned)jnum(j, "g");
	t = vk_json_get(j, "target");
	if (t && t->type == VK_JSTR) {
		a->has_target = 1;
		strncpy(a->target, t->str, VIBE_TARGET_MAX);
	}
}

static void arg_num(VkBuf *b, const char *key, double v) {
	vk_buf_putc(b, b->n ? ',' : '{');
	vk_buf_jstr(b, key);
	vk_buf_putc(b, ':');
	vk_buf_num(b, v);
}

static void arg_str(VkBuf *b, const char *key, const char *v) {
	vk_buf_putc(b, b->n ? ',' : '{');
	vk_buf_jstr(b, key);
	vk_buf_putc(b, ':');
	vk_buf_jstr(b, v);
}

static void args_end(VkBuf *b) {
	if (!b->n) vk_buf_putc(b, '{');
	vk_buf_putc(b, '}');
}

static int attr_op(int op, VkBuf *args, VibeAttr *out) {
	Res r;
	int v;
	args_end(args);
	v = send_json(op, 0, 0, args, &r);
	vk_buf_free(args);
	if (v >= 0) attr_from(r.json, out);
	res_free(&r);
	return v;
}

static int getattr(unsigned ino, VibeAttr *out) {
	VkBuf a = {0};
	arg_num(&a, "ino", ino);
	return attr_op(VK_OP_GETATTR, &a, out);
}

static int lookup(unsigned dir, const char *name, VibeAttr *out) {
	VkBuf a = {0};
	arg_num(&a, "dir", dir);
	arg_str(&a, "name", name);
	return attr_op(VK_OP_LOOKUP, &a, out);
}

// ---- the walk

static void lazy_start(void) {
	if (ready) return;
	ready = 1;
	vk_vfs_reset();
}

// absolute, normalized by text
static int norm_path(const char *path, char **out) {
	if (!path || path[0] != '/') return -VIBE_EINVAL;
	*out = vk_norm(path);
	return 0;
}

static long bin_index(const char *name) {
	size_t i;
	for (i = 0; i < bins.n; i++)
		if (strcmp(bins.v[i], name) == 0) return (long)i;
	return -1;
}

// one step from DIR to NAME
static int step(const Node *dir, const char *name, Node *out) {
	char *path = vk_join(dir->path, name);
	int r = 0;
	memset(out, 0, sizeof *out);
	switch (dir->kind) {
	case N_ROOT:
		if (strcmp(name, "home") == 0) synth(out, N_HOME, 2, VIBE_S_IFDIR | 0755, path);
		else if (strcmp(name, "bin") == 0) synth(out, N_BIN, 3, VIBE_S_IFDIR | 0555, path);
		else if (strcmp(name, "tmp") == 0) {
			out->kind = N_REAL;
			out->path = vk_strdup(path);
			r = getattr(vk_vfs_tmp_ino(), &out->attr);
		} else r = -VIBE_ENOENT;
		break;
	case N_HOME:
		if (strcmp(name, VIBE_USER) == 0) {
			out->kind = N_REAL;
			out->path = vk_strdup(path);
			r = getattr(vk_vfs_home_ino(), &out->attr);
		} else r = -VIBE_ENOENT;
		break;
	case N_BIN: {
		long i = bin_index(name);
		if (i < 0) r = -VIBE_ENOENT;
		else synth(out, N_BINFILE, BIN_INO_BASE + (unsigned)i, VIBE_S_IFREG | 0755, path);
		break;
	}
	case N_REAL:
		out->kind = N_REAL;
		out->path = vk_strdup(path);
		r = lookup(dir->attr.ino, name, &out->attr);
		break;
	default: r = -VIBE_ENOTDIR;
	}
	free(path);
	if (r < 0) node_free(out);
	return r;
}

// Walks PATH (normalized). follow: the last component's link is followed too.
static int walk(const char *path, int follow, Node *out) {
	char *pending = vk_strdup(path);
	int hops = 0;
	for (;;) {
		Node cur;
		const char *p = pending + 1;
		int r = 0;
		int again = 0;
		synth(&cur, N_ROOT, 1, VIBE_S_IFDIR | 0755, "/");
		while (*p) {
			const char *start = p;
			const char *slash = strchr(p, '/');
			char *name = slash ? vk_strndup(p, (size_t)(slash - p)) : vk_strdup(p);
			int last = !slash;
			Node next;
			p = slash ? slash + 1 : p + strlen(p);
			(void)start;
			if (!is_dir(&cur)) {
				free(name);
				r = -VIBE_ENOTDIR;
				break;
			}
			r = step(&cur, name, &next);
			free(name);
			if (r < 0) break;
			if (is_link(&next) && (!last || follow)) {
				char *dir = vk_parent(next.path);
				char *base = next.attr.target[0] == '/' ? vk_strdup(next.attr.target) : vk_join(dir, next.attr.target);
				char *joined = *p ? vk_join(base, p) : vk_strdup(base);
				free(dir);
				free(base);
				node_free(&next);
				if (++hops > MAX_HOPS) {
					free(joined);
					r = -VIBE_ELOOP;
					break;
				}
				free(pending);
				pending = vk_norm(joined);
				free(joined);
				again = 1;
				break;
			}
			node_free(&cur);
			cur = next;
		}
		if (again) {
			node_free(&cur);
			continue;
		}
		free(pending);
		if (r < 0) {
			node_free(&cur);
			return r;
		}
		*out = cur;
		return 0;
	}
}

// the directory an entry is made or removed in, and the entry's name
static int walk_parent(const char *path, Node *dir, char **name) {
	char *n;
	char *parent;
	int r = norm_path(path, &n);
	if (r < 0) return r;
	if (strcmp(n, "/") == 0) {
		free(n);
		return -VIBE_EBUSY;
	}
	parent = vk_parent(n);
	r = walk(parent, 1, dir);
	free(parent);
	if (r == 0 && !is_dir(dir)) {
		node_free(dir);
		r = -VIBE_ENOTDIR;
	}
	if (r == 0) *name = vk_strdup(vk_base(n));
	free(n);
	return r;
}

static int walk_path(const char *path, int follow, Node *out) {
	char *n;
	int r = norm_path(path, &n);
	if (r < 0) return r;
	r = walk(n, follow, out);
	free(n);
	return r;
}

// what a synthetic directory answers to a new entry
static int synth_refuses(const Node *dir) { return dir->kind == N_BIN ? -VIBE_EROFS : -VIBE_EACCES; }

// ---- fds

static int fd_new(int real, int dir, int h, unsigned ino, int flags, const char *path) {
	int i;
	for (i = 3; i < MAX_FDS; i++) {
		if (fds[i].used) continue;
		fds[i].used = 1;
		fds[i].real = real;
		fds[i].dir = dir;
		fds[i].h = h;
		fds[i].ino = ino;
		fds[i].flags = flags;
		fds[i].pos = 0;
		fds[i].path = vk_strdup(path);
		return i;
	}
	return -VIBE_EINVAL;
}

static Fd *fd_get(int fd) {
	if (fd < 0 || fd >= MAX_FDS || !fds[fd].used) return 0;
	return &fds[fd];
}

static void fd_drop(Fd *f) {
	free(f->path);
	memset(f, 0, sizeof *f);
}

void vk_path_reset(void) {
	int i;
	for (i = 0; i < MAX_FDS; i++)
		if (fds[i].used) fd_drop(&fds[i]);
}

// ---- mounting

VIBE_EXPORT int vibe_fs_mount(const char *root, const char *lock) {
	int r;
	if (mounted) vibe_fs_unmount();
	r = vk_gfs_mount(root ? root : "", lock ? lock : "vibeos-guest-fs");
	vk_path_reset();
	vk_vfs_reset();
	ready = 1;
	if (r < 0) {
		vk_gfs_unmount();
		return r;
	}
	mounted = 1;
	return 0;
}

VIBE_EXPORT void vibe_fs_unmount(void) {
	if (ready) vk_vfs_flush();
	vk_path_reset();
	vk_vfs_reset();
	vk_gfs_unmount();
	mounted = 0;
}

VIBE_EXPORT int vibe_fs_flush(void) {
	lazy_start();
	return vk_vfs_flush();
}

VIBE_EXPORT int vibe_fs_dirty(void) { return ready && vk_vfs_dirty(); }

VIBE_EXPORT int vibe_fs_bin_add(const char *name) {
	if (!name || !name[0] || strchr(name, '/') || strlen(name) > 255 || strcmp(name, ".") == 0 || strcmp(name, "..") == 0)
		return -VIBE_EINVAL;
	if (bin_index(name) >= 0) return -VIBE_EEXIST;
	vk_strs_push(&bins, name);
	return 0;
}

// ---- the path API

VIBE_EXPORT int vibe_fs_open(const char *path, int flags, unsigned mode) {
	Node node;
	int acc = flags & VIBE_O_ACCMODE;
	int created = 0;
	int r;
	lazy_start();
	if (flags & VIBE_O_CREAT) {
		Node dir;
		char *name;
		r = walk_parent(path, &dir, &name);
		if (r == -VIBE_EBUSY) r = -VIBE_EISDIR;
		if (r < 0) return r;
		r = step(&dir, name, &node);
		if (r == -VIBE_ENOENT && dir.kind == N_REAL) {
			VkBuf a = {0};
			arg_num(&a, "dir", dir.attr.ino);
			arg_str(&a, "name", name);
			arg_num(&a, "mode", VIBE_S_IFREG | (mode & 07777));
			memset(&node, 0, sizeof node);
			node.kind = N_REAL;
			node.path = vk_join(dir.path, name);
			r = attr_op(VK_OP_MKNOD, &a, &node.attr);
			if (r < 0) node_free(&node);
			created = r == 0;
		} else if (r == -VIBE_ENOENT) {
			r = synth_refuses(&dir);
		} else if (r == 0 && (flags & VIBE_O_EXCL)) {
			node_free(&node);
			r = -VIBE_EEXIST;
		} else if (r == 0 && is_link(&node) && !(flags & VIBE_O_NOFOLLOW)) {
			node_free(&node);
			r = walk_path(path, 1, &node);
		}
		node_free(&dir);
		free(name);
		if (r < 0) return r;
	} else {
		r = walk_path(path, !(flags & VIBE_O_NOFOLLOW), &node);
		if (r < 0) return r;
	}
	if (is_link(&node)) r = -VIBE_ELOOP;
	else if ((flags & VIBE_O_DIRECTORY) && !is_dir(&node)) r = -VIBE_ENOTDIR;
	else if (is_dir(&node) && (acc != VIBE_O_RDONLY || (flags & (VIBE_O_TRUNC | VIBE_O_CREAT)))) r = -VIBE_EISDIR;
	else if (node.kind == N_BINFILE && (acc != VIBE_O_RDONLY || (flags & VIBE_O_TRUNC))) r = -VIBE_EROFS;
	if (r == 0 && (is_dir(&node) || node.kind != N_REAL)) {
		r = fd_new(0, is_dir(&node), 0, node.attr.ino, flags, node.path);
		node_free(&node);
		return r;
	}
	if (r == 0 && (flags & VIBE_O_TRUNC) && acc != VIBE_O_RDONLY && !created) {
		VkBuf a = {0};
		VibeAttr ignored;
		arg_num(&a, "ino", node.attr.ino);
		arg_num(&a, "size", 0);
		r = attr_op(VK_OP_SETATTR, &a, &ignored);
	}
	if (r == 0) {
		VkBuf a = {0};
		Res res;
		arg_num(&a, "ino", node.attr.ino);
		args_end(&a);
		r = send(VK_OP_OPEN, 0, flags, &a, 0, 0, &res);
		vk_buf_free(&a);
		res_free(&res);
		if (r > 0) {
			int h = r;
			r = fd_new(1, 0, h, node.attr.ino, flags, node.path);
			if (r < 0) {
				Res c;
				send(VK_OP_CLOSE, h, 0, 0, 0, 0, &c);
				res_free(&c);
			}
		}
	}
	node_free(&node);
	return r;
}

VIBE_EXPORT int vibe_fs_close(int fd) {
	Fd *f = fd_get(fd);
	if (!f) return -VIBE_EBADF;
	if (f->real) {
		Res r;
		send(VK_OP_CLOSE, f->h, 0, 0, 0, 0, &r);
		res_free(&r);
	}
	fd_drop(f);
	return 0;
}

static int read_at(int fd, void *buf, int n, int has_pos, double pos) {
	Fd *f = fd_get(fd);
	VkBuf a = {0};
	Res r;
	int v;
	if (!f || (f->flags & VIBE_O_ACCMODE) == VIBE_O_WRONLY) return -VIBE_EBADF;
	if (f->dir) return -VIBE_EISDIR;
	if (n < 0) return -VIBE_EINVAL;
	if (!f->real) return 0;
	if (has_pos) arg_num(&a, "pos", pos);
	if (has_pos) args_end(&a);
	v = send(VK_OP_READ, f->h, n, has_pos ? &a : 0, 0, 0, &r);
	vk_buf_free(&a);
	if (v >= 0) {
		if (v > n || r.n < 8 + v) v = -VIBE_EIO;
		else if (v) memcpy(buf, r.bytes + 8, (size_t)v);
	}
	res_free(&r);
	return v;
}

static int write_at(int fd, const void *buf, int n, int has_pos, double pos) {
	Fd *f = fd_get(fd);
	VkBuf a = {0};
	Res r;
	int v;
	if (!f || (f->flags & VIBE_O_ACCMODE) == VIBE_O_RDONLY) return -VIBE_EBADF;
	if (f->dir) return -VIBE_EISDIR;
	if (n < 0) return -VIBE_EINVAL;
	if (!f->real) return -VIBE_EROFS;
	if (n == 0) return 0;
	if (has_pos) arg_num(&a, "pos", pos);
	if (has_pos) args_end(&a);
	v = send(VK_OP_WRITE, f->h, 0, has_pos ? &a : 0, buf, (size_t)n, &r);
	vk_buf_free(&a);
	res_free(&r);
	return v;
}

VIBE_EXPORT int vibe_fs_read(int fd, void *buf, int n) { return read_at(fd, buf, n, 0, 0); }
VIBE_EXPORT int vibe_fs_write(int fd, const void *buf, int n) { return write_at(fd, buf, n, 0, 0); }

VIBE_EXPORT int vibe_fs_pread(int fd, void *buf, int n, int64_t offset) {
	if (fd_get(fd) && offset < 0) return -VIBE_EINVAL;
	return read_at(fd, buf, n, 1, (double)offset);
}

VIBE_EXPORT int vibe_fs_pwrite(int fd, const void *buf, int n, int64_t offset) {
	if (fd_get(fd) && offset < 0) return -VIBE_EINVAL;
	return write_at(fd, buf, n, 1, (double)offset);
}

VIBE_EXPORT int64_t vibe_fs_lseek(int fd, int64_t offset, int whence) {
	Fd *f = fd_get(fd);
	VkBuf a = {0};
	Res r;
	int v;
	int64_t pos;
	if (!f) return -VIBE_EBADF;
	if (!f->real) {
		double base = whence == 0 ? 0 : whence == 1 ? f->pos : -1;
		if (base < 0 || base + (double)offset < 0) return -VIBE_EINVAL;
		f->pos = base + (double)offset;
		return (int64_t)f->pos;
	}
	arg_num(&a, "offset", (double)offset);
	arg_num(&a, "whence", whence);
	args_end(&a);
	v = send_json(VK_OP_SEEK, f->h, 0, &a, &r);
	vk_buf_free(&a);
	pos = v < 0 ? v : (int64_t)jnum(r.json, "pos");
	res_free(&r);
	return pos;
}

VIBE_EXPORT int vibe_fs_ftruncate(int fd, int64_t length) {
	Fd *f = fd_get(fd);
	VkBuf a = {0};
	VibeAttr ignored;
	Res r;
	int v;
	if (!f) return -VIBE_EBADF;
	if ((f->flags & VIBE_O_ACCMODE) == VIBE_O_RDONLY || !f->real || length < 0) return -VIBE_EINVAL;
	arg_num(&a, "size", (double)length);
	args_end(&a);
	v = send_json(VK_OP_HSETATTR, f->h, 0, &a, &r);
	vk_buf_free(&a);
	if (v >= 0) attr_from(r.json, &ignored);
	res_free(&r);
	return v;
}

VIBE_EXPORT int vibe_fs_truncate(const char *path, int64_t length) {
	Node node;
	VibeAttr ignored;
	VkBuf a = {0};
	int r;
	lazy_start();
	if (length < 0) return -VIBE_EINVAL;
	r = walk_path(path, 1, &node);
	if (r < 0) return r;
	if (is_dir(&node)) r = -VIBE_EISDIR;
	else if (node.kind != N_REAL) r = -VIBE_EROFS;
	if (r == 0) {
		arg_num(&a, "ino", node.attr.ino);
		arg_num(&a, "size", (double)length);
		r = attr_op(VK_OP_SETATTR, &a, &ignored);
	}
	node_free(&node);
	return r;
}

static int stat_path(const char *path, int follow, VibeAttr *out) {
	Node node;
	int r;
	lazy_start();
	r = walk_path(path, follow, &node);
	if (r < 0) return r;
	*out = node.attr;
	node_free(&node);
	return 0;
}

VIBE_EXPORT int vibe_fs_stat_mount(const char *path, int follow, VibeAttr *out) {
	Node node;
	int id, r;
	lazy_start();
	r = walk_path(path, follow, &node);
	if (r < 0) return r;
	id = vk_under(node.path, VIBE_HOME) ? 1 : vk_under(node.path, VIBE_TMP) ? 2 : 0;
	*out = node.attr;
	node_free(&node);
	return id;
}

VIBE_EXPORT int vibe_fs_stat(const char *path, VibeAttr *out) { return stat_path(path, 1, out); }
VIBE_EXPORT int vibe_fs_lstat(const char *path, VibeAttr *out) { return stat_path(path, 0, out); }

VIBE_EXPORT int vibe_fs_fstat(int fd, VibeAttr *out) {
	Fd *f = fd_get(fd);
	if (!f) return -VIBE_EBADF;
	if (f->real) {
		Res r;
		int v = send_json(VK_OP_HSTAT, f->h, 0, 0, &r);
		if (v >= 0) attr_from(r.json, out);
		res_free(&r);
		return v;
	}
	{
		Node node;
		int r = walk_path(f->path, 1, &node);
		if (r < 0) return r;
		*out = node.attr;
		node_free(&node);
		return 0;
	}
}

// MKNOD or SYMLINK of a new entry at PATH
static int make(const char *path, int op, unsigned mode, const char *target) {
	Node dir, existing;
	char *name;
	VibeAttr ignored;
	VkBuf a = {0};
	int r;
	lazy_start();
	r = walk_parent(path, &dir, &name);
	if (r == -VIBE_EBUSY) return -VIBE_EEXIST;
	if (r < 0) return r;
	if (dir.kind != N_REAL) {
		r = step(&dir, name, &existing);
		if (r == 0) {
			node_free(&existing);
			r = -VIBE_EEXIST;
		} else if (r == -VIBE_ENOENT) {
			r = synth_refuses(&dir);
		}
	} else {
		arg_num(&a, "dir", dir.attr.ino);
		arg_str(&a, "name", name);
		if (op == VK_OP_MKNOD) arg_num(&a, "mode", mode);
		else arg_str(&a, "target", target);
		r = attr_op(op, &a, &ignored);
	}
	node_free(&dir);
	free(name);
	return r;
}

VIBE_EXPORT int vibe_fs_mkdir(const char *path, unsigned mode) { return make(path, VK_OP_MKNOD, VIBE_S_IFDIR | (mode & 07777), 0); }

VIBE_EXPORT int vibe_fs_symlink(const char *target, const char *path) {
	if (!target) return -VIBE_EINVAL;
	return make(path, VK_OP_SYMLINK, 0, target);
}

// UNLINK or RMDIR
static int remove_entry(const char *path, int op) {
	Node dir, existing;
	char *name;
	VkBuf a = {0};
	Res res;
	int r;
	lazy_start();
	r = walk_parent(path, &dir, &name);
	if (r < 0) return op == VK_OP_UNLINK && r == -VIBE_EBUSY ? -VIBE_EISDIR : r;
	if (dir.kind != N_REAL) {
		r = step(&dir, name, &existing);
		if (r == 0) {
			if (op == VK_OP_UNLINK) r = is_dir(&existing) ? -VIBE_EISDIR : -VIBE_EROFS;
			else r = is_dir(&existing) ? -VIBE_EBUSY : -VIBE_ENOTDIR;
			node_free(&existing);
		}
	} else {
		arg_num(&a, "dir", dir.attr.ino);
		arg_str(&a, "name", name);
		args_end(&a);
		r = send_json(op, 0, 0, &a, &res);
		vk_buf_free(&a);
		res_free(&res);
	}
	node_free(&dir);
	free(name);
	return r;
}

VIBE_EXPORT int vibe_fs_unlink(const char *path) { return remove_entry(path, VK_OP_UNLINK); }
VIBE_EXPORT int vibe_fs_rmdir(const char *path) { return remove_entry(path, VK_OP_RMDIR); }

static int rename_path(const char *from, const char *to, int no_replace) {
	Node odir, ndir;
	char *oname = 0, *nname = 0;
	VkBuf a = {0};
	Res res;
	int r;
	lazy_start();
	r = walk_parent(from, &odir, &oname);
	if (r < 0) return r;
	r = walk_parent(to, &ndir, &nname);
	if (r < 0) {
		node_free(&odir);
		free(oname);
		return r;
	}
	if (odir.kind != N_REAL) {
		Node existing;
		r = step(&odir, oname, &existing);
		if (r == 0) {
			node_free(&existing);
			r = -VIBE_EBUSY;
		}
	} else if (ndir.kind != N_REAL) {
		r = -VIBE_EXDEV;
	} else {
		arg_num(&a, "odir", odir.attr.ino);
		arg_str(&a, "oname", oname);
		arg_num(&a, "ndir", ndir.attr.ino);
		arg_str(&a, "nname", nname);
		arg_num(&a,"noReplace",no_replace);
		args_end(&a);
		r = send_json(VK_OP_RENAME, 0, 0, &a, &res);
		vk_buf_free(&a);
		res_free(&res);
	}
	node_free(&odir);
	node_free(&ndir);
	free(oname);
	free(nname);
	return r;
}

VIBE_EXPORT int vibe_fs_rename(const char *from,const char *to) {return rename_path(from,to,0);}
VIBE_EXPORT int vibe_fs_rename_noreplace(const char *from,const char *to) {return rename_path(from,to,1);}

VIBE_EXPORT int vibe_fs_readlink(const char *path, char *buf, int cap) {
	Node node;
	VkBuf a = {0};
	Res res;
	int r;
	lazy_start();
	r = walk_path(path, 0, &node);
	if (r < 0) return r;
	if (!is_link(&node)) {
		node_free(&node);
		return -VIBE_EINVAL;
	}
	arg_num(&a, "ino", node.attr.ino);
	args_end(&a);
	r = send_json(VK_OP_READLINK, 0, 0, &a, &res);
	vk_buf_free(&a);
	if (r >= 0) {
		VkJson *t = vk_json_get(res.json, "target");
		const char *text = t && t->type == VK_JSTR ? t->str : "";
		size_t n = strlen(text);
		if (cap > 0) {
			size_t keep = n < (size_t)cap - 1 ? n : (size_t)cap - 1;
			memcpy(buf, text, keep);
			buf[keep] = 0;
		}
		r = (int)n;
	}
	res_free(&res);
	node_free(&node);
	return r;
}

VIBE_EXPORT int vibe_fs_chmod(const char *path, unsigned mode) {
	Node node;
	VibeAttr ignored;
	VkBuf a = {0};
	int r;
	lazy_start();
	r = walk_path(path, 1, &node);
	if (r < 0) return r;
	if (node.kind != N_REAL) r = node.kind == N_BIN || node.kind == N_BINFILE ? -VIBE_EROFS : -VIBE_EPERM;
	if (r == 0) {
		arg_num(&a, "ino", node.attr.ino);
		arg_num(&a, "mode", mode & 07777);
		r = attr_op(VK_OP_SETATTR, &a, &ignored);
	}
	node_free(&node);
	return r;
}

static void put_name(char *buf, int cap, int *used, const char *name) {
	int n = (int)strlen(name) + 1;
	if (*used + n <= cap) memcpy(buf + *used, name, (size_t)n);
	*used += n;
}

VIBE_EXPORT int vibe_fs_readdir(const char *path, char *buf, int cap, int *used) {
	Node node;
	int count = 0;
	int r;
	lazy_start();
	*used = 0;
	r = walk_path(path, 1, &node);
	if (r < 0) return r;
	if (!is_dir(&node)) {
		node_free(&node);
		return -VIBE_ENOTDIR;
	}
	if (node.kind == N_ROOT) {
		put_name(buf, cap, used, "bin");
		put_name(buf, cap, used, "home");
		put_name(buf, cap, used, "tmp");
		count = 3;
	} else if (node.kind == N_HOME) {
		put_name(buf, cap, used, VIBE_USER);
		count = 1;
	} else if (node.kind == N_BIN) {
		size_t i;
		for (i = 0; i < bins.n; i++) put_name(buf, cap, used, bins.v[i]);
		count = (int)bins.n;
	} else {
		VkBuf a = {0};
		Res res;
		arg_num(&a, "ino", node.attr.ino);
		args_end(&a);
		r = send_json(VK_OP_READDIR, 0, 0, &a, &res);
		vk_buf_free(&a);
		if (r >= 0) {
			VkJson *entries = vk_json_get(res.json, "entries");
			size_t i;
			for (i = 0; entries && entries->type == VK_JARR && i < entries->n; i++) {
				VkJson *e = &entries->kids[i];
				if (e->type != VK_JARR || e->n < 1 || e->kids[0].type != VK_JSTR) continue;
				put_name(buf, cap, used, e->kids[0].str);
				count++;
			}
		}
		res_free(&res);
		if (r < 0) count = r;
	}
	node_free(&node);
	return count;
}
