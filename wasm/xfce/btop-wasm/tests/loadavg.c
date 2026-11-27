#define _GNU_SOURCE
#include <assert.h>
#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int vibeos_btop_read_loadavg(FILE *, double *, int);

static int parse(const char *input, double *out, int count)
{
    FILE *file = fmemopen((void *)input, strlen(input), "r");
    assert(file);
    int result = vibeos_btop_read_loadavg(file, out, count);
    int saved = errno;
    fclose(file);
    errno = saved;
    return result;
}

static void equal(double a, double b)
{
    assert(fabs(a - b) < 1e-12);
}

int main(void)
{
    double v[4] = {-1, -2, -3, -4};
    assert(parse("0.13 1.25 10.42 3/42 128\n", v, 4) == 3);
    equal(v[0], 0.13); equal(v[1], 1.25); equal(v[2], 10.42);
    equal(v[3], -4);
    assert(parse("0.00 0.00 0.00 0/1 2\n", v, 1) == 1);
    equal(v[0], 0); equal(v[1], 1.25); equal(v[2], 10.42);
    assert(parse("  12\t0.5 123.456 1/2 7\n", v, 2) == 2);
    equal(v[0], 12); equal(v[1], 0.5); equal(v[2], 10.42);
    assert(vibeos_btop_read_loadavg(NULL, NULL, 0) == 0);
    assert(getloadavg(v, 0) == 0);
    const char *bad[] = {"", "1.0 2.0", "1.0 2.0 3.0oops",
        "1.0 NaN 3.0", "1.0 2.0 inf", "-1.0 2.0 3.0",
        "1.0 2.0 3.", "1.0 2.0 3e9", "1.0 2.0 0x1.0",
        "1.0\n2.0 3.0", "1.0 2.0 +3.0"};
    for (unsigned i = 0; i < sizeof bad / sizeof *bad; ++i) {
        errno = 0;
        assert(parse(bad[i], v, 3) == -1 && errno == EINVAL);
        equal(v[0], 12); equal(v[1], 0.5); equal(v[2], 10.42);
    }
    char long_record[300];
    memset(long_record, '1', sizeof long_record - 1);
    long_record[sizeof long_record - 1] = 0;
    assert(parse(long_record, v, 3) == -1 && errno == EINVAL);
    assert(getloadavg(v, -1) == -1 && errno == EINVAL);
    assert(vibeos_btop_read_loadavg(NULL, v, 3) == -1 && errno == EINVAL);
    assert(getloadavg(v, 3) == 3); /* real Linux /proc, not the libc stub */
    for (int i = 0; i < 3; ++i) assert(isfinite(v[i]) && v[i] >= 0);
    puts("PASS loadavg: 3/1/2 values, zero request, 12 malformed/overlong records, invalid count/file, real /proc");
}
