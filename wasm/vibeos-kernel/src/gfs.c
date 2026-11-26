// The persistent store, as src/dom/guestFs.ts keeps it: one store entry per
// file or directory, and every inode's mode, owner, times and symbolic link
// target in one journal, /.vibeos-inodes.json, published with a generation
// token in /.vibeos-inodes.gen. A symbolic link is a file holding its target
// whose journal entry carries the target. Every operation holds the store's
// lock (the Web Lock guestFs.ts takes) and reloads the journal when another
// context has published since.
//
// What this reads and writes is what guestFs.ts reads and writes, so the JS
// kernel and this one can share a store.

#include "vk.h"

#include <stdlib.h>
#include <string.h>

#define META_PATH "/.vibeos-inodes.json"
#define GEN_PATH "/.vibeos-inodes.gen"

static const char *const reserved[] = {
	".vibeos-inodes.json", ".vibeos-inodes.gen", ".dusk-metadata.json", ".TFS_STORE", ".vibeos-fs-tests"
};

enum {
	H_MODE = 1,
	H_UID = 2,
	H_GID = 4,
	H_MTIME = 8,
	H_ATIME = 16,
	H_CTIME = 32,
	H_BIRTH = 64,
	H_STAMP = 128,
	H_TARGET = 256
};

typedef struct Inode {
	char *path;
	unsigned has;
	unsigned mode;
	unsigned uid;
	unsigned gid;
	double mtime;
	double atime;
	double ctime;
	double birth;
	double stamp;
	char *target;
} Inode;

static Inode *inodes;
static size_t ninodes, capinodes;
static char *generation;
static double used_bytes;

static int is_reserved(const char *name) {
	size_t i;
	for (i = 0; i < sizeof reserved / sizeof reserved[0]; i++)
		if (strcmp(reserved[i], name) == 0) return 1;
	return 0;
}

static Inode *inode_get(const char *path) {
	size_t i;
	for (i = 0; i < ninodes; i++)
		if (strcmp(inodes[i].path, path) == 0) return &inodes[i];
	return 0;
}

static Inode *inode_put(const char *path) {
	Inode *in = inode_get(path);
	if (in) return in;
	if (ninodes == capinodes) {
		capinodes = capinodes ? capinodes * 2 : 32;
		inodes = vk_realloc(inodes, capinodes * sizeof *inodes);
	}
	in = &inodes[ninodes++];
	memset(in, 0, sizeof *in);
	in->path = vk_strdup(path);
	return in;
}

static void inode_free(Inode *in) {
	free(in->path);
	free(in->target);
}

static void inodes_clear(void) {
	while (ninodes) inode_free(&inodes[--ninodes]);
}

// dropInodes (): every record at or below path
static int drop_inodes(const char *path) {
	size_t i;
	int changed = 0;
	for (i = ninodes; i-- > 0;) {
		if (!vk_under(inodes[i].path, path)) continue;
		inode_free(&inodes[i]);
		memmove(&inodes[i], &inodes[i + 1], (ninodes - i - 1) * sizeof *inodes);
		ninodes--;
		changed = 1;
	}
	return changed;
}

static void touch_dir(const char *path) {
	double now = vk_now_ms();
	Inode *in = inode_get(path);
	if (!in) {
		in = inode_put(path);
		in->has |= H_BIRTH;
		in->birth = now;
	}
	in->has |= H_MTIME | H_CTIME;
	in->mtime = now;
	in->ctime = now;
	if (!(in->has & H_ATIME)) {
		in->has |= H_ATIME;
		in->atime = now;
	}
}

// ---- the journal

static int read_text(const char *path, char **text, size_t *n) {
	unsigned char *data = 0;
	int r = vk_drv_read(path, &data, n);
	*text = 0;
	if (r == -VIBE_ENOENT) return 0;
	if (r < 0) return r;
	*text = vk_realloc(data, *n + 1);
	(*text)[*n] = 0;
	return 0;
}

static unsigned num_or(VkJson *j, unsigned *has, unsigned bit) {
	if (!j || j->type != VK_JNUM) return 0;
	*has |= bit;
	return (unsigned)(long long)j->num;
}

static double time_or(VkJson *j, unsigned *has, unsigned bit) {
	if (!j || j->type != VK_JNUM) return 0;
	*has |= bit;
	return j->num;
}

static int refresh(void) {
	char *token = 0;
	char *text = 0;
	size_t tn = 0, n = 0;
	int r = read_text(GEN_PATH, &token, &tn);
	if (r < 0) return r;
	if (token && generation && strcmp(token, generation) == 0) {
		free(token);
		return 0;
	}
	r = read_text(META_PATH, &text, &n);
	if (r < 0) {
		free(token);
		return r;
	}
	inodes_clear();
	used_bytes = 0;
	if (text) {
		VkJson *root = vk_json_parse(text, n);
		VkJson *format = vk_json_get(root, "format");
		VkJson *entries = vk_json_get(root, "entries");
		VkJson *used = vk_json_get(root, "used");
		size_t i;
		free(text);
		if (!root || !format || format->type != VK_JNUM || format->num != 1 || !entries || entries->type != VK_JOBJ) {
			vk_json_free(root);
			free(token);
			return -VIBE_EIO;
		}
		for (i = 0; i < entries->n; i++) {
			VkJson *e = &entries->kids[i];
			VkJson *target;
			Inode *in;
			if (e->type != VK_JOBJ) continue;
			in = inode_put(entries->keys[i]);
			in->mode = num_or(vk_json_get(e, "mode"), &in->has, H_MODE);
			in->uid = num_or(vk_json_get(e, "uid"), &in->has, H_UID);
			in->gid = num_or(vk_json_get(e, "gid"), &in->has, H_GID);
			in->mtime = time_or(vk_json_get(e, "mtimeMs"), &in->has, H_MTIME);
			in->atime = time_or(vk_json_get(e, "atimeMs"), &in->has, H_ATIME);
			in->ctime = time_or(vk_json_get(e, "ctimeMs"), &in->has, H_CTIME);
			in->birth = time_or(vk_json_get(e, "birthtimeMs"), &in->has, H_BIRTH);
			in->stamp = time_or(vk_json_get(e, "stamp"), &in->has, H_STAMP);
			target = vk_json_get(e, "target");
			if (target && target->type == VK_JSTR) {
				in->has |= H_TARGET;
				in->target = vk_strdup(target->str);
			}
		}
		if (used && used->type == VK_JNUM) used_bytes = used->num;
		vk_json_free(root);
	}
	free(generation);
	generation = token;
	return 0;
}

static int cmp_inode(const void *a, const void *b) {
	return strcmp(((const Inode *)a)->path, ((const Inode *)b)->path);
}

static void put_field(VkBuf *b, int *first, const char *key) {
	if (!*first) vk_buf_putc(b, ',');
	*first = 0;
	vk_buf_jstr(b, key);
	vk_buf_putc(b, ':');
}

// the generation token first: a crash between the two writes makes other
// contexts reload, never keep a stale journal
static int publish(void) {
	char token[64];
	VkBuf b = {0};
	size_t i;
	int r;
	vk_drv_token(token, sizeof token);
	r = vk_drv_write(GEN_PATH, (const unsigned char *)token, strlen(token));
	if (r < 0) return r;
	if (ninodes > 1) qsort(inodes, ninodes, sizeof *inodes, cmp_inode);
	vk_buf_puts(&b, "{\"format\":1,\"used\":");
	vk_buf_num(&b, used_bytes);
	vk_buf_puts(&b, ",\"entries\":{");
	for (i = 0; i < ninodes; i++) {
		const Inode *in = &inodes[i];
		int first = 1;
		if (i) vk_buf_putc(&b, ',');
		vk_buf_jstr(&b, in->path);
		vk_buf_puts(&b, ":{");
		if (in->has & H_MODE) {
			put_field(&b, &first, "mode");
			vk_buf_num(&b, in->mode);
		}
		if (in->has & H_UID) {
			put_field(&b, &first, "uid");
			vk_buf_num(&b, in->uid);
		}
		if (in->has & H_GID) {
			put_field(&b, &first, "gid");
			vk_buf_num(&b, in->gid);
		}
		if (in->has & H_MTIME) {
			put_field(&b, &first, "mtimeMs");
			vk_buf_num(&b, in->mtime);
		}
		if (in->has & H_ATIME) {
			put_field(&b, &first, "atimeMs");
			vk_buf_num(&b, in->atime);
		}
		if (in->has & H_CTIME) {
			put_field(&b, &first, "ctimeMs");
			vk_buf_num(&b, in->ctime);
		}
		if (in->has & H_BIRTH) {
			put_field(&b, &first, "birthtimeMs");
			vk_buf_num(&b, in->birth);
		}
		if (in->has & H_STAMP) {
			put_field(&b, &first, "stamp");
			vk_buf_num(&b, in->stamp);
		}
		if (in->has & H_TARGET) {
			put_field(&b, &first, "target");
			vk_buf_jstr(&b, in->target);
		}
		vk_buf_putc(&b, '}');
	}
	vk_buf_puts(&b, "}}");
	r = vk_drv_write(META_PATH, b.p, b.n);
	vk_buf_free(&b);
	if (r < 0) return r;
	free(generation);
	generation = vk_strdup(token);
	return 0;
}

static int begin(int exclusive) {
	int r = vk_drv_lock(exclusive);
	if (r < 0) return r;
	r = refresh();
	if (r < 0) vk_drv_unlock();
	return r;
}

static int end(int r) {
	vk_drv_unlock();
	return r;
}

// ---- entries

typedef struct Entry {
	int kind;
	uint64_t size;
	double mtime;
} Entry;

static int lookup(const char *path, Entry *e) {
	char *parent;
	int top;
	memset(e, 0, sizeof *e);
	if (strcmp(path, "/") == 0) {
		e->kind = VK_DIR;
		return 0;
	}
	parent = vk_parent(path);
	top = strcmp(parent, "/") == 0;
	free(parent);
	if (top && is_reserved(vk_base(path))) return 0;
	return vk_drv_kind(path, &e->kind, &e->size, &e->mtime);
}

static int need(const char *path, Entry *e) {
	int r = lookup(path, e);
	if (r < 0) return r;
	return e->kind == VK_NONE ? -VIBE_ENOENT : 0;
}

// reserved journal names at the store's root are never guest files
static int guard(const char *path) {
	const char *first = path + 1;
	const char *slash = strchr(first, '/');
	char *name = slash ? vk_strndup(first, (size_t)(slash - first)) : vk_strdup(first);
	int bad = is_reserved(name);
	free(name);
	return bad ? -VIBE_EACCES : 0;
}

static int is_link(const char *path, const Entry *e) {
	Inode *in;
	if (e->kind != VK_FILE) return 0;
	in = inode_get(path);
	return in && (in->has & H_TARGET);
}

static void stat_of(const char *path, const Entry *e, VkStat *st) {
	Inode *in = inode_get(path);
	int link = is_link(path, e);
	uint64_t size = 0;
	double modified = in && (in->has & H_MTIME) ? in->mtime : 0;
	double accessed, changed;
	unsigned type, perms;
	if (e->kind == VK_FILE) {
		int explicit_time = in && (in->has & H_MTIME) && (in->has & H_STAMP) && in->stamp == e->mtime;
		size = link ? strlen(in->target) : e->size;
		modified = explicit_time ? in->mtime : e->mtime;
	}
	accessed = in && (in->has & H_ATIME) ? in->atime : modified;
	if (e->kind == VK_FILE && !(in && (in->has & H_MTIME))) accessed = modified;
	type = link ? VIBE_S_IFLNK : e->kind == VK_DIR ? VIBE_S_IFDIR : VIBE_S_IFREG;
	perms = in && (in->has & H_MODE) ? in->mode & 07777 : link ? 0777 : e->kind == VK_DIR ? 0755 : 0644;
	changed = in && (in->has & H_CTIME) && in->ctime > modified ? in->ctime : modified;
	st->mode = type | perms;
	st->uid = in && (in->has & H_UID) ? in->uid : VIBE_UID;
	st->gid = in && (in->has & H_GID) ? in->gid : VIBE_GID;
	st->nlink = e->kind == VK_DIR ? 2 : 1;
	st->size = size;
	st->mtime = modified;
	st->atime = e->kind == VK_FILE && in && (in->has & H_STAMP) && (!(in->has & H_MTIME) || modified != in->mtime)
		? modified
		: accessed;
	st->ctime = changed;
}

// missing parents are created, as guestFs.ts's ensureParents () does
static int ensure_parents(const char *path, int *changed) {
	char *walked = vk_alloc(strlen(path) + 1);
	const char *p = path;
	const char *last = strrchr(path, '/');
	size_t w = 0;
	int r = 0;
	*changed = 0;
	while (p < last) {
		const char *start;
		int kind;
		uint64_t size;
		double mtime;
		while (*p == '/') p++;
		if (p >= last) break;
		start = p;
		while (*p && *p != '/') p++;
		walked[w++] = '/';
		memcpy(walked + w, start, (size_t)(p - start));
		w += (size_t)(p - start);
		walked[w] = 0;
		r = vk_drv_kind(walked, &kind, &size, &mtime);
		if (r < 0) break;
		if (kind == VK_DIR) continue;
		if (kind == VK_FILE) {
			r = -VIBE_ENOTDIR;
			break;
		}
		r = vk_drv_mkdir(walked);
		if (r < 0) break;
		drop_inodes(walked);
		touch_dir(walked);
		*changed = 1;
	}
	free(walked);
	return r;
}

static int write_unlocked(const char *path, const unsigned char *data, size_t n) {
	Entry existing;
	int dirty, changed, r;
	char *parent;
	if (strcmp(path, "/") == 0) return -VIBE_EISDIR;
	r = guard(path);
	if (r < 0) return r;
	r = lookup(path, &existing);
	if (r < 0) return r;
	if (existing.kind == VK_DIR) return -VIBE_EISDIR;
	r = ensure_parents(path, &changed);
	if (r < 0) return r;
	dirty = changed;
	if (existing.kind == VK_NONE) {
		drop_inodes(path);
		parent = vk_parent(path);
		touch_dir(parent);
		free(parent);
		dirty = 1;
	} else if (is_link(path, &existing)) {
		return -VIBE_EINVAL;
	}
	r = vk_drv_write(path, data, n);
	if (r < 0) {
		if (existing.kind == VK_NONE) vk_drv_remove(path, 0);
		return r;
	}
	return dirty ? publish() : 0;
}

static int read_unlocked(const char *path, unsigned char **data, size_t *n) {
	Entry e;
	int r = need(path, &e);
	if (r < 0) return r;
	if (e.kind == VK_DIR) return -VIBE_EISDIR;
	if (is_link(path, &e)) return -VIBE_EINVAL;
	return vk_drv_read(path, data, n);
}

static int mkdir_unlocked(const char *path) {
	Entry existing, parent_e;
	char *parent;
	int r;
	if (strcmp(path, "/") == 0) return -VIBE_EEXIST;
	r = guard(path);
	if (r < 0) return r;
	r = lookup(path, &existing);
	if (r < 0) return r;
	if (existing.kind != VK_NONE) return -VIBE_EEXIST;
	parent = vk_parent(path);
	r = lookup(parent, &parent_e);
	if (r == 0 && parent_e.kind == VK_NONE) r = -VIBE_ENOENT;
	if (r == 0 && (parent_e.kind != VK_DIR || is_link(parent, &parent_e))) r = -VIBE_ENOTDIR;
	if (r == 0) r = vk_drv_mkdir(path);
	if (r == 0) {
		drop_inodes(path);
		touch_dir(path);
		touch_dir(parent);
		r = publish();
	}
	free(parent);
	return r;
}

// ---- the store's operations

int vk_gfs_mount(const char *root, const char *lock) {
	int r = vk_drv_open(root, lock);
	char *text = 0;
	size_t n = 0;
	Entry project;
	free(generation);
	generation = 0;
	inodes_clear();
	used_bytes = 0;
	if (r < 0) return r;
	// first use of a store: an empty journal is published, as on the JS side
	r = begin(1);
	if (r < 0) return r;
	r = read_text(META_PATH, &text, &n);
	if (r == 0 && !text) r = publish();
	free(text);
	end(r);
	if (r < 0) return r;
	// Dusk's layout creates /project in the persistent store (/home/user/project)
	r = begin(0);
	if (r < 0) return r;
	r = lookup("/project", &project);
	end(r);
	if (r < 0) return r;
	if (project.kind == VK_NONE) {
		r = begin(1);
		if (r < 0) return r;
		r = end(mkdir_unlocked("/project"));
	}
	return r;
}

void vk_gfs_unmount(void) {
	inodes_clear();
	free(generation);
	generation = 0;
	vk_drv_close();
}

int vk_gfs_lstat(const char *path, VkStat *st) {
	Entry e;
	int r = begin(0);
	if (r < 0) return r;
	r = need(path, &e);
	if (r == 0) stat_of(path, &e, st);
	return end(r);
}

int vk_gfs_read(const char *path, unsigned char **data, size_t *n) {
	int r = begin(0);
	if (r < 0) return r;
	return end(read_unlocked(path, data, n));
}

int vk_gfs_write(const char *path, const unsigned char *data, size_t n) {
	int r = begin(1);
	if (r < 0) return r;
	return end(write_unlocked(path, data, n));
}

int vk_gfs_mkdir(const char *path) {
	int r = begin(1);
	if (r < 0) return r;
	return end(mkdir_unlocked(path));
}

static int is_empty(const char *path, int *empty) {
	VkStrs names = {0};
	int r = vk_drv_list(path, &names);
	*empty = names.n == 0;
	vk_strs_free(&names);
	return r;
}

int vk_gfs_rm(const char *path, int recursive) {
	Entry e;
	char *parent;
	int r = begin(1);
	if (r < 0) return r;
	if (strcmp(path, "/") == 0) return end(-VIBE_EBUSY);
	r = guard(path);
	if (r == 0) r = need(path, &e);
	if (r == 0 && e.kind == VK_DIR && !recursive) {
		int empty;
		r = is_empty(path, &empty);
		if (r == 0 && !empty) r = -VIBE_ENOTEMPTY;
	}
	if (r == 0) r = vk_drv_remove(path, e.kind == VK_DIR);
	if (r == 0) {
		drop_inodes(path);
		parent = vk_parent(path);
		touch_dir(parent);
		free(parent);
		r = publish();
	}
	return end(r);
}

int vk_gfs_rename(const char *from, const char *to, int no_replace) {
	Entry source, existing, placed;
	VkStat kept;
	int changed, r = begin(1);
	size_t i;
	char *parent;
	if (r < 0) return r;
	r = need(from, &source);
	if (r < 0) return end(r);
	if (strcmp(from, "/") == 0 || strcmp(to, "/") == 0) return end(-VIBE_EBUSY);
	r = guard(from);
	if (r == 0) r = guard(to);
	if (r < 0) return end(r);
	if (strcmp(from, to) == 0) return end(no_replace ? -VIBE_EEXIST : 0);
	if (source.kind == VK_DIR && vk_under(to, from)) return end(-VIBE_EINVAL);
	r = lookup(to, &existing);
	if (r < 0) return end(r);
	if (existing.kind != VK_NONE) {
		if (no_replace) return end(-VIBE_EEXIST);
		if (source.kind == VK_DIR && existing.kind != VK_DIR) return end(-VIBE_ENOTDIR);
		if (source.kind != VK_DIR && existing.kind == VK_DIR) return end(-VIBE_EISDIR);
		if (existing.kind == VK_DIR) {
			int empty;
			r = is_empty(to, &empty);
			if (r < 0) return end(r);
			if (!empty) return end(-VIBE_ENOTEMPTY);
		}
	}
	// the web driver's move is a copy with a new lastModified; a rename keeps
	// the file's times (GLib saves through a temporary file renamed over the
	// old one)
	if (source.kind == VK_FILE) stat_of(from, &source, &kept);
	r = ensure_parents(to, &changed);
	if (r == 0) r = vk_drv_move(from, to, source.kind == VK_DIR, existing.kind != VK_NONE);
	if (r == 0 && source.kind == VK_FILE) r = lookup(to, &placed);
	if (r < 0) return end(r);
	drop_inodes(to);
	for (i = 0; i < ninodes; i++) {
		char *next;
		if (!vk_under(inodes[i].path, from)) continue;
		next = vk_rebase(inodes[i].path, from, to);
		free(inodes[i].path);
		inodes[i].path = next;
		inodes[i].has |= H_CTIME;
		inodes[i].ctime = vk_now_ms();
	}
	if (source.kind == VK_FILE) {
		Inode *in = inode_put(to);
		in->has |= H_ATIME | H_MTIME | H_CTIME | H_STAMP;
		in->atime = kept.atime;
		in->mtime = kept.mtime;
		in->ctime = vk_now_ms();
		in->stamp = placed.mtime;
	}
	parent = vk_parent(from);
	touch_dir(parent);
	free(parent);
	parent = vk_parent(to);
	touch_dir(parent);
	free(parent);
	return end(publish());
}

int vk_gfs_symlink(const char *target, const char *path) {
	Entry existing, parent_e;
	char *parent;
	double now;
	Inode *in;
	int r;
	if (!target[0]) return -VIBE_EINVAL;
	r = begin(1);
	if (r < 0) return r;
	r = guard(path);
	if (r == 0) r = lookup(path, &existing);
	if (r == 0 && existing.kind != VK_NONE) r = -VIBE_EEXIST;
	if (r < 0) return end(r);
	parent = vk_parent(path);
	r = lookup(parent, &parent_e);
	if (r == 0 && parent_e.kind == VK_NONE) r = -VIBE_ENOENT;
	if (r == 0 && parent_e.kind != VK_DIR) r = -VIBE_ENOTDIR;
	if (r < 0) {
		free(parent);
		return end(r);
	}
	// the journal is the authority for the link type and is published before
	// the placeholder exists, so a crash cannot leave a file taken for a link
	now = vk_now_ms();
	drop_inodes(path);
	in = inode_put(path);
	in->has = H_TARGET | H_MODE | H_MTIME | H_ATIME | H_CTIME | H_BIRTH;
	in->target = vk_strdup(target);
	in->mode = 0777;
	in->mtime = in->atime = in->ctime = in->birth = now;
	touch_dir(parent);
	free(parent);
	r = publish();
	if (r == 0) r = vk_drv_write(path, (const unsigned char *)target, strlen(target));
	if (r == 0) {
		Entry placed;
		r = lookup(path, &placed);
		in = inode_get(path);
		if (r == 0 && in) {
			in->has |= H_STAMP;
			in->stamp = placed.mtime;
			r = publish();
		}
	}
	return end(r);
}

int vk_gfs_readlink(const char *path, char **target) {
	Entry e;
	int r = begin(0);
	if (r < 0) return r;
	r = need(path, &e);
	if (r == 0 && !is_link(path, &e)) r = -VIBE_EINVAL;
	if (r == 0) *target = vk_strdup(inode_get(path)->target);
	return end(r);
}

int vk_gfs_chmod(const char *path, unsigned mode) {
	Entry e;
	Inode *in;
	int r = begin(1);
	if (r < 0) return r;
	r = need(path, &e);
	if (r == 0 && is_link(path, &e)) r = -VIBE_EPERM;
	if (r < 0) return end(r);
	in = inode_put(path);
	in->has |= H_MODE | H_CTIME;
	in->mode = mode & 07777;
	in->ctime = vk_now_ms();
	return end(publish());
}

int vk_gfs_utimes(const char *path, double atime, double mtime) {
	Entry e;
	Inode *in;
	int r = begin(1);
	if (r < 0) return r;
	r = need(path, &e);
	if (r < 0) return end(r);
	in = inode_put(path);
	in->has |= H_ATIME | H_MTIME | H_CTIME;
	in->atime = atime;
	in->mtime = mtime;
	in->ctime = vk_now_ms();
	if (e.kind == VK_FILE) {
		in->has |= H_STAMP;
		in->stamp = e.mtime;
	}
	return end(publish());
}

int vk_gfs_readdir(const char *path, VkStrs *names) {
	Entry e;
	VkStrs all = {0};
	size_t i;
	int r = begin(0);
	if (r < 0) return r;
	r = need(path, &e);
	if (r == 0 && e.kind != VK_DIR) r = -VIBE_ENOTDIR;
	if (r == 0) r = vk_drv_list(path, &all);
	if (r == 0) {
		int top = strcmp(path, "/") == 0;
		for (i = 0; i < all.n; i++)
			if (!(top && is_reserved(all.v[i]))) vk_strs_push(names, all.v[i]);
		vk_strs_sort(names);
	}
	vk_strs_free(&all);
	return end(r);
}

int vk_gfs_cached(const char *path, unsigned *mode, int *has_mode, unsigned *uid, unsigned *gid, const char **target) {
	Inode *in = inode_get(path);
	*has_mode = in && (in->has & H_MODE);
	*mode = in ? in->mode : 0;
	*uid = in && (in->has & H_UID) ? in->uid : VIBE_UID;
	*gid = in && (in->has & H_GID) ? in->gid : VIBE_GID;
	*target = in && (in->has & H_TARGET) ? in->target : 0;
	return in != 0;
}
