// Host check. Not part of the web modules. argv[1] is an empty or missing
// directory to use as the persistent store.

#include "vibeos_dom.h"
#include "vibeos_kernel.h"

#include <stdio.h>
#include <string.h>

static int failures;

#define CHECK(cond, msg) \
	do { \
		if (!(cond)) { \
			fprintf(stderr, "vibeos-kernel: FAIL %s (line %d)\n", msg, __LINE__); \
			failures++; \
		} \
	} while (0)

static int put(const char *path, const char *text, unsigned mode) {
	int fd = vibe_fs_open(path, VIBE_O_WRONLY | VIBE_O_CREAT | VIBE_O_TRUNC, mode);
	int n;
	if (fd < 0) return fd;
	n = vibe_fs_write(fd, text, (int)strlen(text));
	vibe_fs_close(fd);
	return n;
}

static int get(const char *path, char *buf, int cap) {
	int fd = vibe_fs_open(path, VIBE_O_RDONLY, 0);
	int n;
	if (fd < 0) return fd;
	n = vibe_fs_read(fd, buf, cap - 1);
	vibe_fs_close(fd);
	if (n >= 0) buf[n] = 0;
	return n;
}

static int boot_checks(void) {
	VibeDomCounts counts;
	char text[64];
	VibeElem status;
	CHECK(vibe_kernel_boot() != 0, "boot ran off the main thread");
	vibe_dom_counts(&counts);
	CHECK(counts.body == 0 && counts.create == 0 && counts.set_text == 0, "a DOM call ran off the main thread");
	vibe_dom_enter_main();
	CHECK(vibe_kernel_boot() == 0, "boot failed");
	CHECK(strcmp(vibe_kernel_home(), "/home/user") == 0, "home");
	CHECK(vibe_kernel_uid() == 1000 && vibe_kernel_gid() == 1000, "uid and gid");
	CHECK(strcmp(vibe_kernel_shell(), "/bin/dsh") == 0, "shell");
	vibe_dom_counts(&counts);
	CHECK(counts.body >= 1 && counts.by_id >= 1 && counts.create >= 1, "missing DOM lookup");
	CHECK(counts.append >= 1 && counts.set_text >= 1 && counts.get_text == 0, "missing DOM publish");
	status = vibe_dom_by_id("vibeos-kernel-status");
	CHECK(status != 0, "status node missing");
	CHECK(vibe_dom_get_text(status, text, sizeof text) == 5 && strcmp(text, "ready") == 0, "status text");
	return 0;
}

int main(int argc, char **argv) {
	const char *store = argc > 1 ? argv[1] : "wasm/vibeos-kernel/build/host-store";
	VibeAttr st;
	char buf[256];
	char names[256];
	int used, fd, count;

	boot_checks();

	// no store yet: /tmp answers, /home/user does not
	CHECK(vibe_fs_stat("/tmp", &st) == 0 && st.mode == 041777 && st.uid == 0, "tmp mode before mount");
	CHECK(put("/tmp/early", "x", 0644) == 1, "tmp write before mount");
	CHECK(vibe_fs_stat("/home/user", &st) == -VIBE_ENOSYS, "home before mount");

	CHECK(vibe_fs_mount(store, "vibeos-guest-fs") == 0, "mount");
	CHECK(vibe_fs_stat("/tmp/early", &st) == -VIBE_ENOENT, "mount empties /tmp");

	CHECK(vibe_fs_stat("/", &st) == 0 && st.ino == 1 && (st.mode & VIBE_S_IFMT) == VIBE_S_IFDIR, "root");
	CHECK(vibe_fs_stat("/home/user", &st) == 0 && st.mode == 040755 && st.uid == 1000 && st.ino == 16, "home");
	CHECK(vibe_fs_stat("/tmp", &st) == 0 && st.ino == 17, "tmp ino");
	CHECK(vibe_fs_readdir("/home/user", names, sizeof names, &used) >= 1, "home lists project's sibling store");

	// files
	CHECK(vibe_fs_mkdir("/home/user/docs", 0755) == 0, "mkdir");
	CHECK(vibe_fs_mkdir("/home/user/docs", 0755) == -VIBE_EEXIST, "mkdir twice");
	CHECK(put("/home/user/docs/note", "hello", 0666) == 5, "create and write");
	CHECK(get("/home/user/docs/../docs/note", buf, sizeof buf) == 5 && strcmp(buf, "hello") == 0, "read back");
	CHECK(vibe_fs_stat("/home/user/docs/note", &st) == 0 && st.size == 5 && st.mode == 0100644, "umask 022");
	fd = vibe_fs_open("/home/user/docs/note", VIBE_O_RDWR, 0);
	CHECK(fd == 3, "lowest fd");
	CHECK(vibe_fs_pwrite(fd, "J", 1, 0) == 1, "pwrite");
	CHECK(vibe_fs_pread(fd, buf, 5, 0) == 5 && memcmp(buf, "Jello", 5) == 0, "pread");
	CHECK(vibe_fs_lseek(fd, 0, 2) == 5, "lseek end");
	CHECK(vibe_fs_write(fd, "!", 1) == 1, "append by position");
	CHECK(vibe_fs_fstat(fd, &st) == 0 && st.size == 6, "fstat sees unwritten bytes");
	CHECK(vibe_fs_ftruncate(fd, 2) == 0, "ftruncate");
	CHECK(vibe_fs_close(fd) == 0 && vibe_fs_close(fd) == -VIBE_EBADF, "close");
	CHECK(get("/home/user/docs/note", buf, sizeof buf) == 2 && strcmp(buf, "Je") == 0, "truncated");
	CHECK(vibe_fs_truncate("/home/user/docs/note", 4) == 0, "truncate grows");
	CHECK(vibe_fs_stat("/home/user/docs/note", &st) == 0 && st.size == 4, "grown size");
	CHECK(vibe_fs_open("/home/user/docs", VIBE_O_WRONLY, 0) == -VIBE_EISDIR, "open dir for write");
	CHECK(vibe_fs_open("/home/user/docs/note", VIBE_O_RDONLY | VIBE_O_DIRECTORY, 0) == -VIBE_ENOTDIR, "O_DIRECTORY");
	CHECK(vibe_fs_open("/home/user/docs/note", VIBE_O_CREAT | VIBE_O_EXCL | VIBE_O_WRONLY, 0644) == -VIBE_EEXIST, "O_EXCL");
	CHECK(vibe_fs_open("/home/user/none/x", VIBE_O_CREAT | VIBE_O_WRONLY, 0644) == -VIBE_ENOENT, "missing parent");
	CHECK(vibe_fs_open("/home/user/docs/note/x", VIBE_O_RDONLY, 0) == -VIBE_ENOTDIR, "file as directory");

	// links and modes
	CHECK(vibe_fs_symlink("docs/note", "/home/user/link") == 0, "symlink");
	CHECK(vibe_fs_lstat("/home/user/link", &st) == 0 && st.mode == 0120777 && st.size == 9, "lstat link");
	CHECK(vibe_fs_stat("/home/user/link", &st) == 0 && st.size == 4, "stat follows");
	CHECK(vibe_fs_readlink("/home/user/link", buf, sizeof buf) == 9 && strcmp(buf, "docs/note") == 0, "readlink");
	CHECK(vibe_fs_readlink("/home/user/docs", buf, sizeof buf) == -VIBE_EINVAL, "readlink of a directory");
	CHECK(vibe_fs_symlink("loop", "/home/user/loop") == 0, "loop link");
	CHECK(vibe_fs_stat("/home/user/loop", &st) == -VIBE_ELOOP, "ELOOP");
	CHECK(vibe_fs_chmod("/home/user/docs/note", 0600) == 0, "chmod");
	CHECK(vibe_fs_stat("/home/user/docs/note", &st) == 0 && st.mode == 0100600, "chmod took");

	// directories, rename, unlink
	CHECK(vibe_fs_rmdir("/home/user/docs") == -VIBE_ENOTEMPTY, "rmdir non-empty");
	CHECK(vibe_fs_unlink("/home/user/docs") == -VIBE_EISDIR, "unlink dir");
	CHECK(put("/home/user/docs/target", "kept", 0644)==4,"existing target");
	CHECK(vibe_fs_rename_noreplace("/home/user/docs/note","/home/user/docs/target")==-VIBE_EEXIST,"exclusive persistent rename");
	CHECK(get("/home/user/docs/target",buf,sizeof buf)==4 && strcmp(buf,"kept")==0,"destination preserved");
	CHECK(vibe_fs_unlink("/home/user/docs/target")==0,"remove target");
	CHECK(vibe_fs_rename_noreplace("/home/user/docs/note","/home/user/docs/kept")==0,"exclusive persistent move");
	CHECK(vibe_fs_rename_noreplace("/home/user/docs/kept","/home/user/docs/kept")==-VIBE_EEXIST,"same destination");
	CHECK(vibe_fs_mkdir("/home/user/docs",0755)==-VIBE_EEXIST,"exclusive directory");
	CHECK(vibe_fs_symlink("missing","/home/user/link")==-VIBE_EEXIST,"exclusive symlink");
	CHECK(vibe_fs_stat("/home/user/docs/note", &st) == -VIBE_ENOENT, "old name gone");
	CHECK(vibe_fs_rename("/home/user/docs/kept", "/tmp/kept") == -VIBE_EXDEV, "EXDEV");
	CHECK(put("/home/user/gone", "x", 0644) == 1 && vibe_fs_unlink("/home/user/gone") == 0, "unlink");
	count = vibe_fs_readdir("/home/user/docs", names, sizeof names, &used);
	CHECK(count == 1 && strcmp(names, "kept") == 0, "listing");

	// /tmp and /bin
	CHECK(vibe_fs_mkdir("/tmp/box", 0777) == 0, "tmp mkdir");
	CHECK(vibe_fs_stat("/tmp/box", &st) == 0 && st.mode == 040755 && st.uid == 1000, "tmp mkdir mode");
	CHECK(put("/tmp/box/a", "a", 0644) == 1, "tmp write");
	CHECK(vibe_fs_rmdir("/tmp") == -VIBE_EBUSY, "tmp mount stays");
	CHECK(vibe_fs_bin_add("dsh") == 0, "bin add");
	CHECK(vibe_fs_stat("/bin/dsh", &st) == 0 && st.mode == 0100755, "bin entry");
	CHECK(vibe_fs_open("/bin/dsh", VIBE_O_WRONLY, 0) == -VIBE_EROFS, "bin is read only");
	CHECK(vibe_fs_mkdir("/bin/x", 0755) == -VIBE_EROFS, "bin mkdir");
	CHECK(vibe_fs_stat("/bin/none", &st) == -VIBE_ENOENT, "bin missing");
	CHECK(vibe_fs_stat("tmp/x", &st) == -VIBE_EINVAL, "relative path");

	// a change from the vibeOS side: the open file loads again, a rename
	// moves the number, a removal unlinks the open file
	fd = vibe_fs_open("/home/user/docs/outside", VIBE_O_RDWR | VIBE_O_CREAT, 0644);
	CHECK(fd >= 0 && vibe_fs_write(fd, "old", 3) == 3 && vibe_fs_flush() == 0, "outside: write");
	CHECK(vibe_fs_pread(fd, buf, 8, 0) == 3, "outside: loaded");
	{
		char file[4096];
		FILE *out;
		snprintf(file, sizeof file, "%s/docs/outside", store);
		out = fopen(file, "wb");
		CHECK(out != 0, "outside: host file");
		if (out) {
			fputs("newer", out);
			fclose(out);
		}
	}
	CHECK(vibe_fs_pread(fd, buf, 8, 0) == 3, "outside: cached until told");
	vibe_kfs_outside(0, "/home/user/docs/outside", 0);
	CHECK(vibe_fs_pread(fd, buf, 8, 0) == 5 && memcmp(buf, "newer", 5) == 0 && vibe_kfs_reloads() == 1, "outside: reload");
	CHECK(vibe_fs_fstat(fd, &st) == 0, "outside: fstat");
	{
		unsigned ino = st.ino;
		char from[4096], to[4096];
		snprintf(from, sizeof from, "%s/docs/outside", store);
		snprintf(to, sizeof to, "%s/docs/moved", store);
		CHECK(rename(from, to) == 0, "outside: host rename");
		vibe_kfs_outside(1, "/home/user/docs/moved", "/home/user/docs/outside");
		CHECK(vibe_fs_stat("/home/user/docs/moved", &st) == 0 && st.ino == ino, "outside: rename keeps the number");
		CHECK(vibe_fs_pwrite(fd, "!", 1, 5) == 1 && vibe_kfs_flush_path("/home/user/docs") == 0, "outside: flush path");
		CHECK(get("/home/user/docs/moved", buf, sizeof buf) == 6 && strcmp(buf, "newer!") == 0, "outside: write lands at the new path");
		CHECK(remove(to) == 0, "outside: host remove");
		vibe_kfs_outside(2, "/home/user/docs/moved", 0);
		CHECK(vibe_fs_fstat(fd, &st) == 0 && st.nlink == 0, "outside: removal orphans the open file");
	}
	CHECK(vibe_fs_close(fd) == 0, "outside: close");

	// persistence: a second mount of the same store
	fd = vibe_fs_open("/home/user/docs/kept", VIBE_O_WRONLY | VIBE_O_APPEND, 0);
	CHECK(fd >= 0 && vibe_fs_write(fd, "+", 1) == 1, "write left open");
	CHECK(vibe_fs_dirty() == 1, "dirty before unmount");
	vibe_fs_unmount();
	CHECK(vibe_fs_mount(store, "vibeos-guest-fs") == 0, "mount again");
	CHECK(get("/home/user/docs/kept", buf, sizeof buf) == 5 && memcmp(buf, "Je\0\0+", 5) == 0, "bytes survive");
	CHECK(vibe_fs_stat("/home/user/docs/kept", &st) == 0 && st.mode == 0100600, "mode survives");
	CHECK(vibe_fs_readlink("/home/user/link", buf, sizeof buf) == 9, "link survives");
	CHECK(vibe_fs_stat("/tmp/box", &st) == -VIBE_ENOENT, "/tmp does not survive");
	vibe_fs_unmount();

	if (failures) {
		fprintf(stderr, "vibeos-kernel: %d failed\n", failures);
		return 1;
	}
	puts("vibeos-kernel: ok");
	return 0;
}
