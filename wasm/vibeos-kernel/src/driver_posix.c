// The store's directory on the host: a directory of the host filesystem in
// the layout src/dom/guestFs.ts keeps in OPFS, for the host test. There is
// one process, so the lock is a no-op.

#define _XOPEN_SOURCE 700

#include "vk.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static char *root;

static int errno_of(int e) {
	switch (e) {
	case ENOENT: return -VIBE_ENOENT;
	case ENOTDIR: return -VIBE_ENOTDIR;
	case EISDIR: return -VIBE_EISDIR;
	case EEXIST: return -VIBE_EEXIST;
	case ENOTEMPTY: return -VIBE_ENOTEMPTY;
	case EACCES: return -VIBE_EACCES;
	case ENOSPC: return -VIBE_ENOSPC;
	case EINVAL: return -VIBE_EINVAL;
	default: return -VIBE_EIO;
	}
}

static char *host(const char *path) {
	size_t a = strlen(root), b = strlen(path);
	char *out = vk_alloc(a + b + 1);
	memcpy(out, root, a);
	memcpy(out + a, path, b + 1);
	if (b == 1 && path[0] == '/') out[a] = 0;
	return out;
}

int vk_drv_open(const char *dir, const char *lock) {
	struct stat st;
	(void)lock;
	free(root);
	root = 0;
	if (!dir || !dir[0]) return -VIBE_EINVAL;
	if (mkdir(dir, 0755) < 0 && errno != EEXIST) return errno_of(errno);
	if (stat(dir, &st) < 0) return errno_of(errno);
	if (!S_ISDIR(st.st_mode)) return -VIBE_ENOTDIR;
	root = vk_strdup(dir);
	{
		size_t n = strlen(root);
		while (n > 1 && root[n - 1] == '/') root[--n] = 0;
	}
	return 0;
}

void vk_drv_close(void) {
	free(root);
	root = 0;
}

int vk_drv_kind(const char *path, int *kind, uint64_t *size, double *mtime) {
	struct stat st;
	char *p;
	*kind = VK_NONE;
	*size = 0;
	*mtime = 0;
	if (!root) return -VIBE_ENOSYS;
	p = host(path);
	if (lstat(p, &st) < 0) {
		int e = errno;
		free(p);
		return e == ENOENT || e == ENOTDIR ? 0 : errno_of(e);
	}
	free(p);
	*kind = S_ISDIR(st.st_mode) ? VK_DIR : VK_FILE;
	*size = S_ISDIR(st.st_mode) ? 0 : (uint64_t)st.st_size;
	*mtime = (double)st.st_mtim.tv_sec * 1000.0 + (double)(st.st_mtim.tv_nsec / 1000000);
	return 0;
}

int vk_drv_read(const char *path, unsigned char **data, size_t *n) {
	VkBuf b = {0};
	char chunk[65536];
	char *p;
	int fd;
	*data = 0;
	*n = 0;
	if (!root) return -VIBE_ENOSYS;
	p = host(path);
	fd = open(p, O_RDONLY);
	free(p);
	if (fd < 0) return errno_of(errno);
	for (;;) {
		ssize_t got = read(fd, chunk, sizeof chunk);
		if (got < 0) {
			int e = errno;
			close(fd);
			vk_buf_free(&b);
			return errno_of(e);
		}
		if (got == 0) break;
		vk_buf_put(&b, chunk, (size_t)got);
	}
	close(fd);
	*n = b.n;
	*data = b.p ? b.p : vk_alloc(1);
	return 0;
}

// written whole to a temporary file, then renamed over the old one, as
// createWritable () replaces a file on close
int vk_drv_write(const char *path, const unsigned char *data, size_t n) {
	char *p, *tmp;
	size_t done = 0;
	int fd;
	if (!root) return -VIBE_ENOSYS;
	p = host(path);
	tmp = vk_alloc(strlen(p) + 32);
	sprintf(tmp, "%s.vk-%ld", p, (long)getpid());
	fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC, 0644);
	if (fd < 0) {
		int e = errno;
		free(p);
		free(tmp);
		return errno_of(e);
	}
	while (done < n) {
		ssize_t put = write(fd, data + done, n - done);
		if (put < 0) {
			int e = errno;
			close(fd);
			unlink(tmp);
			free(p);
			free(tmp);
			return errno_of(e);
		}
		done += (size_t)put;
	}
	close(fd);
	if (rename(tmp, p) < 0) {
		int e = errno;
		unlink(tmp);
		free(p);
		free(tmp);
		return errno_of(e);
	}
	free(p);
	free(tmp);
	return 0;
}

int vk_drv_mkdir(const char *path) {
	char *p;
	struct stat st;
	int r = 0;
	if (!root) return -VIBE_ENOSYS;
	p = host(path);
	if (mkdir(p, 0755) < 0) {
		int e = errno;
		if (e != EEXIST || stat(p, &st) < 0 || !S_ISDIR(st.st_mode)) r = errno_of(e);
	}
	free(p);
	return r;
}

static int remove_tree(const char *p) {
	struct stat st;
	DIR *d;
	struct dirent *ent;
	int r = 0;
	if (lstat(p, &st) < 0) return errno_of(errno);
	if (!S_ISDIR(st.st_mode)) return unlink(p) < 0 ? errno_of(errno) : 0;
	d = opendir(p);
	if (!d) return errno_of(errno);
	while (r == 0 && (ent = readdir(d))) {
		char *child;
		if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
		child = vk_join(p, ent->d_name);
		r = remove_tree(child);
		free(child);
	}
	closedir(d);
	if (r == 0 && rmdir(p) < 0) r = errno_of(errno);
	return r;
}

int vk_drv_remove(const char *path, int recursive) {
	char *p;
	int r;
	if (!root) return -VIBE_ENOSYS;
	p = host(path);
	if (recursive) r = remove_tree(p);
	else {
		struct stat st;
		if (lstat(p, &st) < 0) r = errno_of(errno);
		else if (S_ISDIR(st.st_mode)) r = rmdir(p) < 0 ? errno_of(errno) : 0;
		else r = unlink(p) < 0 ? errno_of(errno) : 0;
	}
	free(p);
	return r;
}

int vk_drv_list(const char *path, VkStrs *names) {
	char *p;
	DIR *d;
	struct dirent *ent;
	if (!root) return -VIBE_ENOSYS;
	p = host(path);
	d = opendir(p[0] ? p : "/");
	free(p);
	if (!d) return errno_of(errno);
	while ((ent = readdir(d))) {
		if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
		// a write in progress
		if (strstr(ent->d_name, ".vk-")) continue;
		vk_strs_push(names, ent->d_name);
	}
	closedir(d);
	return 0;
}

int vk_drv_move(const char *from, const char *to, int is_dir, int replace) {
	char *a, *b;
	int r = 0;
	if (!root) return -VIBE_ENOSYS;
	a = host(from);
	b = host(to);
	if (is_dir && replace) r = remove_tree(b);
	if (r == 0 && rename(a, b) < 0) r = errno_of(errno);
	free(a);
	free(b);
	return r;
}

int vk_drv_lock(int exclusive) {
	(void)exclusive;
	return root ? 0 : -VIBE_ENOSYS;
}

void vk_drv_unlock(void) {}

void vk_drv_token(char *out, size_t n) {
	static const char hex[] = "0123456789abcdef";
	unsigned char bytes[16] = {0};
	size_t i;
	FILE *f = fopen("/dev/urandom", "rb");
	if (f) {
		if (fread(bytes, 1, sizeof bytes, f) != sizeof bytes) memset(bytes, 0, sizeof bytes);
		fclose(f);
	}
	for (i = 0; i < sizeof bytes && 2 * i + 2 < n; i++) {
		out[2 * i] = hex[bytes[i] >> 4];
		out[2 * i + 1] = hex[bytes[i] & 15];
	}
	out[2 * i] = 0;
}
