/* btop's WASM link overrides Emscripten's weak getloadavg stub.
 * The guest /proc/loadavg is the sole source; never use the host clock,
 * fabricate a zero or expose the stub's constant 0.1. */
#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int digit(char c)
{
    return c >= '0' && c <= '9';
}

/* Linux prints ASCII decimals. Parse without a locale-dependent decimal
 * separator and reject partial, negative, nonfinite and malformed tokens. */
static int decimal(const char **cursor, double *out)
{
    const char *p = *cursor;
    double v = 0.0;
    while (*p == ' ' || *p == '\t') ++p;
    if (!digit(*p)) return -1;
    do {
        v = v * 10.0 + (*p++ - '0');
    } while (digit(*p));
    if (*p == '.') {
        double place = 0.1;
        ++p;
        if (!digit(*p)) return -1;
        do {
            v += (*p++ - '0') * place;
            place *= 0.1;
        } while (digit(*p));
    }
    if (!isfinite(v) || (*p && *p != ' ' && *p != '\t' && *p != '\n'))
        return -1;
    *cursor = p;
    *out = v;
    return 0;
}

/* Same return contract as getloadavg: fill at most three values; leave
 * caller storage unchanged on any error. The last two procfs fields are
 * runnable/total tasks and last PID, not load averages. */
int vibeos_btop_read_loadavg(FILE *file, double *out, int count)
{
    char line[256];
    double values[3];
    const char *p = line;
    if (count == 0) return 0;
    if (count < 0 || !out || !file) {
        errno = EINVAL;
        return -1;
    }
    if (!fgets(line, sizeof line, file)) {
        if (!ferror(file)) errno = EINVAL;
        return -1;
    }
    if (!strchr(line, '\n') && !feof(file)) {
        errno = EINVAL;
        return -1;
    }
    for (int i = 0; i < 3; ++i) {
        if (decimal(&p, &values[i]) < 0) {
            errno = EINVAL;
            return -1;
        }
    }
    if (count > 3) count = 3;
    for (int i = 0; i < count; ++i) out[i] = values[i];
    return count;
}

int getloadavg(double out[], int count)
{
    if (count == 0) return 0;
    if (count < 0 || !out) {
        errno = EINVAL;
        return -1;
    }
    FILE *file = fopen("/proc/loadavg", "r");
    if (!file) return -1;
    int result = vibeos_btop_read_loadavg(file, out, count);
    int saved = errno;
    fclose(file);
    if (result < 0) errno = saved;
    return result;
}
