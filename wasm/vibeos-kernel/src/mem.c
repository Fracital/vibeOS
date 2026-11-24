// /tmp: Dusk's memory store (createVFS in @nightnetwork/dusk's host/vfs.ts)
// and the per-path metadata src/dom/guestVfs.ts keeps beside it.
//
// The store keeps files and directories in two insertion-ordered maps, and a
// listing is every file's first component under the directory followed by
// every directory's, in that order. Replacing a file keeps its place; a rename
// moves it to the end. Symbolic links are files holding the target, with the
// target recorded in the metadata.

#include "vk.h"

#include <stdlib.h>
#include <string.h>

typedef struct MemFile {
	char *path;
	unsigned char *data;
	size_t n;
	double atime;
	double mtime;
	double ctime;
} MemFile;

typedef struct MemDir {
	char *path;
	double atime;
	double mtime;
	double ctime;
} MemDir;

typedef struct MetaEntry {
	char *path;
	VkMeta meta;
} MetaEntry;

static MemFile *files;
static size_t nfiles, capfiles;
static MemDir *dirs;
static size_t ndirs, capdirs;
static MetaEntry *metas;
static size_t nmetas, capmetas;
static double last_stamp;

// timestamp (): never the same twice, never backwards
static double stamp(void) {
	double now = vk_now_ms();
	last_stamp = now > last_stamp + 1 ? now : last_stamp + 1;
	return last_stamp;
}

static long find_file(const char *path) {
	size_t i;
	for (i = 0; i < nfiles; i++)
		if (strcmp(files[i].path, path) == 0) return (long)i;
	return -1;
}

static long find_dir(const char *path) {
	size_t i;
	for (i = 0; i < ndirs; i++)
		if (strcmp(dirs[i].path, path) == 0) return (long)i;
	return -1;
}

static void drop_file(size_t i) {
	free(files[i].path);
	free(files[i].data);
	memmove(&files[i], &files[i + 1], (nfiles - i - 1) * sizeof *files);
	nfiles--;
}

static void drop_dir(size_t i) {
	free(dirs[i].path);
	memmove(&dirs[i], &dirs[i + 1], (ndirs - i - 1) * sizeof *dirs);
	ndirs--;
}

static void add_file(char *path, unsigned char *data, size_t n) {
	if (nfiles == capfiles) {
		capfiles = capfiles ? capfiles * 2 : 16;
		files = vk_realloc(files, capfiles * sizeof *files);
	}
	files[nfiles].path = path;
	files[nfiles].data = data;
	files[nfiles].n = n;
	files[nfiles].atime = files[nfiles].mtime = files[nfiles].ctime = stamp();
	nfiles++;
}

static void add_dir(char *path) {
	if (ndirs == capdirs) {
		capdirs = capdirs ? capdirs * 2 : 16;
		dirs = vk_realloc(dirs, capdirs * sizeof *dirs);
	}
	dirs[ndirs].path = path;
	dirs[ndirs].atime = dirs[ndirs].mtime = dirs[ndirs].ctime = stamp();
	ndirs++;
}

void vk_mem_reset(void) {
	while (nfiles) drop_file(nfiles - 1);
	while (ndirs) drop_dir(ndirs - 1);
	while (nmetas) {
		nmetas--;
		free(metas[nmetas].path);
		vk_meta_clear(&metas[nmetas].meta);
	}
	// what createLayoutBackend () seeds that /tmp depends on
	add_dir(vk_strdup("/"));
	add_dir(vk_strdup("/tmp"));
}

// ensureDir (): the root or a known directory
static int dir_exists(const char *path) { return strcmp(path, "/") == 0 || find_dir(path) >= 0; }

int vk_mem_stat(const char *path, int *is_dir, uint64_t *size, double times[3]) {
	long i = find_file(path);
	if (i >= 0) {
		*is_dir = 0;
		*size = files[i].n;
		times[0] = files[i].atime;
		times[1] = files[i].mtime;
		times[2] = files[i].ctime;
		return 0;
	}
	i = find_dir(path);
	if (i >= 0) {
		*is_dir = 1;
		*size = 0;
		times[0] = dirs[i].atime;
		times[1] = dirs[i].mtime;
		times[2] = dirs[i].ctime;
		return 0;
	}
	return -VIBE_ENOENT;
}

int vk_mem_read(const char *path, unsigned char **data, size_t *n) {
	long i = find_file(path);
	if (i < 0) return -VIBE_ENOENT;
	*data = vk_alloc(files[i].n);
	memcpy(*data, files[i].data, files[i].n);
	*n = files[i].n;
	return 0;
}

int vk_mem_write(const char *path, const unsigned char *data, size_t n) {
	char *parent = vk_parent(path);
	unsigned char *copy;
	long i;
	int ok = dir_exists(parent);
	free(parent);
	if (!ok) return -VIBE_ENOENT;
	copy = vk_alloc(n);
	if (n) memcpy(copy, data, n);
	i = find_file(path);
	if (i >= 0) {
		free(files[i].data);
		files[i].data = copy;
		files[i].n = n;
		files[i].mtime = files[i].ctime = stamp();
		return 0;
	}
	add_file(vk_strdup(path), copy, n);
	return 0;
}

int vk_mem_mkdir(const char *path) {
	char *parent = vk_parent(path);
	int ok = dir_exists(parent);
	free(parent);
	if (!ok) return -VIBE_ENOENT;
	if (find_dir(path) < 0) add_dir(vk_strdup(path));
	return 0;
}

static int strictly_under(const char *path, const char *prefix) {
	size_t n = strlen(prefix);
	return strncmp(path, prefix, n) == 0 && path[n] == '/';
}

void vk_mem_rm(const char *path) {
	size_t i;
	long at = find_file(path);
	if (at >= 0) drop_file((size_t)at);
	at = find_dir(path);
	if (at >= 0) drop_dir((size_t)at);
	for (i = nfiles; i-- > 0;)
		if (strictly_under(files[i].path, path)) drop_file(i);
	for (i = ndirs; i-- > 0;)
		if (strictly_under(dirs[i].path, path)) drop_dir(i);
}

int vk_mem_rename(const char *from, const char *to) {
	long at = find_file(from);
	char *parent;
	int ok;
	size_t i;
	if (at >= 0) {
		MemFile f = files[at];
		parent = vk_parent(to);
		ok = dir_exists(parent);
		free(parent);
		if (!ok) return -VIBE_ENOENT;
		memmove(&files[at], &files[at + 1], (nfiles - (size_t)at - 1) * sizeof *files);
		nfiles--;
		free(f.path);
		f.path = vk_strdup(to);
		at = find_file(to);
		if (at >= 0) {
			free(files[at].data);
			files[at].data = f.data;
			files[at].n = f.n;
			files[at].atime = f.atime;
			files[at].mtime = f.mtime;
			files[at].ctime = f.ctime;
			free(f.path);
		} else {
			if (nfiles == capfiles) {
				capfiles = capfiles ? capfiles * 2 : 16;
				files = vk_realloc(files, capfiles * sizeof *files);
			}
			files[nfiles++] = f;
		}
		return 0;
	}
	if (find_dir(from) < 0) return -VIBE_ENOENT;
	if (strcmp(to, from) == 0 || strictly_under(to, from)) return -VIBE_EINVAL;
	parent = vk_parent(to);
	ok = dir_exists(parent);
	free(parent);
	if (!ok) return -VIBE_ENOENT;
	// every moved entry leaves its place and is added again at the end, in
	// order (a stable partition: the entries that stay, then the moved ones)
	{
		MemFile *keep = vk_alloc((nfiles ? nfiles : 1) * sizeof *keep);
		MemFile *move = vk_alloc((nfiles ? nfiles : 1) * sizeof *move);
		size_t nk = 0, nm = 0;
		for (i = 0; i < nfiles; i++) {
			if (strictly_under(files[i].path, from)) {
				char *next = vk_rebase(files[i].path, from, to);
				free(files[i].path);
				files[i].path = next;
				move[nm++] = files[i];
			} else {
				keep[nk++] = files[i];
			}
		}
		memcpy(files, keep, nk * sizeof *files);
		memcpy(files + nk, move, nm * sizeof *files);
		free(keep);
		free(move);
	}
	{
		MemDir *keep = vk_alloc((ndirs ? ndirs : 1) * sizeof *keep);
		MemDir *move = vk_alloc((ndirs ? ndirs : 1) * sizeof *move);
		size_t nk = 0, nm = 0;
		for (i = 0; i < ndirs; i++) {
			if (vk_under(dirs[i].path, from)) {
				char *next = vk_rebase(dirs[i].path, from, to);
				free(dirs[i].path);
				dirs[i].path = next;
				move[nm++] = dirs[i];
			} else {
				keep[nk++] = dirs[i];
			}
		}
		memcpy(dirs, keep, nk * sizeof *dirs);
		memcpy(dirs + nk, move, nm * sizeof *dirs);
		free(keep);
		free(move);
	}
	return 0;
}

// first component of path below prefix ("/tmp/" for "/tmp"), appended once
static void add_first(VkStrs *names, const char *path, const char *prefix) {
	size_t n = strlen(prefix);
	const char *rest;
	const char *slash;
	char *name;
	if (strncmp(path, prefix, n) != 0) return;
	rest = path + n;
	slash = strchr(rest, '/');
	name = slash ? vk_strndup(rest, (size_t)(slash - rest)) : vk_strdup(rest);
	if (!vk_strs_has(names, name)) vk_strs_push(names, name);
	free(name);
}

int vk_mem_readdir(const char *path, VkStrs *names) {
	char *prefix;
	size_t i;
	if (find_dir(path) < 0 && strcmp(path, "/") != 0) return -VIBE_ENOTDIR;
	prefix = strcmp(path, "/") == 0 ? vk_strdup("/") : vk_join(path, "");
	for (i = 0; i < nfiles; i++) add_first(names, files[i].path, prefix);
	for (i = 0; i < ndirs; i++)
		if (strcmp(dirs[i].path, path) != 0) add_first(names, dirs[i].path, prefix);
	free(prefix);
	return 0;
}

// ---- guestVfs.ts's meta map

void vk_meta_clear(VkMeta *m) {
	free(m->target);
	memset(m, 0, sizeof *m);
}

VkMeta *vk_meta_get(const char *path) {
	size_t i;
	for (i = 0; i < nmetas; i++)
		if (strcmp(metas[i].path, path) == 0) return &metas[i].meta;
	return 0;
}

VkMeta *vk_meta_put(const char *path) {
	VkMeta *m = vk_meta_get(path);
	if (m) return m;
	if (nmetas == capmetas) {
		capmetas = capmetas ? capmetas * 2 : 16;
		metas = vk_realloc(metas, capmetas * sizeof *metas);
	}
	metas[nmetas].path = vk_strdup(path);
	memset(&metas[nmetas].meta, 0, sizeof metas[nmetas].meta);
	return &metas[nmetas++].meta;
}

void vk_meta_forget(const char *path) {
	size_t i;
	for (i = nmetas; i-- > 0;) {
		if (!vk_under(metas[i].path, path)) continue;
		free(metas[i].path);
		vk_meta_clear(&metas[i].meta);
		memmove(&metas[i], &metas[i + 1], (nmetas - i - 1) * sizeof *metas);
		nmetas--;
	}
}

void vk_meta_move(const char *from, const char *to) {
	size_t i;
	vk_meta_forget(to);
	for (i = 0; i < nmetas; i++) {
		char *next;
		if (!vk_under(metas[i].path, from)) continue;
		next = vk_rebase(metas[i].path, from, to);
		free(metas[i].path);
		metas[i].path = next;
	}
}
