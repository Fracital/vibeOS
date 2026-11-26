#!/usr/bin/env python3
"""Run the pinned upstream and patched FcMakeDirectory under forced races.

Uses real mkdir/stat/chmod on native POSIX and Emscripten's MEMFS. The
injected competing operation makes the race deterministic, including
the case where the competing object is not a directory. No shared
fontconfig source or build directory is written.
"""
import argparse
import pathlib
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent
PRELUDE = r'''
#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

typedef unsigned char FcChar8;
typedef int FcBool;
#define FcFalse 0
static FcChar8 *FcStrDirname(const FcChar8 *dir)
{
    char *p = strdup((const char *)dir);
    char *s = strrchr(p, '/');
    if (s == p) s[1] = 0;
    else if (s) *s = 0;
    else { free(p); p = strdup("."); }
    return (FcChar8 *)p;
}
#define FcStrFree free
static const char *race_path;
static int race_kind;
static int injected_mkdir(const char *p, mode_t mode)
{
    if (!race_path || strcmp(p, race_path))
        return mkdir(p, mode);
    race_path = NULL;
    if (race_kind == 1) {
        if (mkdir(p, mode) != 0) abort();
    } else if (race_kind == 2) {
        int fd = open(p, O_CREAT | O_EXCL | O_WRONLY, 0600);
        if (fd < 0) abort();
        close(fd);
    } else if (race_kind == 3) {
        errno = EACCES;
        return -1;
    }
    /* kind 4: a competing directory has already vanished. */
    errno = EEXIST;
    return -1;
}
#define mkdir injected_mkdir
'''
POSTLUDE = r'''
#undef mkdir
static void check(const char *name, const char *target, const char *race,
                  int kind, int expected)
{
    race_path = race;
    race_kind = kind;
    int actual = FcMakeDirectory((const FcChar8 *)target);
    if (actual != expected || race_path) {
        fprintf(stderr, "FAIL %s: got %d expected %d\n", name, actual, expected);
        exit(1);
    }
    printf("PASS %s\n", name);
}
int main(int argc, char **argv)
{
    int old = argc == 2 && !strcmp(argv[1], "old");
    char base[] = "/tmp/fc-mkdir-XXXXXX";
    if (!mkdtemp(base) || chdir(base)) return 2;
    check("normal", "normal", NULL, 0, 1);
    check("competing directory", "raced", "raced", 1, !old);
    check("competing parent", "parent/child", "parent", 1, !old);
    check("competing file", "file", "file", 2, 0);
    check("permission failure", "denied", "denied", 3, 0);
    check("EEXIST but stat fails", "gone", "gone", 4, 0);
    unlink("file");
    rmdir("normal"); rmdir("raced"); rmdir("parent/child"); rmdir("parent");
    chdir("/"); rmdir(base);
    return 0;
}
'''

def functions(source):
    start = source.find("/* Another process can create a shared XDG cache directory")
    if start < 0:
        start = source.index("FcBool\nFcMakeDirectory (")
    end = source.index("\nssize_t\nFcReadLink", start)
    return source[start:end]

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=pathlib.Path, help="pristine fontconfig 2.17.1 source")
    args = parser.parse_args()
    original = (args.source / "src/fccompat.c").read_text()
    with tempfile.TemporaryDirectory(prefix="fc-mkdir-test-") as tmp:
        work = pathlib.Path(tmp)
        (work / "src").mkdir()
        (work / "src/fccompat.c").write_text(original)
        subprocess.run(["patch", "-d", tmp, "-p1", "-i",
                        str(ROOT / "fontconfig-2.17.1-mkdir-race.patch")], check=True)
        patched = (work / "src/fccompat.c").read_text()
        for label, body in (("upstream", original), ("patched", patched)):
            src = work / (label + ".c")
            src.write_text(PRELUDE + functions(body) + POSTLUDE)
            for compiler, suffix, run in (("cc", "", []), ("emcc", ".js", ["node"])):
                binary = work / (label + suffix)
                subprocess.run([compiler, "-std=c11", "-Wall", "-Wextra", "-Werror",
                                str(src), "-o", str(binary)], check=True)
                print(label, compiler, flush=True)
                subprocess.run(run + [str(binary)] + (["old"] if label == "upstream" else []),
                               check=True)

if __name__ == "__main__":
    main()
