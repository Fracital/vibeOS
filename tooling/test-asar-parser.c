/*
 * test-asar-parser.c
 *
 * Native Linux test harness for the shared Chromium Pickle ASAR parser in
 * tooling/vibe_electron_win32.c.
 */

#define VIBE_ASAR_LIB_ONLY
#include "vibe_electron_win32.c"

#include <assert.h>

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFF);
    p[1] = (uint8_t)((v >> 8) & 0xFF);
    p[2] = (uint8_t)((v >> 16) & 0xFF);
    p[3] = (uint8_t)((v >> 24) & 0xFF);
}

static size_t build_synthetic_asar(uint8_t *buf, size_t cap, const char *json, const char *payload) {
    uint32_t json_len = (uint32_t)strlen(json);
    uint32_t padded_len = (json_len + 3U) & ~3U;
    uint32_t payload_size = 4U + padded_len;
    uint32_t header_size = 4U + payload_size;
    size_t pay_len = payload ? strlen(payload) : 0;
    size_t total = 8U + (size_t)header_size + pay_len;

    assert(total <= cap);
    memset(buf, 0, total);
    write_le32(buf + 0, 4U);
    write_le32(buf + 4, header_size);
    write_le32(buf + 8, payload_size);
    write_le32(buf + 12, json_len);
    memcpy(buf + 16, json, json_len);
    if (pay_len > 0) {
        memcpy(buf + 8U + (size_t)header_size, payload, pay_len);
    }
    return total;
}

static void run_negative_tests(void) {
    VibeAsarArchive ar;
    uint8_t buf[512];
    size_t n;
    int rc;

    /* 1. Truncated header (< 16 bytes) */
    memset(buf, 0, 8);
    rc = vibe_asar_open_mem(buf, 8, &ar);
    assert(rc == VIBE_ASAR_ERR_TRUNCATED);

    /* 2. Bad data_size != 4 */
    n = build_synthetic_asar(buf, sizeof(buf), "{\"files\":{}}", "");
    write_le32(buf + 0, 8U);
    rc = vibe_asar_open_mem(buf, n, &ar);
    assert(rc == VIBE_ASAR_ERR_BAD_HEADER);

    /* 3. Overflowing header_size */
    n = build_synthetic_asar(buf, sizeof(buf), "{\"files\":{}}", "");
    write_le32(buf + 4, 0xFFFFFFF0U);
    write_le32(buf + 8, 0xFFFFFFECU);
    rc = vibe_asar_open_mem(buf, n, &ar);
    assert(rc == VIBE_ASAR_ERR_TRUNCATED);

    /* 4. Mismatched payload_size */
    n = build_synthetic_asar(buf, sizeof(buf), "{\"files\":{}}", "");
    write_le32(buf + 8, 12345U);
    rc = vibe_asar_open_mem(buf, n, &ar);
    assert(rc == VIBE_ASAR_ERR_BAD_HEADER);

    /* 5a. Truncated inside header */
    n = build_synthetic_asar(buf, sizeof(buf), "{\"files\":{\"a.txt\":{\"offset\":\"0\",\"size\":3}}}", "abc");
    rc = vibe_asar_open_mem(buf, n - 5, &ar);
    assert(rc == VIBE_ASAR_ERR_TRUNCATED);

    /* 5b. Truncated inside file payload */
    rc = vibe_asar_open_mem(buf, n - 1, &ar);
    assert(rc == VIBE_ASAR_ERR_BOUNDS);

    /* 6. Invalid JSON */
    n = build_synthetic_asar(buf, sizeof(buf), "{not valid json", "");
    rc = vibe_asar_open_mem(buf, n, &ar);
    assert(rc == VIBE_ASAR_ERR_BAD_JSON);

    /* 7. Out-of-bounds entry size */
    n = build_synthetic_asar(buf, sizeof(buf), "{\"files\":{\"big.bin\":{\"offset\":\"0\",\"size\":999}}}", "hi");
    rc = vibe_asar_open_mem(buf, n, &ar);
    assert(rc == VIBE_ASAR_ERR_BOUNDS);

    /* 8. Path traversal attempt */
    n = build_synthetic_asar(buf, sizeof(buf), "{\"files\":{\"..\":{\"files\":{\"evil\":{\"offset\":\"0\",\"size\":1}}}}}", "x");
    rc = vibe_asar_open_mem(buf, n, &ar);
    assert(rc == VIBE_ASAR_ERR_BAD_PATH);

    /* 9. Valid minimal archive */
    n = build_synthetic_asar(buf, sizeof(buf), "{\"files\":{\"hi.txt\":{\"offset\":\"0\",\"size\":5}}}", "hello");
    rc = vibe_asar_open_mem(buf, n, &ar);
    assert(rc == VIBE_ASAR_OK);
    assert(ar.entry_count == 1);
    {
        char out[16] = {0};
        size_t got = 0;
        rc = vibe_asar_read_entry(&ar, &ar.entries[0], (uint8_t *)out, sizeof(out), &got);
        assert(rc == VIBE_ASAR_OK);
        assert(got == 5);
        assert(memcmp(out, "hello", 5) == 0);
    }
    vibe_asar_free(&ar);

    printf("[test-asar] negative/corrupt buffer tests: 10/10 passed\n");
}

int main(int argc, char **argv) {
    const char *asar_path = (argc > 1) ? argv[1] : "public/electron-apps/antigravity/app.asar";
    VibeAsarArchive ar;
    VibeAsarPackageInfo pkg;
    const VibeAsarEntry *pkg_entry;
    const VibeAsarEntry *sample = NULL;
    uint8_t *buf;
    size_t got = 0;
    size_t i;
    int rc;

    run_negative_tests();

    rc = vibe_asar_open_file(asar_path, &ar);
    if (rc != VIBE_ASAR_OK) {
        fprintf(stderr, "[test-asar] FAILED to open %s: %s (%d)\n",
                asar_path, vibe_asar_strerror(rc), rc);
        return 1;
    }

    printf("[test-asar] opened %s (%zu bytes)\n", asar_path, ar.raw_len);
    printf("[test-asar] header: data_size=%u header_size=%u payload_size=%u json_len=%u data_base=%llu\n",
           ar.data_size, ar.header_size, ar.payload_size, ar.json_len,
           (unsigned long long)ar.data_base);
    printf("[test-asar] entry_count=%zu\n", ar.entry_count);

    assert(ar.data_size == 4);
    assert(ar.header_size >= 8);
    assert(ar.json_len > 0);
    assert(ar.entry_count > 0);

    pkg_entry = vibe_asar_find(&ar, "package.json");
    assert(pkg_entry != NULL);
    assert(!pkg_entry->unpacked);

    buf = (uint8_t *)malloc((size_t)pkg_entry->size + 1);
    assert(buf != NULL);
    rc = vibe_asar_read_entry(&ar, pkg_entry, buf, (size_t)pkg_entry->size, &got);
    assert(rc == VIBE_ASAR_OK);
    assert(got == (size_t)pkg_entry->size);
    buf[got] = '\0';
    free(buf);

    rc = vibe_asar_parse_package_json(&ar, &pkg);
    assert(rc == VIBE_ASAR_OK);
    assert(pkg.name[0] != '\0');
    assert(pkg.main_entry[0] != '\0');
    printf("[test-asar] package.json: name=\"%s\" productName=\"%s\" version=\"%s\" main=\"%s\"\n",
           pkg.name, pkg.product_name, pkg.version, pkg.main_entry);

    for (i = 0; i < ar.entry_count; i++) {
        if (!ar.entries[i].unpacked && ar.entries[i].size > 0 &&
            strcmp(ar.entries[i].path, "package.json") != 0) {
            sample = &ar.entries[i];
            break;
        }
    }
    assert(sample != NULL);
    buf = (uint8_t *)malloc((size_t)sample->size);
    assert(buf != NULL);
    rc = vibe_asar_read_entry(&ar, sample, buf, (size_t)sample->size, &got);
    assert(rc == VIBE_ASAR_OK);
    assert(got == (size_t)sample->size);
    printf("[test-asar] sample extract OK: path=\"%s\" expected=%llu read=%zu\n",
           sample->path, (unsigned long long)sample->size, got);
    free(buf);

    {
        char tmp_dir[] = "/tmp/vibe-asar-test-XXXXXX";
        size_t extracted = 0;
        if (mkdtemp(tmp_dir) != NULL) {
            rc = vibe_asar_extract_dir(&ar, tmp_dir, 3, &extracted);
            assert(rc == VIBE_ASAR_OK);
            assert(extracted == 3);
            printf("[test-asar] extract_dir OK: extracted=%zu files\n", extracted);
            /* Best-effort cleanup */
            {
                char cmd[256];
                snprintf(cmd, sizeof(cmd), "rm -rf '%s'", tmp_dir);
                (void)system(cmd);
            }
        }
    }

    vibe_asar_free(&ar);
    printf("[test-asar] ALL TESTS PASSED\n");
    return 0;
}
