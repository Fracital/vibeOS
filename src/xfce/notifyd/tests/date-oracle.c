#include <glib.h>
#include <locale.h>
#include <stdio.h>
int main(void) {
  const char *locales[]={"C", "C.UTF-8", "de_DE.UTF-8", "fr_FR.UTF-8"};
  const char *zones[]={"UTC", "+05:30:45", "-05", "+00:00"};
  for (int l=0;l<4;l++) {
    const char *locale=setlocale(LC_ALL, locales[l]);
    for (int z=0;z<4;z++) {
      GTimeZone *zone=g_time_zone_new_identifier(zones[z]);
      GDateTime *utc=g_date_time_new_from_unix_utc_usec(1767323045123456LL);
      GDateTime *date=g_date_time_to_timezone(utc,zone);
      char *s=g_date_time_format(date,"%c|%G-W%V-%u|%r|%k|%l|%z|%:z|%::z|%:::z|%Z|%f|%s|%Od|%Ec|%Ob");
      char *iso=g_date_time_format_iso8601(date);
      printf("%s\t%s\t%s\t%s\n",locale?locale:"NULL",zones[z],s?s:"NULL",iso?iso:"NULL");
      g_free(s);g_free(iso);g_date_time_unref(date);g_date_time_unref(utc);g_time_zone_unref(zone);
    }
  }
  return 0;
}
