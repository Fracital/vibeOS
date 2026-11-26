// Internal interfaces of the C kernel. Layers, bottom up, each the C side
// of one JS file:
//
//  driver_*.c   the store's directory (OPFS on the web, a directory on
//               the host): files, directories, a lock
//  gfs.c        src/dom/guestFs.ts: the persistent store and its inode journal
//  mem.c        Dusk's memory store (createMemoryBackend), and the /tmp
//               metadata src/dom/guestVfs.ts keeps beside it
//  vfs.c        src/dom/guestVfs.ts and src/dom/nativeFs.ts as uid 1000:
//               permissions, inode numbers, open files, handles
//  kfs.c        the wire form of nativeFs.ts's request ()
//  path.c       the path API, a client of vfs.c the way vibeos-kfd.js and
//               Emscripten's FS are clients of nativeFs.ts
#ifndef VK_H
#define VK_H

#include "vibeos_kernel.h"

#include <stddef.h>
#include <stdint.h>

// ---- util.c

void *vk_alloc(size_t n);
void *vk_realloc(void *p, size_t n);
char *vk_strdup(const char *s);
char *vk_strndup(const char *s, size_t n);
char *vk_join(const char *dir, const char *name);
char *vk_parent(const char *path);
const char *vk_base(const char *path);
int vk_under(const char *path, const char *prefix);
char *vk_norm(const char *path);
char *vk_rebase(const char *path, const char *from, const char *to);
double vk_now_ms(void);
// ToInt32 (), as JS bit operators take a number
int32_t vk_to_int32(double v);

typedef struct VkBuf {
	unsigned char *p;
	size_t n;
	size_t cap;
} VkBuf;

void vk_buf_put(VkBuf *b, const void *data, size_t n);
void vk_buf_puts(VkBuf *b, const char *s);
void vk_buf_putc(VkBuf *b, char c);
void vk_buf_num(VkBuf *b, double v);
void vk_buf_jstr(VkBuf *b, const char *s);
char *vk_buf_cstr(VkBuf *b);
void vk_buf_free(VkBuf *b);

typedef struct VkStrs {
	char **v;
	size_t n;
	size_t cap;
} VkStrs;

void vk_strs_push(VkStrs *s, const char *str);
int vk_strs_has(const VkStrs *s, const char *str);
void vk_strs_sort(VkStrs *s);
void vk_strs_free(VkStrs *s);

// ---- json.c

enum { VK_JNULL, VK_JBOOL, VK_JNUM, VK_JSTR, VK_JARR, VK_JOBJ };

typedef struct VkJson {
	int type;
	double num;
	char *str;
	// the string's bytes, which may hold a NUL
	size_t len;
	size_t n;
	char **keys;
	struct VkJson *kids;
} VkJson;

VkJson *vk_json_parse(const char *text, size_t n);
void vk_json_free(VkJson *j);
VkJson *vk_json_get(VkJson *obj, const char *key);

// ---- the store's directory (driver_posix.c, driver_web.c)
//
// Paths are the store's own ("/" is its root). Errors are negative errnos.

enum { VK_NONE = 0, VK_FILE = 1, VK_DIR = 2 };

int vk_drv_open(const char *root, const char *lock);
void vk_drv_close(void);
// what PATH is: VK_NONE also when a parent is missing or is a file
int vk_drv_kind(const char *path, int *kind, uint64_t *size, double *mtime);
int vk_drv_read(const char *path, unsigned char **data, size_t *n);
int vk_drv_write(const char *path, const unsigned char *data, size_t n);
int vk_drv_mkdir(const char *path);
int vk_drv_remove(const char *path, int recursive);
int vk_drv_list(const char *path, VkStrs *names);
// a file's bytes or a directory tree to TO, then FROM removed (guestFs.ts's rename)
int vk_drv_move(const char *from, const char *to, int is_dir, int replace);
int vk_drv_lock(int exclusive);
void vk_drv_unlock(void);
void vk_drv_token(char *out, size_t n);

// ---- gfs.c (src/dom/guestFs.ts)

typedef struct VkStat {
	unsigned mode;
	unsigned uid;
	unsigned gid;
	unsigned nlink;
	uint64_t size;
	double atime;
	double mtime;
	double ctime;
} VkStat;

int vk_gfs_mount(const char *root, const char *lock);
void vk_gfs_unmount(void);
int vk_gfs_lstat(const char *path, VkStat *st);
int vk_gfs_read(const char *path, unsigned char **data, size_t *n);
int vk_gfs_write(const char *path, const unsigned char *data, size_t n);
int vk_gfs_mkdir(const char *path);
int vk_gfs_rm(const char *path, int recursive);
int vk_gfs_rename(const char *from, const char *to, int no_replace);
int vk_gfs_symlink(const char *target, const char *path);
int vk_gfs_readlink(const char *path, char **target);
int vk_gfs_chmod(const char *path, unsigned mode);
int vk_gfs_utimes(const char *path, double atime, double mtime);
int vk_gfs_readdir(const char *path, VkStrs *names);
// the journal as last loaded, without the lock (cachedInodes ())
int vk_gfs_cached(const char *path, unsigned *mode, int *has_mode, unsigned *uid, unsigned *gid, const char **target);

// ---- mem.c (Dusk's memory store and guestVfs.ts's meta map)

void vk_mem_reset(void);
// times: atime, mtime, ctime
int vk_mem_stat(const char *path, int *is_dir, uint64_t *size, double times[3]);
int vk_mem_read(const char *path, unsigned char **data, size_t *n);
int vk_mem_write(const char *path, const unsigned char *data, size_t n);
int vk_mem_mkdir(const char *path);
void vk_mem_rm(const char *path);
int vk_mem_rename(const char *from, const char *to);
int vk_mem_readdir(const char *path, VkStrs *names);

typedef struct VkMeta {
	int has_mode;
	unsigned mode;
	int has_owner;
	unsigned uid;
	unsigned gid;
	char *target;
	// atimeMs and mtimeMs, set together by utimes
	int has_times;
	double atime;
	double mtime;
	// ctimeMs, 0 when unset (stat takes the larger of it and the store's)
	double ctime;
} VkMeta;

VkMeta *vk_meta_get(const char *path);
VkMeta *vk_meta_put(const char *path);
void vk_meta_clear(VkMeta *m);
void vk_meta_forget(const char *path);
void vk_meta_move(const char *from, const char *to);

// ---- vfs.c (src/dom/nativeFs.ts over src/dom/guestVfs.ts)

// operation numbers of vibeos-kfd.js (VKFILES.OP)
enum {
	VK_OP_LOOKUP = 1,
	VK_OP_GETATTR = 2,
	VK_OP_SETATTR = 3,
	VK_OP_MKNOD = 4,
	VK_OP_SYMLINK = 5,
	VK_OP_READLINK = 6,
	VK_OP_UNLINK = 7,
	VK_OP_RMDIR = 8,
	VK_OP_RENAME = 9,
	VK_OP_READDIR = 10,
	VK_OP_OPEN = 11,
	VK_OP_CLOSE = 12,
	VK_OP_READ = 13,
	VK_OP_WRITE = 14,
	VK_OP_SEEK = 15,
	VK_OP_HSTAT = 16,
	VK_OP_HSETATTR = 17,
	VK_OP_ADOPT = 18,
	VK_OP_FSYNC = 21,
	VK_OP_FALLOCATE = 22
};

typedef struct VkSet {
	int has_mode;
	double mode;
	int has_size;
	double size;
	int has_atime;
	double atime;
	int has_mtime;
	double mtime;
} VkSet;

typedef int (*VkDirFn)(void *user, const char *name, const VibeAttr *attr);

void vk_vfs_reset(void);
int vk_vfs_flush(void);
int vk_vfs_dirty(void);
unsigned vk_vfs_gen(void);
unsigned vk_vfs_reloads(void);
int vk_vfs_flush_path(const char *path);
enum { VK_OUTSIDE_CHANGE = 0, VK_OUTSIDE_RENAME = 1, VK_OUTSIDE_RM = 2 };
void vk_vfs_outside(int type, const char *path, const char *previous);
unsigned vk_vfs_home_ino(void);
unsigned vk_vfs_tmp_ino(void);
int vk_vfs_lookup(unsigned dir, const char *name, VibeAttr *out);
int vk_vfs_getattr(unsigned ino, VibeAttr *out);
int vk_vfs_setattr(unsigned ino, const VkSet *set, VibeAttr *out);
int vk_vfs_mknod(unsigned dir, const char *name, double mode, VibeAttr *out);
int vk_vfs_symlink(unsigned dir, const char *name, const char *target, VibeAttr *out);
int vk_vfs_readlink(unsigned ino, char **target);
int vk_vfs_unlink(unsigned dir, const char *name);
int vk_vfs_rmdir(unsigned dir, const char *name);
int vk_vfs_rename(unsigned odir, const char *oname, unsigned ndir, const char *nname, int no_replace);
int vk_vfs_readdir(unsigned ino, VkDirFn fn, void *user);
int vk_vfs_open(int pid, unsigned ino, int flags);
void vk_vfs_close(int pid, int h);
int vk_vfs_hold(int h, int pid);
void vk_vfs_release_all(int pid);
// pos < 0: the handle's own offset. *start is where the bytes came from or went.
int vk_vfs_read(int pid, int h, int len, double pos, unsigned char **data, double *start);
int vk_vfs_write(int pid, int h, const unsigned char *data, size_t n, double pos, double *start);
int vk_vfs_seek(int pid, int h, double offset, double whence, double *pos);
int vk_vfs_fsync(int pid,int h);
int vk_vfs_fallocate(int pid,int h,double mode,double offset,double length);
int vk_vfs_hstat(int pid, int h, VibeAttr *out);
int vk_vfs_hsetattr(int pid, int h, const VkSet *set, VibeAttr *out);
int vk_vfs_adopt(int pid, int h, VibeAttr *attr, char **path, int *flags, double *pos, const char **root);
void vk_attr_json(VkBuf *b, const VibeAttr *a);

// ---- path.c

void vk_path_reset(void);

#endif
