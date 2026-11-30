// Test the real GTimeZone against the pinned guest zoneinfo files.
#include <glib.h>
#include <stdio.h>
int main(int argc, char **argv) {
    if (argc < 3) return 2;
    g_setenv("TZDIR", argv[1], TRUE);
    const int years[] = { 1, 1850, 1900, 1970, 2026, 2038, 2050, 2998, 2999, 9999 };
    const int months[] = { 1, 4, 7, 11 };
    for (int a = 2; a < argc; a++) {
        GTimeZone *tz = g_time_zone_new_identifier(argv[a]);
        if (!tz) { printf("%s\tNULL\n", argv[a]); continue; }
        for (unsigned y=0;y<G_N_ELEMENTS(years);y++) for(unsigned m=0;m<G_N_ELEMENTS(months);m++) {
            GDateTime *utc=g_date_time_new_utc(years[y],months[m],15,12,0,0);
            gint64 seconds=g_date_time_to_unix(utc);
            int i=g_time_zone_find_interval(tz,G_TIME_TYPE_UNIVERSAL,seconds);
            printf("%s\t%" G_GINT64_FORMAT "\t%d\t%s\t%d\n",argv[a],seconds,g_time_zone_get_offset(tz,i),g_time_zone_get_abbreviation(tz,i),g_time_zone_is_dst(tz,i));
            g_date_time_unref(utc);
        }
        g_time_zone_unref(tz);
    }
    return 0;
}
