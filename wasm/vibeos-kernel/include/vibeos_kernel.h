// The vibeOS C kernel. The JS kernel in src/dom/kernel.ts still runs the desktop.
//
// Identity matches that kernel: home /home/user, uid 1000, gid 1000, shell
// /bin/dsh. The filesystem has three parts:
//
//  - /home/user, persistent, in the same layout src/dom/guestFs.ts keeps in
//    the Origin Private File System (one OPFS entry per file or directory,
//    modes, owners and symbolic links in .vibeos-inodes.json);
//  - /tmp, in memory, with the semantics of Dusk's memory store under
//    src/dom/guestVfs.ts;
//  - /bin, read only, the names registered with vibe_fs_bin_add.
//
// Every call returns before the caller continues. On the web the persistent
// store is reached from a worker that blocks on Atomics.wait while a second
// worker does the OPFS call, so the filesystem calls below are for a worker,
// never the page's main thread.
//
// Calls return 0 or a count on success and a negative WASI errno on failure,
// the numbers src/dom/nativeFs.ts sends to native programs.
#ifndef VIBEOS_KERNEL_H
#define VIBEOS_KERNEL_H

#include <stddef.h>
#include <stdint.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define VIBE_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define VIBE_EXPORT
#endif

#define VIBE_HOME "/home/user"
#define VIBE_SHELL "/bin/dsh"
#define VIBE_USER "user"
#define VIBE_HOSTNAME "vibeos"
#define VIBE_TMP "/tmp"

enum {
	VIBE_UID = 1000,
	VIBE_GID = 1000
};

// WASI errno values, as src/dom/nativeFs.ts numbers them
enum {
	VIBE_OK = 0,
	VIBE_EACCES = 2,
	VIBE_EAGAIN = 6,
	VIBE_EBADF = 8,
	VIBE_EBUSY = 10,
	VIBE_EDQUOT = 19,
	VIBE_EEXIST = 20,
	VIBE_EFBIG = 22,
	VIBE_EINTR = 27,
	VIBE_EINVAL = 28,
	VIBE_EIO = 29,
	VIBE_EISDIR = 31,
	VIBE_ELOOP = 32,
	VIBE_ENAMETOOLONG = 37,
	VIBE_ENOENT = 44,
	VIBE_ENOMEM = 48,
	VIBE_ENOSPC = 51,
	VIBE_ENOSYS = 52,
	VIBE_ENOTDIR = 54,
	VIBE_ENOTEMPTY = 55,
	VIBE_ENOTSUP = 58,
	VIBE_EPERM = 63,
	VIBE_EROFS = 69,
	VIBE_EXDEV = 75
};

// open flags, the values Emscripten's libc and src/dom/nativeFs.ts use
enum {
	VIBE_O_RDONLY = 0,
	VIBE_O_WRONLY = 1,
	VIBE_O_RDWR = 2,
	VIBE_O_ACCMODE = 3,
	VIBE_O_CREAT = 0100,
	VIBE_O_EXCL = 0200,
	VIBE_O_TRUNC = 01000,
	VIBE_O_APPEND = 02000,
	VIBE_O_DIRECTORY = 0200000,
	VIBE_O_NOFOLLOW = 0400000
};

enum {
	VIBE_S_IFMT = 0170000,
	VIBE_S_IFDIR = 0040000,
	VIBE_S_IFREG = 0100000,
	VIBE_S_IFLNK = 0120000
};

// longest symbolic link target this kernel stores
#define VIBE_TARGET_MAX 4095

// the attributes src/dom/nativeFs.ts sends (NativeFsAttr)
typedef struct VibeAttr {
	unsigned ino;
	unsigned mode;
	unsigned nlink;
	unsigned uid;
	unsigned gid;
	uint64_t size;
	double atime;
	double mtime;
	double ctime;
	unsigned gen;
	int has_target;
	char target[VIBE_TARGET_MAX + 1];
} VibeAttr;

VIBE_EXPORT const char *vibe_kernel_home(void);
VIBE_EXPORT unsigned vibe_kernel_uid(void);
VIBE_EXPORT unsigned vibe_kernel_gid(void);
VIBE_EXPORT const char *vibe_kernel_shell(void);

// Starts the filesystem over a store. root names the store: on the web a
// directory under the OPFS root ("" is the OPFS root itself, as the JS
// kernel uses), on the host a directory path. lock is the Web Lock name
// shared with src/dom/guestFs.ts ("vibeos-guest-fs" for the real store).
// Mounting again first unmounts: open files are written out, /tmp is emptied.
VIBE_EXPORT int vibe_fs_mount(const char *root, const char *lock);
VIBE_EXPORT void vibe_fs_unmount(void);

// Writes out every open file with unwritten bytes. The web glue calls this
// shortly after a write, as src/dom/nativeFs.ts flushes after 40 ms.
VIBE_EXPORT int vibe_fs_flush(void);
VIBE_EXPORT int vibe_fs_dirty(void);

VIBE_EXPORT int vibe_fs_bin_add(const char *name);

// ---- the path API

VIBE_EXPORT int vibe_fs_open(const char *path, int flags, unsigned mode);
VIBE_EXPORT int vibe_fs_close(int fd);
VIBE_EXPORT int vibe_fs_read(int fd, void *buf, int n);
VIBE_EXPORT int vibe_fs_write(int fd, const void *buf, int n);
VIBE_EXPORT int vibe_fs_pread(int fd, void *buf, int n, int64_t offset);
VIBE_EXPORT int vibe_fs_pwrite(int fd, const void *buf, int n, int64_t offset);
VIBE_EXPORT int64_t vibe_fs_lseek(int fd, int64_t offset, int whence);
VIBE_EXPORT int vibe_fs_truncate(const char *path, int64_t length);
VIBE_EXPORT int vibe_fs_ftruncate(int fd, int64_t length);
VIBE_EXPORT int vibe_fs_stat_mount(const char *path, int follow, VibeAttr *out);
VIBE_EXPORT int vibe_fs_stat(const char *path, VibeAttr *out);
VIBE_EXPORT int vibe_fs_lstat(const char *path, VibeAttr *out);
VIBE_EXPORT int vibe_fs_fstat(int fd, VibeAttr *out);
VIBE_EXPORT int vibe_fs_mkdir(const char *path, unsigned mode);
VIBE_EXPORT int vibe_fs_rmdir(const char *path);
VIBE_EXPORT int vibe_fs_unlink(const char *path);
VIBE_EXPORT int vibe_fs_rename(const char *from, const char *to);
VIBE_EXPORT int vibe_fs_rename_noreplace(const char *from,const char *to);
VIBE_EXPORT int vibe_fs_symlink(const char *target, const char *path);
VIBE_EXPORT int vibe_fs_chmod(const char *path, unsigned mode);

// The link's target, terminated. Returns its length, or a negative errno.
// A target longer than cap - 1 is truncated.
VIBE_EXPORT int vibe_fs_readlink(const char *path, char *buf, int cap);

// The directory's names (no "." or ".."), each terminated, one after another,
// in the order the store lists them. Returns the number of names; *used is
// the bytes needed. When cap is too small nothing past cap is written.
VIBE_EXPORT int vibe_fs_readdir(const char *path, char *buf, int cap, int *used);

// ---- the inode protocol of src/dom/nativeFs.ts (NativeFsServer.request)
//
// op, a and b as vibeos-kfd.js sends them; payload is the u32 length of a
// JSON argument object, that JSON, then the data. *reply is malloc'd (free
// it with vibe_free), *reply_len its size. Returns the reply's value.
VIBE_EXPORT int vibe_kfs_request(int pid, int op, int a, int b, const unsigned char *payload, int payload_len,
	unsigned char **reply, int *reply_len);
VIBE_EXPORT int vibe_kfs_hold(int h, int pid);
VIBE_EXPORT void vibe_kfs_release_all(int pid);
VIBE_EXPORT unsigned vibe_kfs_gen(void);
// open files loaded again after vibe_kfs_outside marked them stale
VIBE_EXPORT unsigned vibe_kfs_reloads(void);
// writes the native side has not flushed yet, under path, to the store now
VIBE_EXPORT int vibe_kfs_flush_path(const char *path);
// a change the vibeOS side made: type 0 a write or other change at path,
// 1 a rename from previous to path, 2 a removal of path. As the layout's
// change events are taken in src/dom/nativeFs.ts
VIBE_EXPORT void vibe_kfs_outside(int type, const char *path, const char *previous);
VIBE_EXPORT unsigned vibe_kfs_home_ino(void);
VIBE_EXPORT unsigned vibe_kfs_tmp_ino(void);

VIBE_EXPORT void *vibe_alloc(int n);
VIBE_EXPORT void vibe_free(void *p);

#endif
