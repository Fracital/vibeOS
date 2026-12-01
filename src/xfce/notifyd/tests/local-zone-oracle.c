// Differential helper against the pinned guest GLib GDateTime.
#include <glib.h>
#include <stdio.h>
int main(int argc, char **argv) {
    if (argc < 4) return 2;
    g_setenv("TZDIR", argv[1], TRUE);
    GTimeZone *tz = g_time_zone_new_identifier(argv[2]);
    if (!tz) return 3;
    for (int i = 3; i < argc; i++) {
        GDateTime *dt = g_date_time_new_from_iso8601(argv[i], tz);
        if (!dt) { printf("%s\tnull\n", argv[i]); continue; }
        printf("%s\t%" G_GINT64_FORMAT "\n", argv[i],
            g_date_time_to_unix(dt) * G_GINT64_CONSTANT(1000000) + g_date_time_get_microsecond(dt));
        g_date_time_unref(dt);
    }
    g_time_zone_unref(tz);
    return 0;
}
