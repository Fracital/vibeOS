/*
 * Oracle for group-differential.mjs: upstream xfconf 4.21.2
 * xfconfd/xfconf-locking-utils.c compiled unchanged, with the musl group
 * parser the vibeOS session build links (musl src/passwd/getgrent.c and
 * getgrent_a.c, from the emsdk musl tree). Only the two file names and
 * g_get_user_name are redirected: the session's /etc is a read-only root
 * file system, so this is where /etc/group can change under a running cache.
 *
 * usage: group-oracle GROUP-FILE USER, then one user list per stdin line;
 * prints 1 or 0 per line (xfconf_user_is_in_list).
 */
#include <errno.h>
#include <grp.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <glib.h>

static const char *group_file;
static const char *oracle_user;

static int oracle_stat(const char *path, struct stat *st)
{
    (void)path;
    return stat(group_file, st);
}

/* musl src/passwd/getgrent_a.c, MIT, unchanged apart from the name. */
static unsigned atou(char **s)
{
    unsigned x;
    for (x = 0; **s - '0' < 10U; ++*s) x = 10 * x + (**s - '0');
    return x;
}

static int musl_getgrent_a(FILE *f, struct group *gr, char **line, size_t *size, char ***mem, size_t *nmem, struct group **res)
{
    ssize_t l;
    char *s, *mems;
    size_t i;
    int rv = 0;
    int cs;
    pthread_setcancelstate(PTHREAD_CANCEL_DISABLE, &cs);
    for (;;) {
        if ((l = getline(line, size, f)) < 0) {
            rv = ferror(f) ? errno : 0;
            free(*line);
            *line = 0;
            gr = 0;
            goto end;
        }
        line[0][l - 1] = 0;

        s = line[0];
        gr->gr_name = s++;
        if (!(s = strchr(s, ':'))) continue;

        *s++ = 0; gr->gr_passwd = s;
        if (!(s = strchr(s, ':'))) continue;

        *s++ = 0; gr->gr_gid = atou(&s);
        if (*s != ':') continue;

        *s++ = 0; mems = s;
        break;
    }

    for (*nmem = !!*s; *s; s++)
        if (*s == ',') ++*nmem;
    free(*mem);
    *mem = calloc(sizeof(char *), *nmem + 1);
    if (!*mem) {
        rv = errno;
        free(*line);
        *line = 0;
        gr = 0;
        goto end;
    }
    if (*mems) {
        mem[0][0] = mems;
        for (s = mems, i = 0; *s; s++)
            if (*s == ',') *s++ = 0, mem[0][++i] = s;
        mem[0][++i] = 0;
    } else {
        mem[0][0] = 0;
    }
    gr->gr_mem = *mem;
end:
    pthread_setcancelstate(cs, 0);
    *res = gr;
    if (rv) errno = rv;
    return rv;
}

/* musl src/passwd/getgrent.c, MIT, with the file name redirected. */
static FILE *f;
static char *line, **mem;
static struct group gr;

static void musl_setgrent(void)
{
    if (f) fclose(f);
    f = 0;
}

static struct group *musl_getgrent(void)
{
    struct group *res;
    size_t size = 0, nmem = 0;
    if (!f) f = fopen(group_file, "rbe");
    if (!f) return 0;
    musl_getgrent_a(f, &gr, &line, &size, &mem, &nmem, &res);
    return res;
}

#define stat(path, st) oracle_stat(path, st)
#define setgrent musl_setgrent
#define getgrent musl_getgrent
#define g_get_user_name() oracle_user
#include XFCONF_LOCKING_UTILS_C
#undef stat

int main(int argc, char **argv)
{
    char *list = NULL;
    size_t size = 0;
    ssize_t n;
    if (argc != 3) return 2;
    group_file = argv[1];
    oracle_user = argv[2];
    while ((n = getline(&list, &size, stdin)) >= 0) {
        if (n && list[n - 1] == '\n') list[n - 1] = 0;
        printf("%d\n", xfconf_user_is_in_list(list) ? 1 : 0);
        fflush(stdout);
    }
    return 0;
}
