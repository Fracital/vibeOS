// The store's directory on the web: the Origin Private File System, through
// globalThis.__vibeStore, which js/kfs-worker.mjs provides. Each call
// returns its answer before it returns: the worker blocks on Atomics.wait
// while js/opfs-worker.mjs does the OPFS call (directory handles are async
// only) and writes the file with a FileSystemSyncAccessHandle.
//
// A store call returns 0 or a negative WASI errno, or for kind, read and
// list the value itself.

#include "vk.h"

#include <emscripten.h>
#include <stdlib.h>
#include <string.h>

EM_JS(int, vs_open, (const char *root, const char *lock), {
	return globalThis.__vibeStore.open(UTF8ToString(root), UTF8ToString(lock));
});

EM_JS(void, vs_close, (void), { globalThis.__vibeStore.close(); });

EM_JS(int, vs_kind, (const char *path, double *out), {
	var r = globalThis.__vibeStore.kind(UTF8ToString(path));
	if (typeof r === "number") return r;
	HEAPF64[out >> 3] = r[0];
	HEAPF64[(out >> 3) + 1] = r[1];
	HEAPF64[(out >> 3) + 2] = r[2];
	return 0;
});

// bytes come back in a malloc'd block the caller frees
EM_JS(int, vs_take, (unsigned char **data, size_t *n), {
	var bytes = globalThis.__vibeStore.taken;
	globalThis.__vibeStore.taken = null;
	var p = _malloc(bytes.length || 1);
	HEAPU8.set(bytes, p);
	HEAPU32[data >> 2] = p;
	HEAPU32[n >> 2] = bytes.length;
	return 0;
});

EM_JS(int, vs_read, (const char *path), {
	var r = globalThis.__vibeStore.read(UTF8ToString(path));
	if (typeof r === "number") return r;
	globalThis.__vibeStore.taken = r;
	return 0;
});

EM_JS(int, vs_write, (const char *path, const unsigned char *data, size_t n), {
	return globalThis.__vibeStore.write(UTF8ToString(path), HEAPU8.slice(data, data + n));
});

EM_JS(int, vs_mkdir, (const char *path), { return globalThis.__vibeStore.mkdir(UTF8ToString(path)); });

EM_JS(int, vs_remove, (const char *path, int recursive), {
	return globalThis.__vibeStore.remove(UTF8ToString(path), !!recursive);
});

// the names, each followed by a NUL
EM_JS(int, vs_list, (const char *path), {
	var r = globalThis.__vibeStore.list(UTF8ToString(path));
	if (typeof r === "number") return r;
	globalThis.__vibeStore.taken = new TextEncoder().encode(r.map(function(name) { return name + "\0"; }).join(""));
	return 0;
});

EM_JS(int, vs_move, (const char *from, const char *to, int is_dir, int replace), {
	return globalThis.__vibeStore.move(UTF8ToString(from), UTF8ToString(to), !!is_dir, !!replace);
});

EM_JS(int, vs_lock, (int exclusive), { return globalThis.__vibeStore.lock(!!exclusive); });

EM_JS(void, vs_unlock, (void), { globalThis.__vibeStore.unlock(); });

EM_JS(void, vs_token, (char *out, int n), { stringToUTF8(globalThis.__vibeStore.token(), out, n); });

static int opened;

int vk_drv_open(const char *root, const char *lock) {
	int r = vs_open(root, lock);
	opened = r == 0;
	return r;
}

void vk_drv_close(void) {
	if (opened) vs_close();
	opened = 0;
}

int vk_drv_kind(const char *path, int *kind, uint64_t *size, double *mtime) {
	double out[3] = {0, 0, 0};
	int r;
	*kind = VK_NONE;
	*size = 0;
	*mtime = 0;
	if (!opened) return -VIBE_ENOSYS;
	r = vs_kind(path, out);
	if (r < 0) return r;
	*kind = (int)out[0];
	*size = (uint64_t)out[1];
	*mtime = out[2];
	return 0;
}

int vk_drv_read(const char *path, unsigned char **data, size_t *n) {
	int r;
	*data = 0;
	*n = 0;
	if (!opened) return -VIBE_ENOSYS;
	r = vs_read(path);
	if (r < 0) return r;
	return vs_take(data, n);
}

int vk_drv_write(const char *path, const unsigned char *data, size_t n) {
	if (!opened) return -VIBE_ENOSYS;
	return vs_write(path, data, n);
}

int vk_drv_mkdir(const char *path) {
	if (!opened) return -VIBE_ENOSYS;
	return vs_mkdir(path);
}

int vk_drv_remove(const char *path, int recursive) {
	if (!opened) return -VIBE_ENOSYS;
	return vs_remove(path, recursive);
}

int vk_drv_list(const char *path, VkStrs *names) {
	unsigned char *data = 0;
	size_t n = 0, i = 0;
	int r;
	if (!opened) return -VIBE_ENOSYS;
	r = vs_list(path);
	if (r < 0) return r;
	vs_take(&data, &n);
	while (i < n) {
		size_t len = strlen((const char *)data + i);
		vk_strs_push(names, (const char *)data + i);
		i += len + 1;
	}
	free(data);
	return 0;
}

int vk_drv_move(const char *from, const char *to, int is_dir, int replace) {
	if (!opened) return -VIBE_ENOSYS;
	return vs_move(from, to, is_dir, replace);
}

int vk_drv_lock(int exclusive) {
	if (!opened) return -VIBE_ENOSYS;
	return vs_lock(exclusive);
}

void vk_drv_unlock(void) {
	if (opened) vs_unlock();
}

void vk_drv_token(char *out, size_t n) { vs_token(out, (int)n); }
