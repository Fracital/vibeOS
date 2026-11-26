// The file server native programs talk to: src/dom/nativeFs.ts's operations
// over src/dom/guestVfs.ts as the desktop user (uid 1000, DESKTOP_USER).
//
// guestVfs.ts's part: symbolic links resolved through the journal and the
// /tmp metadata, permission bits checked for uid 1000 (persistent writes are
// not checked, as there), new entries made with the 022 umask, the sticky
// bit of /tmp.
//
// nativeFs.ts's part: inode numbers, one per path while the path exists
// (16 is /home/user, 17 is /tmp); one open file per path shared by every
// handle on it, its bytes in memory and written to the store on the last
// close and on vibe_fs_flush (); unlinked open files kept by inode number
// until their last handle closes; handles held by process ids.

#include "vk.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

#define FILE_MAX (512.0 * 1024.0 * 1024.0)
#define UMASK 022
#define MAX_LINK_HOPS 40

// ---- guestVfs.ts

enum { A_PERSISTENT, A_MEMORY, A_HOME, A_BIN, A_OTHER };

static int area_of(const char *path) {
	if (vk_under(path, VIBE_HOME) || vk_under(path, "/project")) return A_PERSISTENT;
	if (vk_under(path, "/bin")) return A_BIN;
	if (vk_under(path, "/proc") || vk_under(path, "/dev") || vk_under(path, "/sys")) return A_OTHER;
	if (strcmp(path, "/home") == 0) return A_HOME;
	return A_MEMORY;
}

static char *backend_path(const char *path) {
	const char *rest;
	if (vk_under(path, "/project")) return vk_strdup(path);
	rest = path + strlen(VIBE_HOME);
	return vk_strdup(*rest ? rest : "/");
}

static int read_only(const char *path) { return area_of(path) == A_BIN ? -VIBE_EROFS : -VIBE_EACCES; }

typedef struct Owner {
	unsigned mode;
	unsigned uid;
	unsigned gid;
} Owner;

static Owner owner_of(const char *path, int dir) {
	Owner o = {dir ? 0555u : 0444u, 0, 0};
	switch (area_of(path)) {
	case A_PERSISTENT: {
		char *b = backend_path(path);
		const char *target;
		int has_mode;
		vk_gfs_cached(b, &o.mode, &has_mode, &o.uid, &o.gid, &target);
		if (!has_mode) o.mode = dir ? 0755 : 0644;
		free(b);
		break;
	}
	case A_MEMORY: {
		VkMeta *m = vk_meta_get(path);
		if (strcmp(path, "/tmp") == 0 || strcmp(path, "/var/tmp") == 0) o.mode = 01777;
		else if (strcmp(path, "/root") == 0) o.mode = 0700;
		else o.mode = dir ? 0755 : 0644;
		if (m && m->has_mode) o.mode = m->mode;
		if (m && m->has_owner) {
			o.uid = m->uid;
			o.gid = m->gid;
		}
		break;
	}
	case A_HOME: o.mode = 0755; break;
	default: break;
	}
	return o;
}

static int permits(Owner o, unsigned want) {
	unsigned bits = o.uid == VIBE_UID ? (o.mode >> 6) & 7 : o.gid == VIBE_GID ? (o.mode >> 3) & 7 : o.mode & 7;
	return (bits & want) == want;
}

static int demand(const char *path, unsigned want, int dir) {
	return permits(owner_of(path, dir), want) ? 0 : -VIBE_EACCES;
}

static int demand_parent(const char *path) {
	char *parent = vk_parent(path);
	int r = demand(parent, 3, 1);
	free(parent);
	return r;
}

static int demand_sticky(const char *path) {
	char *parent = vk_parent(path);
	Owner p = owner_of(parent, 1);
	free(parent);
	if (!(p.mode & 01000) || p.uid == VIBE_UID) return 0;
	return owner_of(path, 0).uid == VIBE_UID ? 0 : -VIBE_EPERM;
}

static int demand_owner(const char *path, int dir) {
	return owner_of(path, dir).uid == VIBE_UID ? 0 : -VIBE_EPERM;
}

static const char *link_target(const char *path) {
	switch (area_of(path)) {
	case A_PERSISTENT: {
		char *b = backend_path(path);
		const char *target;
		unsigned mode, uid, gid;
		int has_mode;
		vk_gfs_cached(b, &mode, &has_mode, &uid, &gid, &target);
		free(b);
		return target;
	}
	case A_MEMORY: {
		VkMeta *m = vk_meta_get(path);
		return m ? m->target : 0;
	}
	default: return 0;
	}
}

static int check_names(const char *path) {
	const char *p = path;
	while (*p) {
		const char *start;
		while (*p == '/') p++;
		start = p;
		while (*p && *p != '/') p++;
		if (p - start > 255) return -VIBE_ENAMETOOLONG;
	}
	return 0;
}

// resolve (): symbolic links followed through the journal and the /tmp
// metadata, '..' taken after the link it follows
static int resolve(const char *path, int follow, char **out) {
	VkBuf pending = {0};
	VkBuf current = {0};
	int hops = 0;
	int r = check_names(path);
	if (r < 0) return r;
	vk_buf_puts(&pending, path);
	vk_buf_put(&current, "", 0);
	for (;;) {
		char *p = vk_buf_cstr(&pending);
		char *start;
		char *part;
		char *rest;
		char *next;
		const char *target;
		while (*p == '/' || (p[0] == '.' && (p[1] == '/' || p[1] == 0))) p += p[0] == '.' ? 1 : 1;
		if (!*p) break;
		start = p;
		while (*p && *p != '/') p++;
		part = vk_strndup(start, (size_t)(p - start));
		rest = vk_strdup(p);
		if (strcmp(part, ".") == 0) {
			free(part);
			pending.n = 0;
			vk_buf_puts(&pending, rest);
			free(rest);
			continue;
		}
		if (strcmp(part, "..") == 0) {
			char *cur = vk_buf_cstr(&current);
			char *slash = strrchr(cur, '/');
			current.n = slash ? (size_t)(slash - cur) : 0;
			current.p[current.n] = 0;
			free(part);
			pending.n = 0;
			vk_buf_puts(&pending, rest);
			free(rest);
			continue;
		}
		next = vk_alloc(current.n + strlen(part) + 2);
		memcpy(next, vk_buf_cstr(&current), current.n);
		next[current.n] = '/';
		strcpy(next + current.n + 1, part);
		{
			const char *q = rest;
			int more = 0;
			while (*q) {
				if (*q != '/' && !(q[0] == '.' && (q[1] == '/' || q[1] == 0))) {
					more = 1;
					break;
				}
				q++;
			}
			if (!more && !follow) {
				current.n = 0;
				vk_buf_puts(&current, next);
				free(next);
				free(part);
				free(rest);
				break;
			}
		}
		target = link_target(next);
		if (!target) {
			current.n = 0;
			vk_buf_puts(&current, next);
			free(next);
			free(part);
			pending.n = 0;
			vk_buf_puts(&pending, rest);
			free(rest);
			continue;
		}
		free(next);
		free(part);
		if (++hops > MAX_LINK_HOPS) {
			free(rest);
			vk_buf_free(&pending);
			vk_buf_free(&current);
			return -VIBE_ELOOP;
		}
		if (target[0] == '/') {
			current.n = 0;
			current.p[0] = 0;
		}
		{
			char *combined = vk_alloc(strlen(target) + strlen(rest) + 2);
			strcpy(combined, target);
			strcat(combined, "/");
			strcat(combined, rest);
			pending.n = 0;
			vk_buf_puts(&pending, combined);
			free(combined);
		}
		free(rest);
	}
	*out = current.n ? vk_strdup(vk_buf_cstr(&current)) : vk_strdup("/");
	vk_buf_free(&pending);
	vk_buf_free(&current);
	return 0;
}

static int resolve_entry(const char *path, char **out) {
	char *n = vk_norm(path);
	char *parent, *resolved;
	int r = check_names(n);
	if (r < 0) {
		free(n);
		return r;
	}
	if (strcmp(n, "/") == 0) {
		*out = n;
		return 0;
	}
	parent = vk_parent(n);
	r = resolve(parent, 1, &resolved);
	free(parent);
	if (r == 0) {
		*out = vk_join(resolved, vk_base(n));
		free(resolved);
	}
	free(n);
	return r;
}

static int stat_at(const char *path, VkStat *st) {
	memset(st, 0, sizeof *st);
	switch (area_of(path)) {
	case A_PERSISTENT: {
		char *b = backend_path(path);
		int r = vk_gfs_lstat(b, st);
		free(b);
		return r;
	}
	case A_MEMORY: {
		int is_dir;
		uint64_t size;
		double times[3];
		VkMeta *m;
		Owner o;
		int link;
		if (vk_mem_stat(path, &is_dir, &size, times) < 0) return -VIBE_ENOENT;
		m = vk_meta_get(path);
		o = owner_of(path, is_dir);
		link = m && m->target;
		st->mode = (link ? VIBE_S_IFLNK : is_dir ? VIBE_S_IFDIR : VIBE_S_IFREG) | (link ? 0777 : o.mode);
		st->uid = o.uid;
		st->gid = o.gid;
		st->nlink = is_dir ? 2 : 1;
		st->size = link ? strlen(m->target) : size;
		st->atime = m && m->has_times ? m->atime : times[0];
		st->mtime = m && m->has_times ? m->mtime : times[1];
		st->ctime = m && m->ctime > times[2] ? m->ctime : times[2];
		return 0;
	}
	case A_HOME:
		st->mode = VIBE_S_IFDIR | 0755;
		st->nlink = 2;
		return 0;
	default: return -VIBE_ENOENT;
	}
}

static int exists_at(const char *path) {
	VkStat st;
	return stat_at(path, &st) == 0;
}

static int g_lstat(const char *path, VkStat *st) {
	char *target;
	int r = resolve_entry(path, &target);
	if (r < 0) return r;
	r = stat_at(target, st);
	free(target);
	return r;
}

// guestVfs.ts's created (): the 022 umask, the desktop user as owner
static int created(const char *path, int dir, int has_req, unsigned req) {
	unsigned mode = (has_req ? req : dir ? 0777u : 0666u) & ~(unsigned)UMASK & 07777;
	int area = area_of(path);
	if (area == A_MEMORY) {
		VkMeta *m = vk_meta_put(path);
		vk_meta_clear(m);
		m->has_mode = 1;
		m->mode = mode;
		m->has_owner = 1;
		m->uid = VIBE_UID;
		m->gid = VIBE_GID;
	} else if (area == A_PERSISTENT && mode != (dir ? 0755u : 0644u)) {
		char *b = backend_path(path);
		int r = vk_gfs_chmod(b, mode);
		free(b);
		return r;
	}
	return 0;
}

static int g_read(const char *path, unsigned char **data, size_t *n) {
	char *target;
	int r = resolve(path, 1, &target);
	if (r < 0) return r;
	r = demand(target, 4, 0);
	if (r == 0) {
		if (area_of(target) == A_PERSISTENT) {
			char *b = backend_path(target);
			r = vk_gfs_read(b, data, n);
			free(b);
		} else if (area_of(target) == A_MEMORY) {
			r = vk_mem_read(target, data, n);
		} else {
			r = -VIBE_ENOENT;
		}
	}
	free(target);
	return r;
}

static int g_write(const char *path, const unsigned char *data, size_t n) {
	char *target;
	int fresh = 0;
	int area;
	int r = resolve(path, 1, &target);
	if (r < 0) return r;
	area = area_of(target);
	if (area != A_PERSISTENT && area != A_MEMORY) r = read_only(target);
	if (r == 0 && area == A_MEMORY) {
		if (exists_at(target)) r = demand(target, 2, 0);
		else {
			r = demand_parent(target);
			fresh = 1;
		}
	}
	if (r == 0) {
		if (area == A_PERSISTENT) {
			char *b = backend_path(target);
			r = vk_gfs_write(b, data, n);
			free(b);
		} else {
			r = vk_mem_write(target, data, n);
			// times set by utimes describe the old contents; the persistent
			// store drops them through its stamp, the memory store here
			if (r == 0) {
				VkMeta *m = vk_meta_get(target);
				if (m) m->has_times = 0;
			}
		}
	}
	if (r == 0 && fresh) r = created(target, 0, 0, 0);
	free(target);
	return r;
}

static int g_mkdir(const char *path, unsigned mode) {
	char *target;
	int area;
	int r = resolve_entry(path, &target);
	if (r < 0) return r;
	area = area_of(target);
	if (area != A_PERSISTENT && area != A_MEMORY) r = read_only(target);
	if (r == 0 && exists_at(target)) r = -VIBE_EEXIST;
	if (r == 0) r = demand_parent(target);
	if (r == 0) {
		if (area == A_PERSISTENT) {
			char *b = backend_path(target);
			r = vk_gfs_mkdir(b);
			free(b);
		} else {
			r = vk_mem_mkdir(target);
		}
	}
	if (r == 0) r = created(target, 1, 1, mode);
	free(target);
	return r;
}

static int g_rm(const char *path, int recursive) {
	char *target;
	int area;
	int r = resolve_entry(path, &target);
	if (r < 0) return r;
	area = area_of(target);
	if (area != A_PERSISTENT && area != A_MEMORY) r = read_only(target);
	if (r == 0) r = demand_parent(target);
	if (r == 0) r = demand_sticky(target);
	if (r == 0) {
		if (area == A_PERSISTENT) {
			char *b = backend_path(target);
			r = vk_gfs_rm(b, recursive);
			free(b);
		} else {
			vk_mem_rm(target);
			vk_meta_forget(target);
		}
	}
	free(target);
	return r;
}

// Dusk's layout: a rename stays inside one mount
static const char *layout_mount(const char *path) {
	if (vk_under(path, "/bin")) return "/bin";
	if (vk_under(path, "/proc")) return "/proc";
	if (vk_under(path, "/dev")) return "/dev";
	if (vk_under(path, VIBE_HOME)) return VIBE_HOME;
	if (vk_under(path, "/project")) return "/project";
	return "";
}

static int g_rename(const char *from, const char *to, int no_replace) {
	char *source = 0, *destination = 0;
	int r = resolve_entry(from, &source);
	if (r == 0) r = resolve_entry(to, &destination);
	if (r == 0) {
		const char *both[2];
		int i;
		both[0] = source;
		both[1] = destination;
		for (i = 0; i < 2 && r == 0; i++) {
			int area = area_of(both[i]);
			if (area != A_PERSISTENT && area != A_MEMORY) r = read_only(both[i]);
			if (r == 0) r = demand_parent(both[i]);
		}
	}
	if (r == 0) r = demand_sticky(source);
	if (r == 0 && strcmp(layout_mount(source), layout_mount(destination)) != 0) r = -VIBE_EXDEV;
	if (r == 0) {
		if (area_of(source) == A_PERSISTENT) {
			char *a = backend_path(source);
			char *b = backend_path(destination);
			r = vk_gfs_rename(a, b, no_replace);
			free(a);
			free(b);
		} else {
			r = vk_mem_rename(source, destination);
			if (r == 0) vk_meta_move(source, destination);
		}
	}
	free(source);
	free(destination);
	return r;
}

static int g_symlink(const char *target, const char *path) {
	char *link;
	int area;
	int r;
	if (!target[0]) return -VIBE_ENOENT;
	r = resolve_entry(path, &link);
	if (r < 0) return r;
	area = area_of(link);
	if (area != A_PERSISTENT && area != A_MEMORY) r = read_only(link);
	if (r == 0 && exists_at(link)) r = -VIBE_EEXIST;
	if (r == 0) r = demand_parent(link);
	if (r == 0 && area == A_PERSISTENT) {
		char *b = backend_path(link);
		r = vk_gfs_symlink(target, b);
		free(b);
	} else if (r == 0) {
		char *parent = vk_parent(link);
		if (!exists_at(parent)) r = -VIBE_ENOENT;
		free(parent);
		if (r == 0) r = vk_mem_write(link, (const unsigned char *)target, strlen(target));
		if (r == 0) {
			VkMeta *m = vk_meta_put(link);
			vk_meta_clear(m);
			m->target = vk_strdup(target);
			m->has_mode = 1;
			m->mode = 0777;
			m->has_owner = 1;
			m->uid = VIBE_UID;
			m->gid = VIBE_GID;
		}
	}
	free(link);
	return r;
}

static int g_readlink(const char *path, char **out) {
	char *link;
	int r = resolve_entry(path, &link);
	if (r < 0) return r;
	if (area_of(link) == A_PERSISTENT) {
		char *b = backend_path(link);
		r = vk_gfs_readlink(b, out);
		free(b);
	} else {
		VkStat st;
		const char *target;
		r = stat_at(link, &st);
		target = link_target(link);
		if (r == 0 && ((st.mode & VIBE_S_IFMT) != VIBE_S_IFLNK || !target)) r = -VIBE_EINVAL;
		if (r == 0) *out = vk_strdup(target);
	}
	free(link);
	return r;
}

static int g_chmod(const char *path, unsigned mode) {
	char *target;
	VkStat st;
	int area;
	int r = resolve(path, 1, &target);
	if (r < 0) return r;
	r = stat_at(target, &st);
	if (r == 0) r = demand_owner(target, (st.mode & VIBE_S_IFMT) == VIBE_S_IFDIR);
	area = area_of(target);
	if (r == 0 && area == A_PERSISTENT) {
		char *b = backend_path(target);
		r = vk_gfs_chmod(b, mode & 07777);
		free(b);
	} else if (r == 0 && area == A_MEMORY) {
		VkMeta *m = vk_meta_put(target);
		m->has_mode = 1;
		m->mode = mode & 07777;
		m->ctime = vk_now_ms();
	} else if (r == 0) {
		r = -VIBE_EPERM;
	}
	free(target);
	return r;
}

static int g_utimes(const char *path, double atime, double mtime) {
	char *target;
	VkStat st;
	int area;
	int r = resolve(path, 1, &target);
	if (r < 0) return r;
	r = stat_at(target, &st);
	if (r == 0 && st.uid != VIBE_UID) r = -VIBE_EPERM;
	area = area_of(target);
	if (r == 0 && area == A_PERSISTENT) {
		char *b = backend_path(target);
		r = vk_gfs_utimes(b, atime, mtime);
		free(b);
	} else if (r == 0 && area == A_MEMORY) {
		VkMeta *m = vk_meta_put(target);
		m->has_times = 1;
		m->atime = atime;
		m->mtime = mtime;
		m->ctime = vk_now_ms();
	} else if (r == 0) {
		r = -VIBE_EPERM;
	}
	free(target);
	return r;
}

static int g_readdir(const char *path, VkStrs *names) {
	char *target;
	int r = resolve(path, 1, &target);
	if (r < 0) return r;
	r = demand(target, 4, 1);
	if (r == 0) {
		switch (area_of(target)) {
		case A_PERSISTENT: {
			char *b = backend_path(target);
			r = vk_gfs_readdir(b, names);
			free(b);
			break;
		}
		case A_MEMORY: r = vk_mem_readdir(target, names); break;
		case A_HOME: vk_strs_push(names, VIBE_USER); break;
		default: r = -VIBE_ENOENT;
		}
	}
	free(target);
	return r;
}

// ---- nativeFs.ts

typedef struct VkFile {
	char *path;
	unsigned ino;
	unsigned char *data;
	size_t size;
	size_t cap;
	int loaded;
	// someone else wrote the path since the load (vk_vfs_outside)
	int stale;
	int dirty;
	int unlinked;
	int refs;
	double mtime;
	int has_stat;
	VkStat stat;
} VkFile;

typedef struct VkHandle {
	int h;
	VkFile *file;
	char *dir;
	int flags;
	double pos;
	int *pids;
	size_t npids;
	size_t cappids;
} VkHandle;

typedef struct InoEntry {
	char *path;
	unsigned ino;
} InoEntry;

static InoEntry *inos;
static size_t ninos, capinos;
static unsigned next_ino;
static unsigned home_ino, tmp_ino;
static VkFile **files;
static size_t nfiles, capfiles;
static VkFile **orphans;
static size_t norphans, caporphans;
static VkHandle **handles;
static size_t nhandles, caphandles;
static int next_handle;
static unsigned gen;

static unsigned reloads;
static void bump(void) { gen++; }

static unsigned ino_of(const char *path) {
	size_t i;
	for (i = 0; i < ninos; i++)
		if (strcmp(inos[i].path, path) == 0) return inos[i].ino;
	if (ninos == capinos) {
		capinos = capinos ? capinos * 2 : 64;
		inos = vk_realloc(inos, capinos * sizeof *inos);
	}
	inos[ninos].path = vk_strdup(path);
	inos[ninos].ino = next_ino++;
	return inos[ninos++].ino;
}

static const char *path_of(unsigned ino) {
	size_t i;
	for (i = 0; i < ninos; i++)
		if (inos[i].ino == ino) return inos[i].path;
	return 0;
}

static void drop_inos(const char *path) {
	size_t i;
	for (i = ninos; i-- > 0;) {
		if (!vk_under(inos[i].path, path)) continue;
		free(inos[i].path);
		memmove(&inos[i], &inos[i + 1], (ninos - i - 1) * sizeof *inos);
		ninos--;
	}
}

static void move_inos(const char *from, const char *to) {
	size_t i;
	if (strcmp(from, to) == 0) return;
	drop_inos(to);
	for (i = 0; i < ninos; i++) {
		char *next;
		if (!vk_under(inos[i].path, from)) continue;
		next = vk_rebase(inos[i].path, from, to);
		free(inos[i].path);
		inos[i].path = next;
	}
}

static const char *mount_of(const char *path) {
	if (vk_under(path, VIBE_HOME)) return VIBE_HOME;
	if (vk_under(path, VIBE_TMP)) return VIBE_TMP;
	return "";
}

static VkFile *file_get(const char *path) {
	size_t i;
	for (i = 0; i < nfiles; i++)
		if (strcmp(files[i]->path, path) == 0) return files[i];
	return 0;
}

static VkFile *orphan_get(unsigned ino) {
	size_t i;
	for (i = 0; i < norphans; i++)
		if (orphans[i]->ino == ino) return orphans[i];
	return 0;
}

static void list_add(VkFile ***list, size_t *n, size_t *cap, VkFile *f) {
	if (*n == *cap) {
		*cap = *cap ? *cap * 2 : 16;
		*list = vk_realloc(*list, *cap * sizeof **list);
	}
	(*list)[(*n)++] = f;
}

static void list_remove(VkFile **list, size_t *n, VkFile *f) {
	size_t i;
	for (i = 0; i < *n; i++) {
		if (list[i] != f) continue;
		memmove(&list[i], &list[i + 1], (*n - i - 1) * sizeof *list);
		(*n)--;
		return;
	}
}

static void file_free(VkFile *f) {
	free(f->path);
	free(f->data);
	free(f);
}

static int attr_of(const char *path, const VkStat *st, VkFile *file, VibeAttr *out) {
	VkFile *open = file ? file : file_get(path);
	unsigned type = st->mode & VIBE_S_IFMT;
	memset(out, 0, sizeof *out);
	out->ino = open ? open->ino : ino_of(path);
	out->mode = st->mode;
	out->nlink = st->nlink;
	out->uid = st->uid;
	out->gid = st->gid;
	out->size = type == VIBE_S_IFDIR ? 4096 : st->size;
	out->atime = st->atime;
	out->mtime = st->mtime;
	out->ctime = st->ctime;
	out->gen = gen;
	if (open && open->loaded && type == VIBE_S_IFREG) {
		out->size = open->size;
		if (open->dirty) out->mtime = out->ctime = out->mtime > open->mtime ? out->mtime : open->mtime;
	}
	if (type == VIBE_S_IFLNK) {
		char *target = 0;
		out->has_target = 1;
		if (g_readlink(path, &target) == 0) {
			strncpy(out->target, target, VIBE_TARGET_MAX);
			out->size = strlen(out->target);
			free(target);
		}
	}
	return 0;
}

static int attr_at(const char *path, VibeAttr *out) {
	VkStat st;
	int r = g_lstat(path, &st);
	if (r < 0) return r;
	return attr_of(path, &st, 0, out);
}

static void orphan_attr(const VkFile *f, VibeAttr *out) {
	memset(out, 0, sizeof *out);
	out->ino = f->ino;
	out->mode = f->has_stat ? f->stat.mode : VIBE_S_IFREG | 0644;
	out->nlink = 0;
	out->uid = f->has_stat ? f->stat.uid : VIBE_UID;
	out->gid = f->has_stat ? f->stat.gid : VIBE_GID;
	out->size = f->size;
	out->atime = f->has_stat ? f->stat.atime : f->mtime;
	out->mtime = f->mtime;
	out->ctime = f->mtime;
	out->gen = gen;
}

static int ensure_capacity(VkFile *f, double size) {
	size_t next;
	if (size > FILE_MAX) return -VIBE_EFBIG;
	if ((size_t)size <= f->cap) return 0;
	next = f->cap * 2 < (size_t)FILE_MAX ? f->cap * 2 : (size_t)FILE_MAX;
	if (next < (size_t)size) next = (size_t)size;
	if (next < 4096) next = 4096;
	f->data = vk_realloc(f->data, next);
	memset(f->data + f->cap, 0, next - f->cap);
	f->cap = next;
	return 0;
}

static int load(VkFile *f) {
	unsigned char *data = 0;
	size_t n = 0;
	int r;
	if (f->unlinked || (f->loaded && !f->stale) || f->dirty) return 0;
	r = g_read(f->path, &data, &n);
	if (r < 0) return r;
	if (f->loaded) reloads++;
	free(f->data);
	f->data = data;
	f->size = n;
	f->cap = n;
	f->loaded = 1;
	f->stale = 0;
	if (g_lstat(f->path, &f->stat) == 0) f->has_stat = 1;
	return 0;
}

static int flush_file(VkFile *f) {
	VkStat st;
	int r;
	if (!f->dirty || f->unlinked) return 0;
	f->dirty = 0;
	r = g_write(f->path, f->data, f->size);
	if (r < 0) {
		f->dirty = 1;
		return r;
	}
	// The program read the time of its last write from fstat while the bytes
	// were still here; GLib keeps it as the etag and takes any other time at
	// the next save for an outside change (Mousepad's "Externally Modified"),
	// so the store keeps that time, not the flush time
	if (g_lstat(f->path, &st) == 0) g_utimes(f->path, st.atime, f->mtime);
	return 0;
}

static void flush_path(const char *path) {
	size_t i;
	for (i = 0; i < nfiles; i++)
		if (files[i]->dirty && vk_under(files[i]->path, path)) flush_file(files[i]);
}

static VkFile *file_at(const char *path, const VkStat *st) {
	VkFile *f = file_get(path);
	if (f) return f;
	f = vk_alloc(sizeof *f);
	f->path = vk_strdup(path);
	f->ino = ino_of(path);
	f->mtime = st->mtime;
	f->stat = *st;
	f->has_stat = 1;
	list_add(&files, &nfiles, &capfiles, f);
	return f;
}

static void unlink_file(VkFile *f) {
	if (f->unlinked) return;
	f->unlinked = 1;
	f->dirty = 0;
	list_remove(files, &nfiles, f);
	if (f->refs > 0) list_add(&orphans, &norphans, &caporphans, f);
	else file_free(f);
}

static void move_files(const char *from, const char *to) {
	VkFile *replaced;
	size_t i;
	if (strcmp(from, to) == 0) return;
	replaced = file_get(to);
	if (replaced && !vk_under(to, from)) unlink_file(replaced);
	for (i = 0; i < nfiles; i++) {
		char *next;
		if (!vk_under(files[i]->path, from)) continue;
		next = vk_rebase(files[i]->path, from, to);
		free(files[i]->path);
		files[i]->path = next;
	}
}

static void release(VkFile *f) {
	f->refs--;
	if (f->refs > 0) return;
	if (f->unlinked) {
		list_remove(orphans, &norphans, f);
		file_free(f);
		return;
	}
	flush_file(f);
	if (f->refs == 0 && !f->dirty) {
		list_remove(files, &nfiles, f);
		file_free(f);
	}
}

static VkHandle *handle_find(int h) {
	size_t i;
	for (i = 0; i < nhandles; i++)
		if (handles[i]->h == h) return handles[i];
	return 0;
}

static int holds(const VkHandle *hd, int pid) {
	size_t i;
	for (i = 0; i < hd->npids; i++)
		if (hd->pids[i] == pid) return 1;
	return 0;
}

static void hold_pid(VkHandle *hd, int pid) {
	if (holds(hd, pid)) return;
	if (hd->npids == hd->cappids) {
		hd->cappids = hd->cappids ? hd->cappids * 2 : 4;
		hd->pids = vk_realloc(hd->pids, hd->cappids * sizeof *hd->pids);
	}
	hd->pids[hd->npids++] = pid;
}

static VkHandle *handle_new(int h, VkFile *f, const char *dir, int flags, int pid) {
	VkHandle *hd = vk_alloc(sizeof *hd);
	hd->h = h;
	hd->file = f;
	hd->dir = dir ? vk_strdup(dir) : 0;
	hd->flags = flags;
	hold_pid(hd, pid);
	if (nhandles == caphandles) {
		caphandles = caphandles ? caphandles * 2 : 16;
		handles = vk_realloc(handles, caphandles * sizeof *handles);
	}
	handles[nhandles++] = hd;
	return hd;
}

static void close_handle(int h, int pid) {
	VkHandle *hd = handle_find(h);
	size_t i;
	if (!hd || !holds(hd, pid)) return;
	for (i = 0; i < hd->npids; i++) {
		if (hd->pids[i] != pid) continue;
		memmove(&hd->pids[i], &hd->pids[i + 1], (hd->npids - i - 1) * sizeof *hd->pids);
		hd->npids--;
		break;
	}
	if (hd->npids > 0) return;
	for (i = 0; i < nhandles; i++) {
		if (handles[i] != hd) continue;
		memmove(&handles[i], &handles[i + 1], (nhandles - i - 1) * sizeof *handles);
		nhandles--;
		break;
	}
	if (hd->file) release(hd->file);
	free(hd->dir);
	free(hd->pids);
	free(hd);
}

static int handle_of(int h, int pid, VkHandle **out) {
	VkHandle *hd = handle_find(h);
	if (!hd || !holds(hd, pid)) return -VIBE_EBADF;
	*out = hd;
	return 0;
}

static int ready_file(VkHandle *hd, VkFile **out) {
	int r;
	if (!hd->file) return -VIBE_EISDIR;
	r = load(hd->file);
	if (r < 0) return r;
	*out = hd->file;
	return 0;
}

static int truncate_file(VkFile *f, double size) {
	int r;
	if (size < 0) return -VIBE_EINVAL;
	r = ensure_capacity(f, size);
	if (r < 0) return r;
	if ((size_t)size < f->size) memset(f->data + (size_t)size, 0, f->size - (size_t)size);
	f->size = (size_t)size;
	f->mtime = vk_now_ms();
	f->dirty = 1;
	bump();
	return 0;
}

static int set_attrs(const char *path, VkFile *file, const VkSet *set) {
	int r;
	if (set->has_size) {
		if (file) {
			r = load(file);
			if (r == 0) r = truncate_file(file, set->size);
			if (r < 0) return r;
		} else if (path) {
			VkStat st;
			VkFile *open;
			r = g_lstat(path, &st);
			if (r < 0) return r;
			if ((st.mode & VIBE_S_IFMT) == VIBE_S_IFDIR) return -VIBE_EISDIR;
			if ((st.mode & VIBE_S_IFMT) != VIBE_S_IFREG) return -VIBE_EINVAL;
			open = file_get(path);
			if (open) {
				r = load(open);
				if (r == 0) r = truncate_file(open, set->size);
				if (r < 0) return r;
			} else {
				unsigned char *data = 0, *next;
				size_t n = 0;
				r = g_read(path, &data, &n);
				if (r < 0) return r;
				// new Uint8Array (size) throws a RangeError, reported as EIO
				if (set->size < 0 || !isfinite(set->size)) r = -VIBE_EIO;
				// nativeFs.ts has no limit here; 512 MB is its limit for an open file
				else if (set->size > FILE_MAX) r = -VIBE_EFBIG;
				if (r < 0) {
					free(data);
					return r;
				}
				next = vk_alloc((size_t)set->size);
				memcpy(next, data, n < (size_t)set->size ? n : (size_t)set->size);
				free(data);
				r = g_write(path, next, (size_t)set->size);
				free(next);
				if (r < 0) return r;
			}
		}
	}
	if (!path) return 0;
	if (set->has_mode) {
		r = g_chmod(path, (unsigned)set->mode & 07777);
		if (r < 0) return r;
	}
	if (set->has_atime || set->has_mtime) {
		VkStat st;
		// a later flush would put the time of the last write back
		VkFile *open = file_get(path);
		if (open) {
			r = flush_file(open);
			if (r < 0) return r;
		}
		r = g_lstat(path, &st);
		if (r == 0) r = g_utimes(path, set->has_atime ? set->atime : st.atime, set->has_mtime ? set->mtime : st.mtime);
		if (r < 0) return r;
	}
	bump();
	return 0;
}

static int entry_path(unsigned dir, const char *name, char **out) {
	const char *dpath;
	if (!name) name = "undefined";
	if (!name[0] || strcmp(name, ".") == 0 || strcmp(name, "..") == 0 || strchr(name, '/')) return -VIBE_EINVAL;
	if (strlen(name) > 255) return -VIBE_ENAMETOOLONG;
	dpath = path_of(dir);
	if (!dpath) return -VIBE_ENOENT;
	*out = vk_join(dpath, name);
	return 0;
}

// lstat (), with a missing entry as "none"
static int exists(const char *path, VkStat *st, int *found) {
	int r = g_lstat(path, st);
	*found = r == 0;
	if (r == -VIBE_ENOENT || r == -VIBE_ENOTDIR) return 0;
	return r;
}

static int is_empty_dir(const char *path, int *empty) {
	VkStrs names = {0};
	int r = g_readdir(path, &names);
	*empty = names.n == 0;
	vk_strs_free(&names);
	return r;
}

// ---- operations

void vk_vfs_reset(void) {
	while (nhandles) {
		VkHandle *hd = handles[--nhandles];
		free(hd->dir);
		free(hd->pids);
		free(hd);
	}
	while (nfiles) file_free(files[--nfiles]);
	while (norphans) file_free(orphans[--norphans]);
	while (ninos) free(inos[--ninos].path);
	next_ino = 16;
	next_handle = 1;
	gen = 0;
	vk_mem_reset();
	home_ino = ino_of(VIBE_HOME);
	tmp_ino = ino_of(VIBE_TMP);
}

int vk_vfs_flush(void) {
	size_t i;
	int first = 0;
	for (i = 0; i < nfiles; i++) {
		int r = flush_file(files[i]);
		if (r < 0 && !first) first = r;
	}
	// what a flush leaves with no handle is let go, as release () would
	for (i = nfiles; i-- > 0;) {
		if (files[i]->refs == 0 && !files[i]->dirty) {
			VkFile *f = files[i];
			list_remove(files, &nfiles, f);
			file_free(f);
		}
	}
	return first;
}

int vk_vfs_dirty(void) {
	size_t i;
	for (i = 0; i < nfiles; i++)
		if (files[i]->dirty) return 1;
	return 0;
}

unsigned vk_vfs_gen(void) { return gen; }
unsigned vk_vfs_reloads(void) { return reloads; }

int vk_vfs_flush_path(const char *path) {
	size_t i;
	int first = 0;
	for (i = 0; i < nfiles; i++) {
		int r;
		if (!files[i]->dirty || !vk_under(files[i]->path, path)) continue;
		r = flush_file(files[i]);
		if (r < 0 && !first) first = r;
	}
	return first;
}

// a change someone else made to the store, as the layout's subscribe ()
// in nativeFs.ts takes it: new numbers for moved paths, open files of
// removed paths unlinked, a reload for open files written elsewhere
void vk_vfs_outside(int type, const char *path, const char *previous) {
	VkFile *f;
	size_t i;
	if (!mount_of(path) && !(previous && mount_of(previous))) return;
	bump();
	if (type == VK_OUTSIDE_RENAME && previous) {
		move_inos(previous, path);
		move_files(previous, path);
		return;
	}
	if (type == VK_OUTSIDE_RM) {
		for (i = nfiles; i-- > 0;)
			if (vk_under(files[i]->path, path)) unlink_file(files[i]);
		drop_inos(path);
		return;
	}
	f = file_get(path);
	if (f && f->loaded && !f->dirty) f->stale = 1;
}
unsigned vk_vfs_home_ino(void) { return home_ino; }
unsigned vk_vfs_tmp_ino(void) { return tmp_ino; }

int vk_vfs_lookup(unsigned dir, const char *name, VibeAttr *out) {
	const char *dpath = path_of(dir);
	char *path;
	int r;
	if (!dpath) return -VIBE_ENOENT;
	if (name && strcmp(name, ".") == 0) return attr_at(dpath, out);
	if (name && strcmp(name, "..") == 0) {
		char *parent = vk_parent(dpath);
		r = attr_at(parent, out);
		free(parent);
		return r;
	}
	r = entry_path(dir, name, &path);
	if (r < 0) return r;
	r = attr_at(path, out);
	free(path);
	return r;
}

int vk_vfs_getattr(unsigned ino, VibeAttr *out) {
	VkFile *orphan = orphan_get(ino);
	const char *path;
	if (orphan) {
		orphan_attr(orphan, out);
		return 0;
	}
	path = path_of(ino);
	if (!path) return -VIBE_ENOENT;
	return attr_at(path, out);
}

int vk_vfs_setattr(unsigned ino, const VkSet *set, VibeAttr *out) {
	VkFile *orphan = orphan_get(ino);
	const char *p;
	char *path;
	int r;
	if (orphan) {
		r = set_attrs(0, orphan, set);
		if (r < 0) return r;
		orphan_attr(orphan, out);
		return 0;
	}
	p = path_of(ino);
	if (!p) return -VIBE_ENOENT;
	path = vk_strdup(p);
	r = set_attrs(path, file_get(path), set);
	if (r == 0) r = attr_at(path, out);
	free(path);
	return r;
}

static int make_entry(unsigned dir, const char *name, char **out) {
	VkStat st;
	char *path, *parent;
	int found, r = entry_path(dir, name, &path);
	if (r < 0) return r;
	parent = vk_parent(path);
	r = g_lstat(parent, &st);
	free(parent);
	if (r == 0 && (st.mode & VIBE_S_IFMT) != VIBE_S_IFDIR) r = -VIBE_ENOTDIR;
	if (r == 0) r = exists(path, &st, &found);
	if (r == 0 && found) r = -VIBE_EEXIST;
	if (r < 0) {
		free(path);
		return r;
	}
	*out = path;
	return 0;
}

int vk_vfs_mknod(unsigned dir, const char *name, double mode, VibeAttr *out) {
	char *path;
	unsigned m = (unsigned)vk_to_int32(mode);
	unsigned perms = m & 07777 & ~(unsigned)UMASK;
	int r = make_entry(dir, name, &path);
	if (r < 0) return r;
	if ((m & VIBE_S_IFMT) == VIBE_S_IFDIR) {
		r = g_mkdir(path, m & 07777);
	} else if ((m & VIBE_S_IFMT) == VIBE_S_IFREG || (m & VIBE_S_IFMT) == 0) {
		r = g_write(path, (const unsigned char *)"", 0);
		if (r == 0 && perms != 0644) r = g_chmod(path, perms);
	} else {
		r = -VIBE_EPERM;
	}
	if (r == 0) {
		bump();
		r = attr_at(path, out);
	}
	free(path);
	return r;
}

int vk_vfs_symlink(unsigned dir, const char *name, const char *target, VibeAttr *out) {
	char *path;
	int r = make_entry(dir, name, &path);
	if (r < 0) return r;
	r = g_symlink(target ? target : "undefined", path);
	if (r == 0) {
		bump();
		r = attr_at(path, out);
	}
	free(path);
	return r;
}

int vk_vfs_readlink(unsigned ino, char **target) {
	const char *path = path_of(ino);
	VkStat st;
	int r;
	if (!path) return -VIBE_ENOENT;
	r = g_lstat(path, &st);
	if (r < 0) return r;
	if ((st.mode & VIBE_S_IFMT) != VIBE_S_IFLNK) return -VIBE_EINVAL;
	return g_readlink(path, target);
}

int vk_vfs_unlink(unsigned dir, const char *name) {
	char *path;
	VkStat st;
	VkFile *open;
	int r = entry_path(dir, name, &path);
	if (r < 0) return r;
	r = g_lstat(path, &st);
	if (r == 0 && (st.mode & VIBE_S_IFMT) == VIBE_S_IFDIR) r = -VIBE_EISDIR;
	if (r == 0) {
		open = file_get(path);
		if (open) {
			load(open);
			unlink_file(open);
		}
		r = g_rm(path, 0);
	}
	if (r == 0) {
		drop_inos(path);
		bump();
	}
	free(path);
	return r;
}

int vk_vfs_rmdir(unsigned dir, const char *name) {
	char *path;
	VkStat st;
	int empty;
	int r = entry_path(dir, name, &path);
	if (r < 0) return r;
	if (strcmp(path, VIBE_HOME) == 0 || strcmp(path, VIBE_TMP) == 0) r = -VIBE_EBUSY;
	if (r == 0) r = g_lstat(path, &st);
	if (r == 0 && (st.mode & VIBE_S_IFMT) != VIBE_S_IFDIR) r = -VIBE_ENOTDIR;
	if (r == 0) r = is_empty_dir(path, &empty);
	if (r == 0 && !empty) r = -VIBE_ENOTEMPTY;
	if (r == 0) r = g_rm(path, 0);
	if (r == 0) {
		drop_inos(path);
		bump();
	}
	free(path);
	return r;
}

int vk_vfs_rename(unsigned odir, const char *oname, unsigned ndir, const char *nname, int no_replace) {
	char *from = 0, *to = 0;
	VkStat source, target;
	int found = 0, source_dir;
	int r = entry_path(odir, oname, &from);
	if (r == 0) r = entry_path(ndir, nname, &to);
	if (r == 0 && strcmp(mount_of(from), mount_of(to)) != 0) r = -VIBE_EXDEV;
	if (r == 0 && (strcmp(from, VIBE_HOME) == 0 || strcmp(from, VIBE_TMP) == 0)) r = -VIBE_EBUSY;
	if (r == 0) r = g_lstat(from, &source);
	if (r < 0) goto done;
	if (strcmp(from,to)==0) { if(no_replace)r=-VIBE_EEXIST; goto done; }
	source_dir = (source.mode & VIBE_S_IFMT) == VIBE_S_IFDIR;
	if (source_dir && vk_under(to, from)) {
		r = -VIBE_EINVAL;
		goto done;
	}
	r = exists(to, &target, &found);
	if (r == 0 && found) {
		if(no_replace){r=-VIBE_EEXIST;goto done;}
		int target_dir = (target.mode & VIBE_S_IFMT) == VIBE_S_IFDIR;
		if (source_dir && !target_dir) r = -VIBE_ENOTDIR;
		else if (!source_dir && target_dir) r = -VIBE_EISDIR;
		else if (target_dir) {
			int empty;
			r = is_empty_dir(to, &empty);
			if (r == 0 && !empty) r = -VIBE_ENOTEMPTY;
		}
	}
	if (r < 0) goto done;
	flush_path(from);
	{
		VkFile *replaced = file_get(to);
		if (replaced) {
			load(replaced);
			unlink_file(replaced);
		}
	}
	// the memory store replaces nothing on rename
	if (found && strcmp(mount_of(to), VIBE_TMP) == 0) r = g_rm(to, 1);
	if (r == 0) r = g_rename(from, to, no_replace);
	if (r == 0) {
		move_inos(from, to);
		move_files(from, to);
		bump();
	}
done:
	free(from);
	free(to);
	return r;
}

int vk_vfs_readdir(unsigned ino, VkDirFn fn, void *user) {
	const char *p = path_of(ino);
	char *path;
	VkStrs names = {0};
	size_t i;
	int r;
	if (!p) return -VIBE_ENOENT;
	path = vk_strdup(p);
	r = g_readdir(path, &names);
	for (i = 0; r == 0 && i < names.n; i++) {
		VibeAttr attr;
		char *child = vk_join(path, names.v[i]);
		// removed while listing
		if (attr_at(child, &attr) == 0) r = fn(user, names.v[i], &attr);
		free(child);
	}
	vk_strs_free(&names);
	free(path);
	return r;
}

int vk_vfs_open(int pid, unsigned ino, int flags) {
	VkFile *orphan = orphan_get(ino);
	const char *p;
	VkStat st;
	int h = next_handle++;
	int r;
	if (orphan) {
		orphan->refs++;
		handle_new(h, orphan, 0, flags, pid);
		return h;
	}
	p = path_of(ino);
	if (!p) return -VIBE_ENOENT;
	r = g_lstat(p, &st);
	if (r < 0) return r;
	if ((st.mode & VIBE_S_IFMT) == VIBE_S_IFDIR) {
		if ((flags & VIBE_O_ACCMODE) != VIBE_O_RDONLY) return -VIBE_EISDIR;
		handle_new(h, 0, p, flags, pid);
		return h;
	}
	if ((st.mode & VIBE_S_IFMT) != VIBE_S_IFREG) return -VIBE_EINVAL;
	{
		VkFile *f = file_at(p, &st);
		f->refs++;
		handle_new(h, f, 0, flags, pid);
	}
	return h;
}

void vk_vfs_close(int pid, int h) { close_handle(h, pid); }

int vk_vfs_hold(int h, int pid) {
	VkHandle *hd = handle_find(h);
	if (!hd) return 0;
	hold_pid(hd, pid);
	return 1;
}

void vk_vfs_release_all(int pid) {
	size_t i;
	for (i = nhandles; i-- > 0;)
		if (i < nhandles && holds(handles[i], pid)) close_handle(handles[i]->h, pid);
}

int vk_vfs_read(int pid, int h, int len, double pos, unsigned char **data, double *start) {
	VkHandle *hd;
	VkFile *f;
	double s, e;
	size_t n;
	int implicit = !(pos >= 0);
	int r = handle_of(h, pid, &hd);
	*data = 0;
	if (r < 0) return r;
	if ((hd->flags & VIBE_O_ACCMODE) == VIBE_O_WRONLY) return -VIBE_EBADF;
	r = ready_file(hd, &f);
	if (r < 0) return r;
	s = implicit ? hd->pos : pos;
	e = s + (len > 0 ? len : 0);
	if (e > (double)f->size) e = (double)f->size;
	n = s >= (double)f->size ? 0 : (size_t)(e - s);
	*data = vk_alloc(n);
	if (n) memcpy(*data, f->data + (size_t)s, n);
	if (implicit) hd->pos = s + (double)n;
	*start = s;
	return (int)n;
}

int vk_vfs_write(int pid, int h, const unsigned char *data, size_t n, double pos, double *start) {
	VkHandle *hd;
	VkFile *f;
	double s;
	int implicit = !(pos >= 0);
	int r = handle_of(h, pid, &hd);
	if (r < 0) return r;
	if ((hd->flags & VIBE_O_ACCMODE) == VIBE_O_RDONLY) return -VIBE_EBADF;
	r = ready_file(hd, &f);
	if (r < 0) return r;
	s = (hd->flags & VIBE_O_APPEND) ? (double)f->size : implicit ? hd->pos : pos;
	r = ensure_capacity(f, s + (double)n);
	if (r < 0) return r;
	if ((size_t)s > f->size) memset(f->data + f->size, 0, (size_t)s - f->size);
	if (n) memcpy(f->data + (size_t)s, data, n);
	if ((size_t)s + n > f->size) f->size = (size_t)s + n;
	f->mtime = vk_now_ms();
	f->dirty = 1;
	bump();
	if (implicit || (hd->flags & VIBE_O_APPEND)) hd->pos = s + (double)n;
	*start = s;
	return (int)n;
}

int vk_vfs_seek(int pid, int h, double offset, double whence, double *pos) {
	VkHandle *hd;
	double base = 0, p;
	int r = handle_of(h, pid, &hd);
	if (r < 0) return r;
	if (whence == 1) base = hd->pos;
	else if (whence == 2) {
		if (hd->file) {
			VkFile *f;
			r = ready_file(hd, &f);
			if (r < 0) return r;
			base = (double)f->size;
		}
	} else if (whence != 0) return -VIBE_EINVAL;
	p = base + offset;
	if (!(p >= 0)) return -VIBE_EINVAL;
	hd->pos = p;
	*pos = p;
	return 0;
}

int vk_vfs_fsync(int pid,int h) {
	VkHandle *hd;
	int r=handle_of(h,pid,&hd);
	if(r<0)return r;
	return hd->file?flush_file(hd->file):0;
}
int vk_vfs_fallocate(int pid,int h,double mode,double offset,double length) {
	VkHandle *hd;
	VkFile *f;
	size_t old;
	double mtime,end=offset+length;
	int r=handle_of(h,pid,&hd);
	if(r<0)return r;
	if(mode!=0||hd->dir)return -VIBE_ENOTSUP;
	if((hd->flags & VIBE_O_ACCMODE)==VIBE_O_RDONLY)return -VIBE_EBADF;
	if(!(offset>=0&&length>0&&end<=9007199254740991.0&&floor(offset)==offset&&floor(length)==length))return -VIBE_EINVAL;
	r=ready_file(hd,&f);if(r<0)return r;
	r=flush_file(f);if(r<0)return r;
	if(end<=f->size)return 0;
	old=f->size;mtime=f->mtime;
	r=truncate_file(f,end);if(r<0)return r;
	memset(f->data+old,0,f->size-old);
	r=flush_file(f);
	if(r<0){f->size=old;f->mtime=mtime;f->dirty=0;bump();}
	return r;
}

int vk_vfs_hstat(int pid, int h, VibeAttr *out) {
	VkHandle *hd;
	VkFile *f;
	VkStat st;
	int r = handle_of(h, pid, &hd);
	if (r < 0) return r;
	if (hd->dir) return attr_at(hd->dir, out);
	r = ready_file(hd, &f);
	if (r < 0) return r;
	if (f->unlinked) {
		orphan_attr(f, out);
		return 0;
	}
	r = g_lstat(f->path, &st);
	if (r < 0) return r;
	return attr_of(f->path, &st, f, out);
}

int vk_vfs_hsetattr(int pid, int h, const VkSet *set, VibeAttr *out) {
	VkHandle *hd;
	VkFile *f;
	VkStat st;
	char *path;
	int r = handle_of(h, pid, &hd);
	if (r < 0) return r;
	if (set->has_size && (hd->flags & VIBE_O_ACCMODE) == VIBE_O_RDONLY) return -VIBE_EINVAL;
	if (hd->dir) {
		path = vk_strdup(hd->dir);
		r = set_attrs(path, 0, set);
		if (r == 0) r = attr_at(path, out);
		free(path);
		return r;
	}
	f = hd->file;
	path = f->unlinked ? 0 : vk_strdup(f->path);
	r = set_attrs(path, f, set);
	free(path);
	if (r < 0) return r;
	if (f->unlinked) {
		orphan_attr(f, out);
		return 0;
	}
	r = g_lstat(f->path, &st);
	if (r < 0) return r;
	return attr_of(f->path, &st, f, out);
}

int vk_vfs_adopt(int pid, int h, VibeAttr *attr, char **path, int *flags, double *pos, const char **root) {
	VkHandle *hd;
	const char *p;
	int r = handle_of(h, pid, &hd);
	if (r < 0) return r;
	p = hd->dir ? hd->dir : hd->file->path;
	if (hd->file && hd->file->unlinked) {
		orphan_attr(hd->file, attr);
	} else if (hd->file) {
		VkStat st;
		r = g_lstat(p, &st);
		if (r < 0) return r;
		attr_of(p, &st, hd->file, attr);
	} else {
		r = attr_at(p, attr);
		if (r < 0) return r;
	}
	*path = vk_strdup(p);
	*flags = hd->flags;
	*pos = hd->pos;
	*root = mount_of(p)[0] ? mount_of(p) : VIBE_HOME;
	return 0;
}

void vk_attr_json(VkBuf *b, const VibeAttr *a) {
	vk_buf_puts(b, "{\"ino\":");
	vk_buf_num(b, a->ino);
	vk_buf_puts(b, ",\"mode\":");
	vk_buf_num(b, a->mode);
	vk_buf_puts(b, ",\"nlink\":");
	vk_buf_num(b, a->nlink);
	vk_buf_puts(b, ",\"uid\":");
	vk_buf_num(b, a->uid);
	vk_buf_puts(b, ",\"gid\":");
	vk_buf_num(b, a->gid);
	vk_buf_puts(b, ",\"size\":");
	vk_buf_num(b, (double)a->size);
	vk_buf_puts(b, ",\"atime\":");
	vk_buf_num(b, a->atime);
	vk_buf_puts(b, ",\"mtime\":");
	vk_buf_num(b, a->mtime);
	vk_buf_puts(b, ",\"ctime\":");
	vk_buf_num(b, a->ctime);
	vk_buf_puts(b, ",\"g\":");
	vk_buf_num(b, a->gen);
	if (a->has_target) {
		vk_buf_puts(b, ",\"target\":");
		vk_buf_jstr(b, a->target);
	}
	vk_buf_putc(b, '}');
}
