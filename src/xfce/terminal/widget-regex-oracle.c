/* Oracle for widget.view.test.mjs: the terminal-regex.h patterns compiled
 * as terminal_widget_update_highlight_urls does (vte_regex_new_for_match
 * adds PCRE2_UTF), matched over each stdin line the way VTE's
 * match_check_pcre walks a line (PCRE2_NOTEMPTY, continue at the end).
 * Prints one JSON array of matched substrings per pattern per line. */
#define PCRE2_CODE_UNIT_WIDTH 8
#include <pcre2.h>
#include <stdio.h>
#include <string.h>
#include "terminal-regex.h"

static const char *patterns[] = { REGEX_URL_AS_IS, REGEX_URL_HTTP, REGEX_URL_FILE, REGEX_EMAIL, REGEX_NEWS_MAN };

static void json_string (const char *s, size_t n)
{
  putchar ('"');
  for (size_t i = 0; i < n; i++)
    {
      unsigned char c = (unsigned char) s[i];
      if (c == '"' || c == '\\') printf ("\\%c", c);
      else if (c < 0x20) printf ("\\u%04x", c);
      else putchar (c);
    }
  putchar ('"');
}

int main (void)
{
  pcre2_code *re[5];
  for (int i = 0; i < 5; i++)
    {
      int err; PCRE2_SIZE off;
      re[i] = pcre2_compile ((PCRE2_SPTR) patterns[i], PCRE2_ZERO_TERMINATED,
                             PCRE2_CASELESS | PCRE2_UTF | PCRE2_NO_UTF_CHECK | PCRE2_MULTILINE, &err, &off, NULL);
      if (re[i] == NULL) { fprintf (stderr, "compile %d failed: %d at %zu\n", i, err, off); return 1; }
    }
  char line[4096];
  while (fgets (line, sizeof line, stdin))
    {
      size_t len = strcspn (line, "\n");
      line[len] = 0;
      putchar ('[');
      for (int i = 0; i < 5; i++)
        {
          pcre2_match_data *md = pcre2_match_data_create_from_pattern (re[i], NULL);
          PCRE2_SIZE pos = 0; int first = 1;
          if (i) putchar (',');
          putchar ('[');
          while (pos < len && pcre2_match (re[i], (PCRE2_SPTR) line, len, pos, PCRE2_NOTEMPTY, md, NULL) >= 0)
            {
              PCRE2_SIZE *ov = pcre2_get_ovector_pointer (md);
              if (!first) putchar (',');
              first = 0;
              json_string (line + ov[0], ov[1] - ov[0]);
              pos = ov[1];
            }
          putchar (']');
          pcre2_match_data_free (md);
        }
      puts ("]");
    }
  return 0;
}
